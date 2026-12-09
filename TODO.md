# TODO — Attività rimanenti per completare il progetto

Stato aggiornato al **9 dicembre 2026**.

## Già completato e collaudato

- **Terminale Arduino Uno (`firmware/terminal_2fa/`):** lettura badge MIFARE Classic con challenge Crypto1 settore 1, tastierino 3×4, OLED mascherato, LED bicolore su D5/D6, zeroization RAM di PIN e UID, protocollo seriale con `READY` periodico e timeout separato (`WaitingResult` 6 s). Collaudato su banco reale ([cablaggio e verbale](docs/hardware/current_wiring.md)). Aggiornato il messaggio `ERRORE LETTURA` / `RIPROVA` per errori RF transitori (da ricaricare sull'Uno).
- **Gateway Raspberry Pi Zero W (`gateway/`):** servizio Python con SQLite (`WAL`), `Argon2id` (`19 MiB, t=2, p=1`, ~2,0 s reali), backoff progressivo sui tentativi PIN, pseudonimizzazione `HMAC-SHA256`, policy locale (ruolo, turno, revoca, scadenza), firma `ECDSA P-256` (`RFC 8785`, ~200 ms reali), coda offline, client MQTT e script `setup_pi.sh`.
- **Backend e Blockchain (`backend/`, `blockchain/` — parte di Raffaele):** Mosquitto + MongoDB + Besu permissioned (QBFT) in Docker, validazione schema e verifica firma `ECDSA P-256`, deduplicazione e `acked_up_to`, ancoraggio automatico dei lotti con albero di Merkle (`RFC 6962`), prova di inclusione (`npm run prove`), cancellazione a scadenza (`RETENTION_SECONDS`), allarme PIN errati ripetuti (`PIN_FAILURE_BURST`), contratto `AuditAnchor`.
- **Integrazione end-to-end hardware → Besu (`gw-02`, 9 dicembre 2026):** tutti e **3 gli scenari dimostrativi** (in turno, fuori turno, offline + sincronizzazione) e l'**allarme `PIN_FAILURE_BURST`** sono stati collaudati dal vivo su hardware reale fino all'ancoraggio su Besu e alla verifica `npm run prove --tamper` ([verbale completo](docs/prove-integrazione-2026-12-09.md)). Chiavi pubbliche registrate per `gw-01` (Gabriel) e `gw-02` (Enrico).

---

## 1. Integrazione Pi ↔ Backend e Scenario 3 (Completata il 9 dicembre 2026)

- [x] **Registrare la chiave pubblica del Raspberry Pi nel backend** (`gw-01` / `gw-01-k1` di Gabriel e `gw-02` / `gw-02-k1` di Enrico in `backend/config/gateways.json`) e configurare l'utente MQTT dedicato sul broker.
- [x] **Collaudare dal vivo lo Scenario 3 (offline → riconnessione → sincronizzazione):** verificato su `gw-02` con coda offline (`online: false`), riconnessione automatica via tunnel SSH, svuotamento coda dopo `acked_up_to` e verifica della prova di inclusione su Besu ([verbale](docs/prove-integrazione-2026-12-09.md)).

**Perché serve:** chiude il terzo scenario dimostrativo concordato e prova l'interoperabilità reale tra il servizio Python sul Pi Zero W e il backend Node.js.

---

## 2. Cifratura del canale MQTT con TLS 1.3 e mTLS (Completata il 9 dicembre 2026)

- [x] **Generare CA locale e certificati ECDSA** (`backend/scripts/setup-mtls.sh`, esclusi da Git in `backend/infra/mosquitto/certs/`) per broker Mosquitto, backend (`CN = backend`) e gateway (`CN = gw-01`, `CN = gw-02`).
- [x] **Abilitare mTLS su Mosquitto** (`mosquitto-mtls.conf` + `docker-compose.mtls.yml`, porta `8883`, `tls_version tlsv1.3`, `require_certificate true`, `use_identity_as_username true`) e configurare TLS 1.3 mTLS in `backend/src/index.js` e `gateway/mqtt_client.py`.
- [x] **Verificare i casi di rifiuto e prova dal vivo su Pi `gw-02`:** confermati rifiuto senza certificato client (`alert 116`), rifiuto CA sconosciuta (`alert 48`), rifiuto ACL cross-gateway (`Not authorized`) e traffico live `gw-02` + `ac-backend` in `TLSv1.3` (`TLS_AES_256_GCM_SHA384`) senza tunnel SSH.

**Perché serve:** oggi Mosquitto gira in chiaro su `localhost`; mTLS è il livello che garantisce la **cifratura in transito** e l'autenticazione reciproca forte tra gateway e broker (requisito sia di IoT Security sia di Sicurezza dei Dati).

---

## 3. Distribuzione firmata della policy e revoche da remoto (Completata il 9 dicembre 2026)

- [x] **Lato gateway (`gateway/crypto_utils.py`, `policy.py`, `controller.py`, `mqtt_client.py`):** sottoscrizione automatica a `ac/v1/<gateway_id>/policy`, verifica firma `ECDSA P-256` (`ES256`) su JSON canonico `RFC 8785`, controlli anti-rollback (`version > current`) e scadenza (`expires_at > now`), salvataggio in SQLite ed emissione di `POLICY_APPLIED`.
- [x] **Lato backend (`backend/scripts/setup-policy-key.sh`, `src/policy-signer.js`, `scripts/publish-policy.js`):** chiave dedicata `ECDSA P-256` (esclusa da Git in `backend/infra/policy/`), firma e pubblicazione retained QoS 1 su `ac/v1/<gateway_id>/policy` via `npm run publish-policy -- <gateway_id> <policy.json>` (anche su TLS 1.3 mTLS).

**Perché serve:** permette di applicare revoche e cambi turno dal PC/dashboard senza intervenire manualmente con `provision.py` sul Raspberry Pi, dimostrando anche il funzionamento della finestra di mancata conoscenza delle revoche in modalità offline.

---

## 4. Completamento Backend, Blockchain e Dashboard (Da coordinare con Raffaele)

*(Le scelte di dettaglio e i tempi di questa sezione restano flessibili in base al lavoro di Raffaele su `backend/` e `blockchain/`.)*

- [x] **Batcher Merkle e ancoraggio automatico verso `AuditAnchor`:** implementato in `backend/src/anchor/` (`anchorer.js`, `merkle.js`, `proof.js`, `retention.js`, `registry.js`) e collaudato su hardware reale il 9 dicembre 2026 con `npm run prove --tamper`.
- [x] **API Express + Dashboard React minima (`backend/src/api.js`, `frontend/`):** console auditor pseudonimizzata con autenticazione Bearer (`API_AUDITOR_TOKEN`), viste Eventi (con esito fattori `badge`/`pin`), Lotti Besu (senza `nonce`), verifica prova Merkle on-chain e gestione allarmi `PIN_FAILURE_BURST` (86 test backend, 0 vulnerabilità backend e frontend).
- [ ] **Anagrafica operatori separata (lato backend, facoltativa):** collezione distinta dal registro eventi e separata dalla console auditor (in ottica GDPR) per associare `subject` a un operatore fittizio, gestibile solo dal ruolo Responsabile Biosicurezza una volta attiva la distribuzione policy via MQTT.

**Perché serve:** rende visibile e verificabile tutta la parte di **Sicurezza dei Dati** (audit immutabile, Merkle proof, conformità GDPR e controllo accessi centralizzato) durante la presentazione ai docenti.

---

## 5. Rifiniture firmware (Priorità bassa — lato IoT)

*(Il montaggio hardware resta quello definitivo collaudato il 2 dicembre in [docs/hardware/current_wiring.md](docs/hardware/current_wiring.md): nessun altro componente fisico da aggiungere.)*

- [ ] **Hardening opzionale su `terminal_2fa.ino`** (da [firmware/terminal_2fa/security_review.md](firmware/terminal_2fa/security_review.md)): valutare Watchdog Timer hardware (`avr/wdt.h`) e comportamento sulla 5ª cifra (ignorarla invece di annullare la sessione).

---

## 6. Verifica finale e consegna d'esame

- [ ] **Prova generale end-to-end dei 3 scenari** con tutti i componenti accesi (Arduino Uno + Pi Zero W + PC con Mosquitto/MongoDB/Besu/Dashboard).
- [ ] **Allineamento documentazione finale:** controllare che `README.md`, `architecture_guidelines.md`, `docs/event-schema.md` e `gateway/README.md` rispecchino esattamente ciò che gira in demo, senza dichiarare protezioni non attive.
- [ ] **Slide / relazione con modello di minaccia e limiti espliciti:**
  - limiti di **Crypto1 / MIFARE Classic** (mitigati dal secondo fattore PIN + Argon2id + backoff);
  - assunzione di **perimetro fisico incassato** per la seriale USB (alternativa AEAD lightweight solo se bus esposto);
  - compromessi hardware del banco demo (LED bicolore su `D5`/`D6` dell'Uno per Pi Zero W privo di header GPIO saldati — con `gateway/led.py` già pronto per GPIO — e collegamenti SPI diretti sull'RC522);
  - limiti della protezione chiavi su disco sul Pi (assenza di Secure Element / TPM / PUF);
  - finestra di eventi non ancora ancorati on-chain e natura permissioned della rete Besu locale.
