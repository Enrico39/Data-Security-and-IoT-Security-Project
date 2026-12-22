# Guida pratica alla demo d'esame (Runbook operativo)

Questa guida raccoglie **in ordine di esecuzione** tutti i comandi espliciti per avviare il sistema, controllare i log, eseguire i **3 scenari dimostrativi** (più le prove extra di sicurezza) e spegnere tutto in modo pulito.

> **Nota sicurezza:** nessun PIN o token reale è scritto in questa guida; tieni i PIN dei badge di banco su un foglio separato (sul Pi resta solo l'hash `Argon2id`).

---

## 0. Prima di iniziare (5 minuti prima della presentazione)

1. **Rete (all'esame con hotspot):**
   - Accendi l'Hotspot Personale sull'iPhone con **"Massima compatibilità"** (2,4 GHz) attiva.
   - Collega il PC allo stesso hotspot.
   - Dai corrente al **Raspberry Pi Zero W** con l'**Arduino Uno** collegato alla porta USB dati:
     - il Pi si collega automaticamente al Wi-Fi/hotspot salvato;
     - il servizio `ac-gateway.service` parte da solo al boot (anche completamente offline, senza aprire SSH).
2. **Avvia Docker Desktop** sul PC e aspetta che il motore risulti attivo (*Engine running*).
3. **Usa il PC preparato per la demo.** Il Pi si fida di un solo PC: quello che ha emesso il suo certificato mTLS e che possiede la chiave delle policy (`backend/infra/policy/policy.key`). Su un altro PC il gateway non si collega al broker e rifiuta le policy.
4. **Controlla l'ora del Pi.** Il Pi Zero W non ha un orologio a batteria e prende l'ora dalla rete. Con il Pi già in rete:
   ```bash
   ssh <utente>@<IP_PI> "date; timedatectl | grep synchronized"
   ```
   Deve mostrare l'ora giusta e `System clock synchronized: yes`. Con l'ora sbagliata il varco nega tutto (`POLICY_EXPIRED` o `OUT_OF_SHIFT`).
5. **Controllo finale, dopo aver avviato il backend (sezione 1):** un solo comando verifica servizi, certificati, CRL, policy e Pi (anche l'ora del punto 4), in sola lettura:
   ```bash
   cd backend
   npm run preflight -- --pi gw-02 <utente>@<IP_PI> --dir '~/progetto/gateway' --identity ~/.ssh/<chiave>
   ```
   Deve finire con `Esito: 0 errori`. Ogni `[ERRORE]` dice cosa sistemare; un `[ATTENZIONE]` non blocca la demo.

### Preparazione da fare una sola volta (alla prova generale, non all'esame)

Con il backend acceso, sul PC della demo si importa la policy di ciascun Pi, così da quel momento la firma e il rinnovo automatico (ogni 6 ore, validità 72 ore) li gestisce il backend:
```bash
cd backend
npm run policy -- import-from-pi gw-02 <utente>@<IP_PI> --dir '~/progetto/gateway' --identity ~/.ssh/<chiave>
npm run policy -- import-from-pi gw-01 <utente>@<IP_PI>
```
Sul Pi, `journalctl -u ac-gateway.service -n 30 | grep "Policy remota"` deve mostrare `Policy remota applicata`. Da qui in poi **i turni si cambiano dal PC** con `npm run policy -- shift` (scenari 1 e 2): un cambio fatto sul Pi con `provision.py set-shift` verrebbe sostituito dalla policy del backend al rinnovo successivo.

Serve anche un utente nominativo della dashboard con ruolo `AUDITOR` (il token si vede una sola volta: conservalo fuori dal repository):
```bash
cd backend
npm run api-user -- --add demo.auditor --name "Auditor della demo" --role AUDITOR
```

---

## 1. Avviare Backend, Blockchain e Dashboard sul PC

Apri un terminale nella root del repository (`~/Desktop/Data-Security-and-IoT-Security-Project` su Mac):

### Su macOS / Linux / WSL
```bash
./start-backend.sh
```

### Su Windows (PowerShell o CMD nativo)
```powershell
.\start-backend.bat
```

Lo script avvia in sequenza:
1. **Docker**: Mosquitto (TLS 1.3 + mTLS su `:8883`), MongoDB (`:27018`) e Hyperledger Besu (`:8545`);
2. **Dashboard Auditor**: `http://127.0.0.1:5173`;
3. **Backend Node.js**: API su `http://127.0.0.1:3001` (log in tempo reale in primo piano).

### Accedere alla Dashboard Auditor nel browser
1. Apri `http://127.0.0.1:5173`.
2. Incolla nella schermata di login il **token personale dell'utente `AUDITOR`** creato nella preparazione. In alto compaiono nome e ruolo.
   - Se sul PC non esiste nessun utente nominativo (`npm run api-user -- --list` non mostra nessuno), vale ancora il token unico `API_AUDITOR_TOKEN` del file `backend/.env`. Per copiarlo negli appunti senza stamparlo a schermo su macOS: `grep '^API_AUDITOR_TOKEN=' backend/.env | cut -d= -f2- | pbcopy` *(su Windows PowerShell: `(Select-String '^API_AUDITOR_TOKEN=' backend\.env).Line.Split('=',2)[1] | Set-Clipboard`)*.
   - Appena esiste un utente nominativo il token unico non è più accettato.

---

## 2. Collegarsi al Raspberry Pi via SSH (se vuoi mostrare i log live o cambiare turni)

Apri un secondo terminale sul PC:

- **Banco Enrico (`gw-02`):**
  ```bash
  ssh -i ~/.ssh/arkart emety@emety.local
  ```
  *(Se mDNS non risolve, usa l'IP del Pi, es. `emety@192.168.1.70` a casa.)*
- **Banco Gabriel (`gw-01`):**
  ```bash
  ssh -i ~/.ssh/id_ed25519_pi c3stista@<IP_GW01>
  ```

### Comandi utili sul servizio `ac-gateway.service` (dentro SSH sul Pi)
```bash
# Vedere i log in tempo reale (ottimo da tenere a schermo durante la demo)
journalctl -u ac-gateway.service -f

# Controllare stato del servizio
sudo systemctl status ac-gateway.service

# Riavviare il servizio
sudo systemctl restart ac-gateway.service

# Fermare il servizio (OBBLIGATORIO prima di ricaricare il firmware sull'Arduino via Pi)
sudo systemctl stop ac-gateway.service
# ...dopo il flash, riavviare:
sudo systemctl start ac-gateway.service
```

---

## 3. I 3 scenari dimostrativi (in ordine)

*(Sui comandi qui sotto sostituisci `gw-02` con `gw-01` se stai usando il banco di Gabriel, e `~/progetto` con `~/Data-Security-and-IoT-Security-Project` su `gw-01`.)*

### Scenario 1 — Credenziali corrette e operatore in turno (LED verde 5 s)

1. Assicurati che il turno sia aperto (di default lo è già). Solo se era stato chiuso prima, dal PC in `backend/`:
   ```bash
   cd backend
   npm run policy -- shift gw-02 --role technician --from 00:00 --to 23:59
   ```
   Entro 10 secondi il backend firma e pubblica la policy; il Pi la applica (`Policy remota applicata` nei log del gateway).
2. **Al varco fisico:** avvicina il badge al lettore RC522 → digita il **PIN a 6 cifre** sul tastierino → `#`.
3. **Risultato atteso:**
   - OLED: conferma + **LED verde acceso per 5 secondi** (finestra simulata di apertura).
   - Log backend: evento `ACCESS_GRANTED` accettato, firma `ES256` verificata, `acked_up_to` aggiornato.
   - Dashboard Auditor (`http://127.0.0.1:5173`): compare l'evento con pseudonimo abbreviato e fattori `badge` + `pin` superati.
4. **Prova crittografica su Besu (dopo ~60 s, appena il lotto è ancorato):**
   In un terminale sul PC (nella cartella `backend/`), prendi il `seq` dell'evento dalla dashboard o dai log e lancia:
   ```bash
   cd backend
   npm run prove -- gw-02 <SEQ> --tamper
   ```
   Mostra: prova di inclusione Merkle valida contro `AuditAnchor` su Besu, rifiuto automatico dell'evento manomesso (`--tamper`) e notifica on-chain `AUDIT_SICUREZZA`.

---

### Scenario 2 — Stesse credenziali fuori turno (LED rosso, accesso negato)

1. **Chiudi il turno del ruolo `technician`** dal PC, in `backend/`:
   ```bash
   cd backend
   npm run policy -- shift gw-02 --role technician --closed
   ```
   Entro 10 secondi il backend firma la nuova policy (`ES256`, versione maggiore della precedente) e la pubblica sul topic del gateway; il Pi la verifica e la applica. La modifica entra anche nel registro degli amministratori.
2. **Al varco fisico:** passa lo **stesso badge** e lo **stesso PIN a 6 cifre** dello Scenario 1.
3. **Risultato atteso:**
   - **LED rosso**, accesso negato (`OUT_OF_SHIFT`), nonostante badge e PIN siano corretti (dimostra separazione tra autenticazione e autorizzazione locale).
   - L'evento firmato `ACCESS_DENIED` (`reason: OUT_OF_SHIFT`) arriva subito sul backend e in dashboard.
4. **Riapri il turno prima di passare allo Scenario 3** (dal PC, in `backend/`):
   ```bash
   npm run policy -- shift gw-02 --role technician --from 00:00 --to 23:59
   ```

---

### Scenario 3 — Accesso offline + sincronizzazione e verifica firma

1. **Simula l'interruzione di rete** (sul PC, in un secondo terminale, ferma solo il broker Mosquitto senza toccare backend né Pi):
   ```bash
   docker stop ac-mosquitto
   ```
2. **Al varco fisico (ora offline):** passa badge + PIN a 6 cifre.
3. **Risultato atteso (mentre è offline):**
   - Il varco decide **localmente** entro la validità della policy: **LED verde per 5 secondi**.
   - Sul Pi puoi verificare la coda locale persistente in SQLite:
     ```bash
     cd ~/progetto/gateway
     .venv/bin/python provision.py queue
     ```
     Mostra l'evento firmato in attesa con `online=False`.
4. **Ripristina la rete** (sul PC):
   ```bash
   docker start ac-mosquitto
   ```
5. **Risultato atteso (alla riconnessione):**
   - Il Pi si riconnette automaticamente in TLS 1.3 + mTLS, trasmette la coda, riceve `acked_up_to` e svuota gli eventi locali (`provision.py queue` → `0`).
   - Sul backend e nella Dashboard Auditor compare l'evento con `online: false` e firma valida; alla chiusura della finestra viene ancorato su Besu.

---

## 4. Prove extra (se richieste dai docenti)

### A. Allarme `PIN_FAILURE_BURST`, indagine motivata on-chain e *legal hold*
1. Al varco, passa il badge e inserisci **3 PIN errati** consecutivi:
   - Sul Pi scatta il backoff di **60 s** (`PIN_LOCKED`, progressivo a 3/6/9 errori e blocco definitivo al 10° errore).
   - Sul backend scatta l'allarme **`PIN_FAILURE_BURST`**.
2. Nella **Dashboard Auditor**:
   - Apri la scheda **Allarmi** → clicca **Indaga** inserendo una motivazione (≥ 10 caratteri) → il backend invia `notifyAccess` su Besu e mostra lo pseudonimo completo.
   - Facoltativo: clicca **Conserva per indagine** (*legal hold*) per sospendere la cancellazione automatica a scadenza dei lotti coinvolti.
   - Apri **Consultazioni** per mostrare la traccia dell'indagine.
3. **Sblocca subito l'operatore sul Pi** (se bloccato):
   ```bash
   cd ~/progetto/gateway
   .venv/bin/python provision.py unlock --id op-01
   ```

### B. Backup cifrato e prova di ripristino verificata su Besu (sul PC in `backend/`)
```bash
cd backend
npm run backup
npm run backup -- --test-restore backups/<file>.acbk --key ~/chiavi-backup/backup-private.pem
```

### C. Registro accessi amministratori di sistema (sul PC in `backend/`)
```bash
cd backend
npm run admin-log
npm run admin-log -- --verify
npm run admin-log -- --show 10
```
Le modifiche di turno fatte negli scenari 1 e 2 compaiono tra le voci, attribuite a chi ha lanciato il comando.

### D. Permessi per ruolo nella dashboard (minimo privilegio)
1. Esci dalla dashboard ed entra con un utente `DPO` (o `BIOSICUREZZA`): mancano i comandi di indagine, e il DPO non vede il modulo per creare blocchi ma ha quello del diritto di accesso.
2. Per mostrare che il rifiuto avviene sul server e non solo nell'interfaccia, dal PC (il token viene chiesto senza mostrarlo né salvarlo nella cronologia):
   ```bash
   read -rs -p "Token DPO: " T; echo
   curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
     -d '{"motivazione":"Prova dei permessi per ruolo"}' http://127.0.0.1:3001/api/alerts/prova/investigate
   unset T
   ```
   Risultato atteso: `403`, e nel log del backend la riga `operazione non consentita al ruolo`.

---

## 5. Riferimento rapido: gestione operatori sul Raspberry Pi (`provision.py`)

Tutti i comandi si lanciano da `~/progetto/gateway` (su `gw-02`) o `~/Data-Security-and-IoT-Security-Project/gateway` (su `gw-01`):

```bash
# Aggiungere/aggiornare un operatore con PIN casuale sicuro a 6 cifre
# (per un gateway gestito dal backend, poi dal PC: npm run policy -- import-from-pi <gateway> <utente>@<IP_PI>)
.venv/bin/python provision.py add-operator --id op-01 --uid <UID_HEX> --role technician

# Aggiungere/aggiornare un operatore con PIN manuale di 6 cifre non banale
.venv/bin/python provision.py add-operator --id op-01 --uid <UID_HEX> --pin <PIN_6_CIFRE> --role technician

# Aprire / chiudere il turno di un ruolo (solo per un gateway NON gestito dal backend;
# per i gateway gestiti si usa dal PC: npm run policy -- shift <gateway> ...)
.venv/bin/python provision.py set-shift --role technician --from 00:00 --to 23:59
.venv/bin/python provision.py set-shift --role technician --closed

# Revocare un badge (per un gateway gestito dal backend, prima anche dal PC:
# npm run policy -- revoke <gateway> <pseudonimo>, altrimenti il rinnovo lo riattiva; procedura 2.2)
.venv/bin/python provision.py revoke --uid <UID_HEX>

# Sbloccare un operatore dopo blocco PIN temporaneo o definitivo (10 errori)
.venv/bin/python provision.py unlock --id op-01

# Controllare gli eventi in coda offline non ancora confermati dal backend
.venv/bin/python provision.py queue
```

---

## 6. Spegnimento pulito a fine demo

1. **Sul PC:**
   - Premi `Ctrl+C` nel terminale dove gira `./start-backend.sh` (o `.\start-backend.bat`) → ferma Backend e Dashboard.
   - Ferma i container Docker (mantenendo tutti i dati nei volumi):
     ```bash
     # macOS / Linux / WSL
     ./start-backend.sh --stop
     ```
     ```powershell
     # Windows
     .\start-backend.bat -Stop
     ```
2. **Sul Raspberry Pi** (prima di staccare la corrente!):
   ```bash
   # Da terminale sul Mac verso gw-02:
   ssh -i ~/.ssh/arkart emety@emety.local "sudo poweroff"
   ```
   Aspetta ~10 secondi finché il LED verde del Pi smette di lampeggiare, poi scollega l'alimentazione.
