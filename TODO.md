# TODO — Attività rimanenti per completare il progetto

Stato aggiornato al **20 dicembre 2026**.

## Già completato e collaudato

- **Terminale Arduino Uno (`firmware/terminal_2fa/`):** lettura badge MIFARE Classic con challenge Crypto1 settore 1, tastierino 3×4 con **PIN a 6 cifre**, OLED mascherato, LED bicolore su D5/D6, zeroization RAM di PIN e UID, protocollo seriale con `READY` periodico e timeout separato (`WaitingResult` 6 s). Collaudato su banco reale ([cablaggio e verbale](docs/hardware/current_wiring.md)). Aggiornato con `ERRORE LETTURA` / `RIPROVA` e PIN a 6 cifre (da ricaricare sull'Uno).
- **Gateway Raspberry Pi Zero W (`gateway/`):** servizio Python con SQLite (`WAL`), **PIN a 6 cifre** con `Argon2id` (`19 MiB, t=2, p=1`, ~2,0 s reali), generazione casuale e blocco PIN banali in `provision.py`, backoff progressivo (3/6/9 errori) + **blocco definitivo al 10° errore consecutivo** (`provision.py unlock`, rif. FIPS 201-3), pseudonimizzazione `HMAC-SHA256`, policy locale firmata (ruolo, turno, revoca, scadenza), firma `ECDSA P-256` deterministica (`RFC 6979` + `RFC 8785`, ~200 ms reali), coda offline, client MQTT TLS 1.3 mTLS, script `setup_pi.sh` (`9/9` test automatici) e servizio `systemd` (`install_service.sh` + `ac-gateway.service.template`) per avvio automatico al boot anche offline.
- **Avvio rapido lato PC e aggiornamento gateway `gw-01`/`gw-02` (15–19 dicembre 2026):** aggiunti script di avvio unificati per Docker + Backend + Dashboard ([start-backend.sh](start-backend.sh) per macOS/Linux/WSL, [start-backend.ps1](start-backend.ps1) e [start-backend.bat](start-backend.bat) per Windows nativo) e il runbook operativo per la presentazione ([docs/guida-demo.md](docs/guida-demo.md)). Aggiornati sia **`gw-01`** (17 dicembre) sia **`gw-02`** (19 dicembre, con `MQTT_HOST` via mDNS + hotspot configurato): `9/9` test superati su Pi Zero W, `ac-gateway.service` attivo al boot, policy locali rinnovate e nuovi PIN casuali a 6 cifre.
- **Backend, Blockchain e Dashboard (`backend/`, `blockchain/`, `frontend/` — parte di Raffaele):** Mosquitto (TLS 1.3 mTLS con `ca.key` isolata in `backend/infra/pki/`) + MongoDB + Besu permissioned (QBFT) in Docker, validazione schema e verifica firma `ECDSA P-256`, deduplicazione e `acked_up_to`, ancoraggio automatico dei lotti con albero di Merkle (`RFC 6962`), prova di inclusione (`npm run prove`), cancellazione a scadenza (`RETENTION_SECONDS`), allarme `PIN_FAILURE_BURST`, dashboard auditor con indagine motivata + notifica on-chain, registro consultazioni e **blocchi di conservazione per indagini** (*legal hold*), contratti `AuditAnchor` e `AdminLogAnchor`, registro degli amministratori con catena di hash ancorata su Besu, copie di sicurezza cifrate (ECDH P-256 + AES-256-GCM) con prova di ripristino (test: `npm test` 160/160, `npm run test:mongo`, `npx hardhat test`).
- **Sicurezza aggiunta dal 15 al 20 dicembre 2026 (parte di Raffaele):** revoca dei certificati mTLS con CRL (`backend/scripts/pki-mtls.sh`); policy dei gateway gestita dal backend, con rinnovo automatico ogni 6 ore e validità 72 ore (`npm run policy`) e importazione dal Pi con un comando (`npm run policy -- import-from-pi`); utenti nominativi della dashboard con **permessi per ruolo** (minimo privilegio); campagne d'attacco ripetute contro backend (A1–A7, E1–E6, B1–B4, R1–R4b) e broker reale (C1–C11) e misure di resistenza del PIN, tutte riproducibili con `docs/relazione/analisi/misura.sh` (capitolo 10 della relazione).
- **Integrazione end-to-end hardware → Besu (`gw-02`, 9 dicembre 2026):** tutti e **3 gli scenari dimostrativi** (in turno, fuori turno, offline + sincronizzazione) e l'**allarme `PIN_FAILURE_BURST`** sono stati collaudati dal vivo su hardware reale fino all'ancoraggio su Besu e alla verifica `npm run prove --tamper` ([verbale completo](docs/prove-integrazione-2026-12-09.md)). Chiavi pubbliche registrate per `gw-01` (Gabriel) e `gw-02` (Enrico).

---

## 1. Integrazione Pi ↔ Backend e Scenario 3 (Completata il 9 dicembre 2026)

- [x] **Registrare la chiave pubblica del Raspberry Pi nel backend** (`gw-01` / `gw-01-k1` di Gabriel e `gw-02` / `gw-02-k1` di Enrico in `backend/config/gateways.json`) e configurare l'utente MQTT dedicato sul broker.
- [x] **Collaudare dal vivo lo Scenario 3 (offline → riconnessione → sincronizzazione):** verificato su `gw-02` con coda offline (`online: false`), riconnessione automatica via tunnel SSH, svuotamento coda dopo `acked_up_to` e verifica della prova di inclusione su Besu ([verbale](docs/prove-integrazione-2026-12-09.md)).

**Perché serve:** chiude il terzo scenario dimostrativo concordato e prova l'interoperabilità reale tra il servizio Python sul Pi Zero W e il backend Node.js.

---

## 2. Cifratura del canale MQTT con TLS 1.3 e mTLS (Completata il 9 dicembre 2026)

- [x] **Generare CA locale e certificati ECDSA** (`backend/scripts/setup-mtls.sh`, esclusi da Git: `ca.key` isolata in `backend/infra/pki/` fuori dal container del broker; in `backend/infra/mosquitto/certs/` solo i certificati e le chiavi del broker/client) per broker Mosquitto, backend (`CN = backend`) e gateway (`CN = gw-01`, `CN = gw-02`).
- [x] **Abilitare mTLS su Mosquitto** (`mosquitto-mtls.conf` + `docker-compose.mtls.yml`, porta `8883`, `tls_version tlsv1.3`, `require_certificate true`, `use_identity_as_username true`) e configurare TLS 1.3 mTLS in `backend/src/index.js` e `gateway/mqtt_client.py`.
- [x] **Verificare i casi di rifiuto e prova dal vivo su Pi `gw-02`:** confermati rifiuto senza certificato client (`alert 116`), rifiuto CA sconosciuta (`alert 48`), rifiuto ACL cross-gateway (`Not authorized`) e traffico live `gw-02` + `ac-backend` in `TLSv1.3` (`TLS_AES_256_GCM_SHA384`) senza tunnel SSH.

**Perché serve:** garantisce la **cifratura in transito** e l'autenticazione reciproca forte tra gateway e broker (requisito sia di IoT Security sia di Sicurezza dei Dati).

---

## 3. Distribuzione firmata della policy e revoche da remoto (Completata il 9 dicembre 2026)

- [x] **Lato gateway (`gateway/crypto_utils.py`, `policy.py`, `controller.py`, `mqtt_client.py`):** sottoscrizione automatica a `ac/v1/<gateway_id>/policy`, verifica firma `ECDSA P-256` (`ES256`) su JSON canonico `RFC 8785`, controlli anti-rollback (`version > current`) e scadenza (`expires_at > now`), salvataggio in SQLite ed emissione di `POLICY_APPLIED`.
- [x] **Lato backend (`backend/scripts/setup-policy-key.sh`, `src/policy-signer.js`, `scripts/publish-policy.js`):** chiave dedicata `ECDSA P-256` (esclusa da Git in `backend/infra/policy/`), firma e pubblicazione retained QoS 1 su `ac/v1/<gateway_id>/policy` via `npm run publish-policy -- <gateway_id> <policy.json>` (anche su TLS 1.3 mTLS).

- [x] **Policy gestita dal backend (20 dicembre 2026):** `npm run policy` (import, `import-from-pi`, revoca, turni) con firma e rinnovo automatici; `publish-policy` resta solo per i gateway non gestiti.

**Perché serve:** permette di applicare revoche e cambi turno dal PC (`npm run policy`, eseguito dall'amministratore e annotato nel registro degli amministratori) senza intervenire manualmente con `provision.py` sul Raspberry Pi, dimostrando anche il funzionamento della finestra di mancata conoscenza delle revoche in modalità offline.

---

## 4. Completamento Backend, Blockchain e Dashboard (Da coordinare con Raffaele)

*(Le scelte di dettaglio e i tempi di questa sezione restano flessibili in base al lavoro di Raffaele su `backend/` e `blockchain/`.)*

- [x] **Batcher Merkle e ancoraggio automatico verso `AuditAnchor`:** implementato in `backend/src/anchor/` (`anchorer.js`, `merkle.js`, `proof.js`, `retention.js`, `registry.js`) e collaudato su hardware reale il 9 dicembre 2026 con `npm run prove --tamper`.
- [x] **API Express + Dashboard React (`backend/src/api.js`, `frontend/`):** console pseudonimizzata con utenti nominativi (`npm run api-user`, ruoli `AUDITOR`, `BIOSICUREZZA`, `DPO`) e permessi per ruolo, viste Eventi (pseudonimi abbreviati ed esito fattori `badge`/`pin`), Lotti Besu (senza `nonce`), verifica prova Merkle on-chain, allarmi `PIN_FAILURE_BURST` con indagine motivata e notifica on-chain, registro consultazioni, diritto di accesso riservato al DPO e **blocchi di conservazione per indagini**.
- [ ] **Anagrafica operatori separata (lato backend, facoltativa):** collezione distinta dal registro eventi e separata dalla console auditor (in ottica GDPR) per associare `subject` a un operatore fittizio, gestibile solo dal ruolo Responsabile Biosicurezza una volta attiva la distribuzione policy via MQTT. Non serve alla demo: da decidere insieme se farla.

**Perché serve:** rende visibile e verificabile tutta la parte di **Sicurezza dei Dati** (audit immutabile, Merkle proof, conformità GDPR e controllo accessi centralizzato) durante la presentazione ai docenti.

---

## 5. Rifiniture firmware (Priorità bassa — lato IoT)

*(Il montaggio hardware resta quello definitivo collaudato il 2 dicembre in [docs/hardware/current_wiring.md](docs/hardware/current_wiring.md): nessun altro componente fisico da aggiungere.)*

- [ ] **Hardening opzionale su `terminal_2fa.ino`** (da [firmware/terminal_2fa/security_review.md](firmware/terminal_2fa/security_review.md)): valutare Watchdog Timer hardware (`avr/wdt.h`) e comportamento sulla 7ª cifra (ignorarla invece di annullare la sessione).
- [x] **Durata e rinnovo della policy offline (`expires_at`) — decisi:** validità 72 ore e rinnovo automatico dal backend ogni 6 ore per i gateway gestiti (`backend/src/policy-renewer.js`, `npm run policy`, README del backend). Situazione precedente: oggi `provision.py init` imposta 24 ore (fail-closed alla scadenza) e `add-operator`/`set-shift` non rinnovano `expires_at`. Concordare la durata della finestra offline da dichiarare nella relazione (compromesso tra continuità operativa e finestra massima di esposizione delle revoche, es. 24–72 h con rinnovo periodico automatico quando il varco è online) e la procedura operativa per la demo d'esame.

---

## 6. Verifica finale e consegna d'esame

- [x] **Aggiornare `gw-02` (Raspberry Pi Zero W di Enrico):** completato il 19 dicembre (`git pull`, `9/9` test, `ac-gateway.service` attivo al boot, `MQTT_HOST` su mDNS + hotspot, policy `version=11` e nuovo PIN a 6 cifre).
- [ ] **Ricaricare il firmware aggiornato sull'Arduino Uno** (`firmware/terminal_2fa/terminal_2fa.ino` con PIN a 6 cifre e `ERRORE LETTURA` / `RIPROVA`): completato e verificato su banco **`gw-01`** il 19 dicembre (variante [`firmware/terminal_2fa_gw01/`](firmware/terminal_2fa_gw01/) con tastierino specchiato e riga 4 su `D4`); resta da ricaricare su **`gw-02`**.
- [ ] **Scegliere il PC principale e quello di riserva per la demo:** stessa chiave delle policy sui due PC (`backend/infra/policy/policy.key`, copiata fuori da Git), `MQTT_HOST` del gateway sul PC scelto, broker con mTLS attivo.
- [ ] **Importare la policy dei Pi nel backend alla prova generale:** `npm run policy -- import-from-pi <gateway> <utente>@<IP_PI>` per `gw-01` e `gw-02`, poi controllare `Policy remota applicata` nel log del gateway (README del backend).
- [ ] **Verificare sul Mac** `setup-policy-key.sh` e `pki-mtls.sh crl` (OpenSSL di macOS).
- [ ] **Cancellazione automatica delle credenziali degli addetti revocati dopo 12 mesi** (lato gateway), poi aggiornare DPIA, registro dei trattamenti, procedura 2.4 e limiti nelle conclusioni.
- [x] **Aggiornare `docs/guida-demo.md` (22 dicembre 2026):** scenario 2 con `npm run policy -- shift`; accesso alla dashboard con un utente nominativo (il token unico non vale più quando esistono utenti).
- [x] **Relazione, capitolo 3 (21 dicembre 2026):** rimando alla sezione sulla policy gestita dal backend (`\ref{sec:policy-backend}`) e titolo del paragrafo sulla policy più corto.
- [ ] **Verificare `start-backend.bat` su Windows** (dopo `git pull`) e controllare che `MQTT_HOST` in `gateway/.env` punti all'IP del PC scelto per la demo.
- [ ] **Prova generale end-to-end dei 3 scenari** con tutti i componenti accesi (Arduino Uno + Pi Zero W + PC con Mosquitto/MongoDB/Besu/Dashboard).
- [ ] **Allineamento documentazione finale:** controllare che `README.md`, `architecture_guidelines.md`, `docs/event-schema.md` e `gateway/README.md` rispecchino esattamente ciò che gira in demo, senza dichiarare protezioni non attive.
- [ ] **Slide / relazione con modello di minaccia e limiti espliciti:**
  - limiti di **Crypto1 / MIFARE Classic** (mitigati dal secondo fattore PIN + Argon2id + backoff);
  - assunzione di **perimetro fisico incassato** per la seriale USB (alternativa AEAD lightweight solo se bus esposto);
  - compromessi hardware del banco demo (LED bicolore su `D5`/`D6` dell'Uno per Pi Zero W privo di header GPIO saldati — con `gateway/led.py` già pronto per GPIO — e collegamenti SPI diretti sull'RC522);
  - limiti della protezione chiavi su disco sul Pi (assenza di Secure Element / TPM / PUF);
  - finestra di eventi non ancora ancorati on-chain e natura permissioned della rete Besu locale.
