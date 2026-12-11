# Guida: collegare il Raspberry Pi al backend e alla blockchain

> **Nota (11 dicembre 2026):** questa guida documenta il collegamento iniziale tramite **tunnel SSH** sul listener locale (`1884`). Per il collegamento diretto in **TLS 1.3 con mTLS** sulla porta `8883` (senza tunnel SSH, con `ca.key` in `backend/infra/pki/` e distribuzione firmata delle policy), fare riferimento a [`docs/guida-setup-windows.md`](guida-setup-windows.md) (i comandi WSL valgono invariati su Linux e macOS) e a [`backend/README.md`](../backend/README.md).

Questa guida permette a chiunque del gruppo di riprodurre sul proprio PC l'intera catena del progetto:

**terminale → Raspberry Pi (gateway `gw-01`) → Mosquitto → backend → MongoDB → Besu (`AuditAnchor`)**

Alla fine un accesso fatto con badge e PIN al varco risulta come evento firmato e verificato nel database, e dopo circa un minuto come lotto registrato sulla blockchain. La sua prova di inclusione si verifica contro Besu.

Le istruzioni sono pensate per **Linux** e **macOS**. Su Windows con WSL valgono uguali per il backend; cambia solo il collegamento del Pi al PC (passo 6).

---

## 0. Requisiti

**Sul PC:**
- Git, Docker con Docker Compose, Node.js 22 o successivo;
- un server SSH attivo, che serve per il tunnel dal Pi (passo 6):
  - **macOS:** Impostazioni di Sistema → Generali → Condivisione → **Login remoto**;
  - **Linux:** `sudo apt install openssh-server`.

**Sul Raspberry Pi:** il gateway già installato e con l'operatore di prova registrato, come descritto in [`gateway/README.md`](../gateway/README.md) (`setup_pi.sh`, `provision.py init`, `add-operator`, `set-shift`).

PC e Pi devono essere sulla stessa rete.

---

## 1. Aggiornare il repository sul PC

```bash
cd <cartella del repository>
git checkout main
git pull
```

Da qui in poi i comandi indicano sempre in quale cartella eseguirli.

---

## 2. Preparare e avviare backend, database e Besu

Seguire i passi **da 1 a 5** della sezione "Prima configurazione" di [`backend/README.md`](../backend/README.md):

1. creare `.env` con password casuali;
2. generare il file delle password del broker;
3. generare la rete Besu (`bash scripts/setup-besu.sh`);
4. avviare i servizi (`docker compose up -d`);
5. installare le dipendenze e lanciare i test.

Controlli:
- `docker compose ps` mostra `ac-mosquitto`, `ac-mongo` e `ac-besu` in esecuzione;
- `npm test` termina senza errori.

Nel log di Besu (`docker compose logs besu`) possono comparire avvisi "Read-only file system" su `/config`. Sono attesi: i file di configurazione sono montati in sola lettura apposta.

---

## 3. Installare il contratto con finestre da un minuto

Dalla cartella `blockchain/`:

```bash
cd ../blockchain
npm ci
npx hardhat test
(set -a; . ../backend/.env; set +a; ANCHOR_WINDOW_SECONDS=60 npx hardhat run scripts/deploy-audit-anchor.ts --network besu) | tee /tmp/deploy.txt
echo "ANCHOR_ADDRESS=$(grep -oE '0x[0-9a-fA-F]{40}' /tmp/deploy.txt | head -1)" >> ../backend/.env
grep ^ANCHOR_ADDRESS ../backend/.env
```

Risultato atteso: `24 passing`, poi "AuditAnchor installato: 0x…" con "Finestra: 60 s", e infine una riga `ANCHOR_ADDRESS=0x…`.

**Non** eseguire `check-besu.ts` dopo aver avviato il backend: aggiunge al registro un lotto che il backend non conosce, e l'ancoraggio si fermerebbe. Il motivo è spiegato nel README del backend.

**Non** aggiungere `RETENTION_SECONDS` a `.env` per questa prova: con la cancellazione a scadenza attiva, gli eventi spariscono dopo il periodo indicato.

---

## 4. Registrare il gateway `gw-01` nel backend

### 4.1 Chiave pubblica del Pi

Il Pi ha generato la propria coppia di chiavi con `provision.py init`. La chiave **pubblica** è in `gateway/data/public_key.pem` sul Pi. Si copia sul PC con `scp`, dalla cartella `backend/`:

