# Guida completa di setup su Windows (WSL2 + Docker Desktop)

Questa guida permette di avviare su un PC **Windows 10/11** tutta la catena del progetto — **Mosquitto (TLS 1.3 mTLS), MongoDB, Hyperledger Besu (`AuditAnchor`), Backend Node.js/Express e Dashboard Auditor React** — e collegarvi il Raspberry Pi (`gw-01` o `gw-02`) senza tunnel SSH.

---

## 0. Prerequisiti su Windows

1. **WSL2 con Ubuntu** (da PowerShell come Amministratore, poi riavviare se richiesto):
   ```powershell
   wsl --install -d Ubuntu
   ```
2. **Docker Desktop per Windows:** installarlo da [docker.com](https://www.docker.com/products/docker-desktop/), aprirlo e verificare in *Settings → Resources → WSL Integration* che l'integrazione con **Ubuntu** sia attiva.
3. **Node.js 22+ dentro Ubuntu (WSL2):** aprire il terminale **Ubuntu (WSL)** ed eseguire:
   ```bash
   sudo apt update && sudo apt install -y git curl openssl
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt install -y nodejs
   node -v && docker --version && docker compose version
   ```
   *(Tutti i comandi da qui in poi vanno eseguiti dentro il terminale **Ubuntu WSL**, preferibilmente nella home Linux `~/progetto`, non sotto `/mnt/c/`, così Docker e i permessi `0600` funzionano senza problemi.)*

---

## 1. Clonare (o aggiornare) il repository in WSL

```bash
cd ~
git clone https://github.com/Enrico39/Data-Security-and-IoT-Security-Project.git progetto
cd ~/progetto
git checkout main
git pull origin main
```

*(Se la cartella esiste già: `cd ~/progetto && git checkout main && git pull origin main`.)*

---

## 2. Configurare `.env`, Mosquitto, Besu, mTLS e chiave Policy

### 2.1 Scoprire l'IP Wi-Fi del PC Windows
Da **PowerShell** (o CMD) su Windows eseguire:
```powershell
ipconfig
```
Segnare l'**Indirizzo IPv4** della scheda Wi-Fi / hotspot (es. `192.168.1.50` o `172.20.10.2`): qui sotto lo chiamiamo `<IP_WINDOWS>`.

### 2.2 Creare `backend/.env` con password e token casuali (in Ubuntu WSL)
```bash
cd ~/progetto/backend

gen() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32; }
umask 077
sed -e "s/^MONGO_ROOT_PASSWORD=.*/MONGO_ROOT_PASSWORD=$(gen)/" \
    -e "s/^MONGO_APP_PASSWORD=.*/MONGO_APP_PASSWORD=$(gen)/" \
    -e "s/^MQTT_BACKEND_PASSWORD=.*/MQTT_BACKEND_PASSWORD=$(gen)/" \
    -e "s/^MQTT_GATEWAY_PASSWORD=.*/MQTT_GATEWAY_PASSWORD=$(gen)/" \
    .env.example > .env
echo "API_AUDITOR_TOKEN=$(gen)" >> .env
umask 022
```

### 2.3 Generare file password Mosquitto, rete Besu, certificati mTLS e chiave policy
Sostituire `<IP_WINDOWS>` con l'IP trovato al passo 2.1:

```bash
cd ~/progetto/backend

# 1. File password Mosquitto (per listener locale 1884)
(
  set -a; . ./.env; set +a
  docker run --rm --entrypoint sh \
    -e MQTT_BACKEND_USER -e MQTT_BACKEND_PASSWORD \
    -e MQTT_GATEWAY_USER -e MQTT_GATEWAY_PASSWORD \
    -v "$PWD/infra/mosquitto:/m" \
    eclipse-mosquitto:2.1.2-alpine -c '
      rm -f /m/passwd &&
      mosquitto_passwd -H sha512-pbkdf2 -c -b /m/passwd "$MQTT_BACKEND_USER" "$MQTT_BACKEND_PASSWORD" &&
      mosquitto_passwd -H sha512-pbkdf2 -b /m/passwd "$MQTT_GATEWAY_USER" "$MQTT_GATEWAY_PASSWORD" &&
      chown mosquitto:mosquitto /m/passwd && chmod 0600 /m/passwd'
)

# 2. Rete Hyperledger Besu permissioned (chainId 20262)
bash scripts/setup-besu.sh

# 3. PKI locale ECDSA P-256 per MQTT TLS 1.3 + mTLS
#    (ca.key viene salvata in infra/pki/, fuori dal container del broker)
bash scripts/setup-mtls.sh <IP_WINDOWS>

# 4. Chiave ECDSA P-256 dedicata alla firma delle policy
bash scripts/setup-policy-key.sh

# 5. Abilitare mTLS (mqtts://127.0.0.1:8883) in backend/.env
sed -i 's|^MQTT_URL=.*|MQTT_URL=mqtts://127.0.0.1:8883|' .env
cat >> .env << 'EOF'
MQTT_CA_CERT=infra/mosquitto/certs/ca.crt
MQTT_CLIENT_CERT=infra/mosquitto/certs/backend.crt
MQTT_CLIENT_KEY=infra/mosquitto/certs/backend.key
EOF
chmod 600 .env
```

---

## 3. Aprire la porta `8883` nel Firewall di Windows (una sola volta)

Da **PowerShell come Amministratore** su Windows:
```powershell
New-NetFirewallRule -DisplayName "Mosquitto MQTT mTLS 8883" -Direction Inbound -Protocol TCP -LocalPort 8883 -Action Allow
```
*(Verificare anche in Impostazioni Windows → Rete e Internet → Wi-Fi che il profilo di rete sia impostato su **Rete privata**.)*

---

## 4. Avviare i container Docker e installare il contratto `AuditAnchor`

In **Ubuntu WSL**:

```bash
# Avvia Mosquitto (con mTLS su 8883), MongoDB e Besu
cd ~/progetto/backend
docker compose -f docker-compose.yml -f docker-compose.mtls.yml up -d
docker compose ps
```
Attendere ~15 secondi finché `ac-besu` risulta `Up ... (healthy)`.

```bash
# Installa dipendenze e lancia i test del backend (attesi: tutti passati, 0 falliti)
npm ci --ignore-scripts
npm test

# Installa dipendenze Hardhat, lancia i test (attesi: 30 passing) e fa deploy di AuditAnchor (finestra 60 s)
cd ~/progetto/blockchain
npm ci
npx hardhat test
(set -a; . ../backend/.env; set +a; ANCHOR_WINDOW_SECONDS=60 npx hardhat run scripts/deploy-audit-anchor.ts --network besu) | tee /tmp/deploy.txt
echo "ANCHOR_ADDRESS=$(grep -oE '0x[0-9a-fA-F]{40}' /tmp/deploy.txt | head -1)" >> ../backend/.env
rm -f /tmp/deploy.txt
grep ^ANCHOR_ADDRESS ../backend/.env
```

Facoltativo: ancoraggio su Besu del registro degli accessi degli amministratori (contratto `AdminLogAnchor`, separato da `AuditAnchor`). Senza questo passo il registro funziona comunque.
```bash
cd ~/progetto/blockchain
(set -a; . ../backend/.env; set +a; npx hardhat run scripts/deploy-admin-log-anchor.ts --network besu) | grep '^ADMIN_LOG_ANCHOR_ADDRESS=' >> ../backend/.env
grep ^ADMIN_LOG_ANCHOR_ADDRESS ../backend/.env
```

*(Non eseguire `check-besu.ts` dopo aver avviato il backend; non impostare `RETENTION_SECONDS` se non si vuole che gli eventi vengano cancellati automaticamente dopo pochi minuti, a meno di voler dimostrare la cancellazione a scadenza e i blocchi di conservazione per indagini dalla dashboard.)*

---

## 5. Avviare Backend e Dashboard React

### Terminale WSL 1 — Backend Node.js + Express (`127.0.0.1:3001`)
```bash
cd ~/progetto/backend
npm start
```
Log attesi: `connesso a MongoDB` (`gateway_keys: 3`), `ancoraggio attivo`, `connesso al broker MQTT`, `API HTTP auditor attiva`.

### Terminale WSL 2 — Dashboard Auditor React (`http://127.0.0.1:5173`)
```bash
cd ~/progetto/frontend
npm ci --ignore-scripts
npm run dev
```
Aprire **http://127.0.0.1:5173** nel browser su Windows. Per il login serve un token:

- **Token personale (consigliato).** Ogni persona ha il proprio token e nel registro delle consultazioni compare chi ha agito. Si crea una volta per persona e viene mostrato solo in quel momento:
  ```bash
  cd ~/progetto/backend
  npm run api-user -- --add m.rossi --name "Mario Rossi" --role AUDITOR
  ```
  Ruoli: `AUDITOR`, `BIOSICUREZZA`, `DPO`. Dal primo utente creato, il token unico del `.env` non è più accettato. Elenco e revoca: `npm run api-user -- --list`, `npm run api-user -- --revoke m.rossi`.
- **Token unico (se non esistono utenti).** Leggerlo con:
  ```bash
  grep ^API_AUDITOR_TOKEN ~/progetto/backend/.env
  ```

### Terminale WSL 3 — Registro degli accessi degli amministratori
```bash
cd ~/progetto/backend
npm run admin-log -- --watch
```
Raccoglie ogni 15 minuti gli accessi amministrativi a MongoDB e ai container. In alternativa, `./start-backend.sh` dalla radice del repository avvia insieme container, raccolta, dashboard e backend.

---

## 6. Collegare il Raspberry Pi in TLS 1.3 mTLS (senza tunnel SSH)

Le chiavi pubbliche di firma di `gw-01` (Pi di Gabriel) e `gw-02` (Pi di Enrico) sono **già registrate** in `backend/config/gateways.json`.

### 6.1 Copiare i certificati mTLS e la chiave pubblica policy dal PC al Pi (da WSL)
Sostituire `<utente_pi>@<ip_pi>`, `<percorso_repo_pi>` e `gw-01` (oppure `gw-02` se si usa il Pi di Enrico):

```bash
cd ~/progetto/backend
scp infra/mosquitto/certs/ca.crt <utente_pi>@<ip_pi>:<percorso_repo_pi>/gateway/secrets/ca.crt
scp infra/mosquitto/certs/gw-01.crt <utente_pi>@<ip_pi>:<percorso_repo_pi>/gateway/secrets/client.crt
scp infra/mosquitto/certs/gw-01.key <utente_pi>@<ip_pi>:<percorso_repo_pi>/gateway/secrets/client.key
scp infra/policy/policy_public.pem <utente_pi>@<ip_pi>:<percorso_repo_pi>/gateway/secrets/policy_public.pem
```

### 6.2 Sul Raspberry Pi: aggiornare il repo, impostare `.env` e avviare il gateway
```bash
cd <percorso_repo_pi>
git checkout main
git pull origin main

chmod 600 gateway/secrets/client.key
chmod 644 gateway/secrets/ca.crt gateway/secrets/client.crt gateway/secrets/policy_public.pem
```

Controllare in `gateway/.env` sul Pi (sostituendo `<IP_WINDOWS>` e usando `gw-01` o `gw-02` coerente col certificato copiato):
```env
GATEWAY_ID=gw-01
KEY_ID=gw-01-k1
MQTT_ENABLED=true
MQTT_HOST=<IP_WINDOWS>
MQTT_PORT=8883
MQTT_TLS_ENABLED=true
MQTT_CA_CERT=secrets/ca.crt
MQTT_CLIENT_CERT=secrets/client.crt
MQTT_CLIENT_KEY=secrets/client.key
POLICY_PUBLIC_KEY=secrets/policy_public.pem
```

Verificare che l'orologio del Pi sia sincronizzato (`timedatectl` → `System clock synchronized: yes`), poi avviare:
```bash
cd <percorso_repo_pi>/gateway
.venv/bin/python main.py
```
*(Sul Pi di Enrico il virtualenv è `~/gw-venv/bin/python main.py`.)*

Nei log del Pi comparirà:
- `MQTT configurato con TLS 1.3 + mTLS (client cert=client.crt)`
- `Connesso al broker MQTT <IP_WINDOWS>:8883`
- `Iscritto al topic policy ac/v1/gw-01/policy`

---

## 7. Nota se cambia l'IP del PC Windows (es. cambio Wi-Fi / hotspot)

Se il PC cambia rete e ottiene un nuovo `<IP_WINDOWS>`, rigenerare solo i certificati mTLS con il nuovo IP, riavviare Mosquitto, ricopiare `ca.crt`/`client.crt`/`client.key` sul Pi e aggiornare `MQTT_HOST` in `gateway/.env`:
```bash
cd ~/progetto/backend
bash scripts/setup-mtls.sh <NUOVO_IP_WINDOWS>
docker compose -f docker-compose.yml -f docker-compose.mtls.yml up -d --force-recreate mosquitto
```

---

## 8. Spegnimento a fine sessione

1. **Ctrl+C** sul gateway sul Pi, su `npm run dev` (frontend), su `npm run admin-log -- --watch` e su `npm start` (backend).
2. Fermare i container mantenendo i dati nei volumi:
   ```bash
   cd ~/progetto/backend
   docker compose -f docker-compose.yml -f docker-compose.mtls.yml stop
   ```

---

## 9. Promemoria prima della demo / esame

- **Badge e PIN restano salvati sulla Pi:** operatori, badge e hash Argon2id dei PIN (6 cifre) sono in `gateway/data/gateway.db` e **non scadono** né vanno riregistrati a ogni riavvio. Ogni Raspberry Pi ha però il proprio database locale (`gateway.db` + `k_pseud.bin`): se si cambia Pi (es. da `gw-01` a `gw-02`), i badge vanno registrati anche sull'altra Pi con `provision.py add-operator --id <op> --uid <UID_HEX> --role technician` (genera un PIN casuale sicuro di 6 cifre) oppure aggiungendo `--pin <6_cifre>` non banale.
- **Blocco definitivo dopo 10 errori PIN consecutivi:** dopo i backoff temporanei (3 → 60 s, 6 → 5 min, 9 → 15 min), al 10° errore consecutivo l'operatore resta bloccato definitivamente (`PIN_LOCKED`, rif. FIPS 201-3). Per sbloccarlo dalla Pi: `provision.py unlock --id <op>` (oppure `--uid <UID_HEX>`).
- **La policy scade (fail-closed) e la rinnova il backend:** la policy ha un campo `expires_at`, così un gateway isolato non applica all'infinito una policy che ignora le revoche. Per i gateway gestiti dal backend (file `backend/infra/policy/gateways/<gateway_id>.json`, sezione "Policy dei gateway gestite dal backend" del README del backend) il backend la ripubblica all'avvio e ogni 6 ore con validità 72 ore: **per la demo basta avviare il backend**. La prima volta (e dopo ogni nuovo addetto registrato sul Pi) si importa la policy del Pi con un solo comando dal PC, che la legge via SSH:
  ```bash
  cd ~/progetto/backend
  npm run policy -- import-from-pi gw-01 <utente_pi>@<ip_pi>
  ```
  Per un gateway non gestito dal backend la policy locale vale quanto impostato da `provision.py init` (`--valid-hours`, predefinito 24) e `add-operator`/`set-shift` non rinnovano `expires_at`: si rinnova a mano con `npm run publish-policy -- <gateway_id> <percorso_policy.json>`.
- **Aggiornamento da certificati mTLS precedenti:** se `ca.key` si trova ancora in `backend/infra/mosquitto/certs/`, spostarla fuori dal container senza rigenerare i certificati:
  ```bash
  cd ~/progetto/backend
  mkdir -p infra/pki && mv infra/mosquitto/certs/ca.key infra/pki/
  docker compose -f docker-compose.yml -f docker-compose.mtls.yml up -d --force-recreate mosquitto
  ```
- **Lista di revoca dei certificati (installazioni create prima della CRL):** il broker con mTLS richiede `backend/infra/mosquitto/certs/crl.pem`. Se manca, generarla una volta da WSL; `setup-mtls.sh` la crea già da solo:
  ```bash
  cd ~/progetto/backend
  bash scripts/pki-mtls.sh crl
  ```
  Per revocare il certificato di un gateway rubato: `bash scripts/pki-mtls.sh revoke gw-01`; per emetterne uno nuovo: `bash scripts/pki-mtls.sh issue gw-01`.
- **Orologio del Pi sincronizzato:** il Pi Zero W non ha RTC a batteria; verificare sempre `timedatectl` → `System clock synchronized: yes`.
- **Collegare temporaneamente la Pi a un secondo PC senza toccare `.env`:** copiare i certificati del secondo PC in una sottocartella separata (es. `gateway/secrets/altro_pc/`) e lanciare `main.py` passando `MQTT_HOST`, `MQTT_CA_CERT`, `MQTT_CLIENT_CERT`, `MQTT_CLIENT_KEY` e `POLICY_PUBLIC_KEY` inline sulla riga di comando; al riavvio successivo con `.venv/bin/python main.py` la Pi tornerà automaticamente al PC principale.
