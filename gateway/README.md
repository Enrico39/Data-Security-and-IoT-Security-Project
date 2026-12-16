# Gateway locale Raspberry Pi Zero W

Servizio Python del controllore al varco (Pi 1). Comunica via USB seriale con l'Arduino Uno ([`firmware/terminal_2fa`](../firmware/terminal_2fa/README.md)), verifica credenziali e policy locali in SQLite, comanda il LED rosso/verde su GPIO, firma gli eventi in formato [`docs/event-schema.md`](../docs/event-schema.md) e li sincronizza via MQTT verso il backend.

## Caratteristiche di sicurezza implementate

- **PIN a 6 cifre con Argon2id** (`19 MiB`, `t=2`, `p=1` — minimo OWASP, misurato ~2,0 s reali su Pi Zero W `armv6l`), generazione casuale sicura e blocco dei PIN banali in `provision.py`, più backoff progressivo sui tentativi errati (3 errori → 60 s, 6 → 5 min, 9 → 15 min) e **blocco definitivo al 10° errore consecutivo** (sblocco solo amministrativo via `provision.py unlock`, riferimento FIPS 201-3 / NIST SP 800-73-4), persistito in SQLite.
- **Pseudonimizzazione a chiave:** `subject = hex(HMAC-SHA256(K_pseud, UID_MAIUSCOLO))`. Nessun PIN o UID viene mai scritto nei log o negli eventi.
- **Firma alla fonte:** `ECDSA P-256` (`ES256`) con `SHA-256` e canonicalizzazione `RFC 8785`, codifica DER + base64 (`cryptography` + `rfc8785`). Misurato ~200 ms su Pi Zero W.
- **Coda offline persistente:** `seq` strettamente crescente salvato in SQLite (`WAL` + `synchronous=FULL`), ritrasmissione ordinata su MQTT `QoS 1` e pulizia solo dopo `acked_up_to` dal backend.
- **Segreti fuori da Git:** `secrets/gateway.key`, `secrets/k_pseud.bin` (permessi `0600`), `data/gateway.db` e `.env` sono esclusi da `.gitignore`.

## Installazione sul Raspberry Pi Zero W (`armv6l`)

### Setup automatico in un comando (consigliato)

```bash
cd gateway
bash setup_pi.sh
```

Lo script installa i pacchetti precompilati via `apt`, crea `.venv`, prepara `.env` (`0600`), inizializza chiavi e SQLite ed esegue i test automatici.

### Setup manuale equivalente

```bash
sudo apt update
sudo apt install -y python3-serial python3-cryptography python3-argon2 python3-paho-mqtt python3-gpiozero python3-venv

cd gateway
python3 -m venv --system-site-packages .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
chmod 600 .env
```

## Provisioning e preparazione dei 3 scenari demo

```bash
# 1. Inizializza chiavi (secrets/), chiave pubblica (data/public_key.pem) e policy
.venv/bin/python provision.py init

# 2. Registra un operatore fittizio (PIN di 6 cifre generato casualmente; sostituire <UID_HEX> con il badge di banco)
.venv/bin/python provision.py add-operator --id op-01 --uid <UID_HEX> --role technician
# Oppure con PIN manuale di 6 cifre non banale:
.venv/bin/python provision.py add-operator --id op-01 --uid <UID_HEX> --pin 482917 --role technician

# Sblocco amministrativo dopo blocco PIN definitivo (10 errori consecutivi):
.venv/bin/python provision.py unlock --id op-01

# Scenario 1 (in turno, 00:00-23:59):
.venv/bin/python provision.py set-shift --role technician --from 00:00 --to 23:59

# Scenario 2 (fuori turno):
.venv/bin/python provision.py set-shift --role technician --closed

# Controllo coda locale degli eventi firmati:
.venv/bin/python provision.py queue
```

## Avvio del servizio

```bash
.venv/bin/python main.py
```

### Avvio automatico al boot (`systemd`, anche offline)

Per far partire il gateway automaticamente all'accensione del Raspberry Pi (senza dover aprire SSH):

```bash
bash install_service.sh
```

Log in tempo reale: `journalctl -u ac-gateway.service -f` · Rimozione: `bash install_service.sh --uninstall`.

## Test automatici (senza hardware)

```bash
python3 -m unittest discover -s tests -v
```

## Misure sul PIN per la relazione

`bench/misura_pin.py` conta i PIN ammessi da `validate_pin()`, simula l'attacco alla porta con i blocchi veri di `db.py` (database temporaneo, orologio simulato) e misura sul computer in uso il tempo di Argon2id con i parametri del gateway e di SHA-256. Si esegue su un PC, non sul Pi, con `bash docs/relazione/analisi/misura.sh`, che prepara l'ambiente Python in `bench/.venv` con `bench/requirements.txt`. Scrive i CSV in `docs/relazione/analisi/dati/`.