```bash
cd ../backend
mkdir -p config/keys
scp <utente_pi>@<ip_pi>:<cartella del repository sul Pi>/gateway/data/public_key.pem config/keys/gw-01.pem
head -1 config/keys/gw-01.pem
```

La prima riga deve essere `-----BEGIN PUBLIC KEY-----`. Se fosse `PRIVATE KEY`, è stato copiato il file sbagliato: cancellarlo subito.

### 4.2 Registro delle chiavi

Sostituire il contenuto di `backend/config/gateways.json` con:

```json
{
  "description": "Chiavi pubbliche dei gateway autorizzati. Percorsi relativi a questo file. Solo chiavi pubbliche.",
  "gateways": [
    {
      "gateway_id": "gw-test-01",
      "keys": [
        { "kid": "gw-test-01-k1", "public_key_file": "../../docs/test-vectors/public_key.pem" }
      ]
    },
    {
      "gateway_id": "gw-01",
      "keys": [
        { "kid": "gw-01-k1", "public_key_file": "keys/gw-01.pem" }
      ]
    }
  ]
}
```

`gateway_id` e `kid` devono coincidere con `GATEWAY_ID` e `KEY_ID` del file `.env` del Pi (predefiniti: `gw-01` e `gw-01-k1`).

### 4.3 Utente MQTT del Pi

Il broker ha già gli utenti `backend` e `gw-test-01`, quest'ultimo per il gateway simulato. Si aggiunge `gw-01` con una password casuale, salvata in `backend/.env`. Le ACL esistenti bastano: ogni gateway può scrivere solo sul proprio topic, quello che ha per nome il suo utente.

Dalla cartella `backend/`:

```bash
gen() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32; }
grep -q '^MQTT_PI_PASSWORD=' .env || echo "MQTT_PI_PASSWORD=$(gen)" >> .env
(
  set -a; . ./.env; set +a
  docker run --rm --entrypoint sh -e MQTT_PI_PASSWORD \
    -v "$PWD/infra/mosquitto:/m" \
    eclipse-mosquitto:2.1.2-alpine -c '
      mosquitto_passwd -H sha512-pbkdf2 -b /m/passwd gw-01 "$MQTT_PI_PASSWORD" &&
      chown mosquitto:mosquitto /m/passwd && chmod 0600 /m/passwd'
)
docker compose restart mosquitto
```

La password serve anche al Pi (passo 6). Per leggerla, solo nel momento in cui va copiata:

```bash
grep ^MQTT_PI_PASSWORD .env
```

---

## 5. Avviare il backend

Dalla cartella `backend/`, in un terminale che resterà occupato:

```bash
npm start
```

Righe attese nel log:
- `"msg":"connesso a MongoDB"` con `"gateway_keys":2`, cioè le chiavi di `gw-test-01` e di `gw-01`;
- `"msg":"ancoraggio attivo"` con `"window_seconds":60`;
- `"msg":"cancellazione a scadenza disattivata"`, voluto per questa prova;
- `"msg":"connesso al broker MQTT"`;
- poi, circa ogni minuto, `"msg":"lotto ancorato"`, anche con `"event_count":0`.

---

## 6. Collegare il Pi al broker

Il broker ascolta solo su `127.0.0.1` del PC e non è esposto alla rete. Il Pi lo raggiunge con un **tunnel SSH**: il traffico MQTT viaggia cifrato dentro SSH e sul Pi il broker appare come `127.0.0.1:1884`, il valore predefinito del gateway. Finché non c'è mTLS, è anche il modo per non far passare password MQTT in chiaro sulla rete.

**6.1 Sul Pi, controllare l'orologio.** Il Pi Zero non ha un orologio con batteria. Il backend rifiuta gli eventi datati più di 2 minuti nel futuro.

```bash
timedatectl
```

Deve risultare `System clock synchronized: yes`.

**6.2 Sul Pi, aprire il tunnel** in un terminale dedicato, che resterà occupato:

```bash
ssh -N -L 1884:127.0.0.1:1884 <utente_pc>@<ip_pc>
```

Per evitare di digitare ogni volta la password del PC si può usare una chiave SSH (`ssh-keygen`, poi `ssh-copy-id <utente_pc>@<ip_pc>`).

**Windows con WSL:** il server SSH dentro WSL non è raggiungibile dalla rete senza un inoltro di porta configurato in Windows. In questo caso conviene usare un PC Linux o macOS, oppure chiedere a Raffaele.

**6.3 Sul Pi, configurare il gateway.** Nel file `gateway/.env`:

```
MQTT_ENABLED=true
MQTT_HOST=127.0.0.1
MQTT_PORT=1884
MQTT_USERNAME=gw-01
MQTT_PASSWORD=<valore di MQTT_PI_PASSWORD del backend>
```

Poi avviare il gateway come indicato in `gateway/README.md` (`.venv/bin/python main.py`). Nel log del gateway deve comparire "Connesso al broker MQTT 127.0.0.1:1884".

---

## 7. Prova: dall'accesso alla blockchain

1. **Accesso al varco.** Badge dell'operatore di prova e PIN corretto, in turno: LED verde.
2. **Backend:** compaiono righe `"status":"accepted"` con `"gateway_id":"gw-01"` e un `seq`, seguite dalla conferma. Il gateway, nel suo log, scrive "Conferma backend acked_up_to=…".
3. **Dopo circa un minuto:** `"msg":"lotto ancorato"` con `"event_count"` maggiore di 0.
4. **Verifica**, da un secondo terminale nella cartella `backend/`:

```bash
bash scripts/check-db.sh
npm run prove -- gw-01 <seq> --tamper
```

`check-db.sh` mostra gli eventi di `gw-01` collegati a un lotto. `prove` deve terminare con cinque `OK` e "Verifica superata.":
- prova verificata;
- commitment uguale a quello su Besu;
- lotto attivo;
- evento alterato respinto;
- accesso notificato al registro.

### Scenario 3: offline e sincronizzazione

1. Interrompere il tunnel (Ctrl+C sul terminale del passo 6.2): il gateway passa offline.
2. Fare un accesso valido. Il Pi decide da solo e accoda l'evento firmato con `"online": false`.
3. Riaprire il tunnel. Il gateway si riconnette e invia la coda, il backend accetta l'evento e conferma, e il Pi svuota la coda.
4. Dopo circa un minuto l'evento offline risulta in un lotto ancorato, quello della finestra in cui è **arrivato** al backend.

---

## 8. Problemi frequenti

| Sintomo | Causa probabile | Rimedio |
|---|---|---|
| Backend: `"reason":"chiave sconosciuta"` | `kid` del Pi non registrato, o diverso da `gw-01-k1` | Controllare il passo 4.2 e `KEY_ID` nel `.env` del Pi |
| Backend: `"reason":"firma non valida"` | La chiave in `config/keys/gw-01.pem` non è quella del Pi, per esempio dopo un nuovo `provision.py init` | Ricopiare la chiave pubblica (passo 4.1) e riavviare il backend |
| Gateway: connessione MQTT rifiutata | Utente o password MQTT errati, oppure broker non riavviato | Ripetere il passo 4.3 e controllare `MQTT_PASSWORD` sul Pi |
| Gateway: nessuna connessione | Tunnel chiuso, oppure SSH non attivo sul PC | Controllare il terminale del passo 6.2 |
| Backend: `"reason":"istante dell'evento nel futuro"` | Orologio del Pi avanti | Passo 6.1 |
| Backend: "ancoraggio fermato: database e registro non coincidono" | `check-besu.ts` eseguito dopo l'avvio, oppure database azzerato con lo stesso contratto | Installare un nuovo contratto (passo 3), aggiornare `ANCHOR_ADDRESS` (cancellare la riga vecchia da `.env`) e svuotare la collezione `batches` |
| Besu: `permission denied` su `/config/node.key` | L'utente del PC non ha uid 1000, che è quello dell'utente `besu` nel container (su Linux, verificare con `id -u`) | Segnalarlo a Raffaele: va adattata la configurazione |

---

## 9. Cosa caricare su GitHub

- **Sì:** `backend/config/gateways.json` e `backend/config/keys/gw-01.pem`. La chiave è **pubblica** e il registro serve a chiunque voglia ripetere la prova con lo stesso Pi.
- **Mai:** `backend/.env`, `backend/infra/mosquitto/passwd`, i file generati in `backend/infra/besu/`, `gateway/.env`, `gateway/secrets/`. Sono già esclusi dai `.gitignore`. Prima di ogni commit conviene comunque controllare con `git status` che non compaiano.

Spegnimento a fine prova: Ctrl+C sul gateway, sul tunnel e sul backend, poi `docker compose stop` nella cartella `backend/`.
