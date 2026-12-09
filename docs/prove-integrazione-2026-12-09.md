# Verbale prove di integrazione end-to-end (9 dicembre 2026)

## Obiettivo e perimetro della prova

Verifica su **hardware reale** dell'intera catena descritta in [`docs/guida-integrazione-gateway.md`](guida-integrazione-gateway.md):

**Arduino Uno (RC522 + tastierino 3×4 + OLED + LED D5/D6) → Raspberry Pi Zero W (`gw-02`) → Tunnel SSH → Mosquitto → Backend Node.js → MongoDB → Hyperledger Besu (`AuditAnchor`, QBFT)**

Per preservare la chiave pubblica già registrata da Gabriel (`gw-01` / `gw-01-k1`), il Raspberry Pi Zero W di Enrico è stato affiancato come **`gw-02`** (`kid: gw-02-k1`, chiave pubblica in [`backend/config/keys/gw-02.pem`](../backend/config/keys/gw-02.pem) registrata in [`backend/config/gateways.json`](../backend/config/gateways.json), utente MQTT dedicato `gw-02`).

## Ambiente verificato

- **PC (macOS, Colima 4 GiB RAM):** `ac-mosquitto` (`127.0.0.1:1884`), `ac-mongo` (`127.0.0.1:27018`), `ac-besu` (`127.0.0.1:8545`, `chainId 20262`, QBFT).
- **Contratto `AuditAnchor`:** installato con finestre da `60 s` (`ANCHOR_WINDOW_SECONDS=60`), `RETENTION_SECONDS` disattivato per la prova.
- **Test automatici eseguiti prima della prova:**
  - `backend/`: `npm audit` (0 vulnerabilità), `npm test` (**78/78** test superati, inclusi ancoraggio, cancellazione a scadenza, rifiuto replay e allarme PIN errati).
  - `blockchain/`: `npx hardhat test` (**24/24** test superati).
- **Raspberry Pi Zero W (`armv6l`):** orologio sincronizzato (`timedatectl`: `System clock synchronized: yes`), policy locale rinnovata per 24 h (`op-01`, ruolo `technician`), tunnel SSH inverso cifrato verso `127.0.0.1:1884`.
- **Nota operativa riscontrata su banco:** due servizi preesistenti sul Pi (`arkart-bridge.service`, che accedeva anche alla seriale, e `arkart-camera.service`, ~78% CPU) interferivano con `/dev/ttyACM0` e con i tempi di risposta di `Argon2id`. Fermati temporaneamente (`systemctl stop`), la seriale e i tempi di risposta sono rientrati nella norma (conferma della lezione in `AGENTS.md`: accesso esclusivo alle periferiche).

---

## Scenari verificati dal vivo su hardware

### Scenario 1 — Accesso valido in turno (online)

- **Configurazione:** turno `technician` aperto (`00:00–23:59`).
- **Azione:** passaggio badge `op-01` + PIN corretto.
- **Esito osservato:** LED verde acceso per 5 s; eventi `gw-02/2` (`ACCESS_GRANTED`) e `gw-02/3` (`SIMULATED_UNLOCK_ENDED`) firmati in `ECDSA P-256`, accettati dal backend (`acked_up_to: 3`) e ancorati nel **lotto 25** (blocco `2254`).
- **Verifica crittografica (`npm run prove -- gw-02 2 --tamper`):** **5/5 OK** (`prova verificata`, `commitment uguale a quello registrato su Besu`, `lotto attivo`, `evento alterato respinto`, `accesso notificato al registro` al blocco `2272`).

### Scenario 2 — Stesse credenziali fuori turno (online)

- **Configurazione:** turno `technician` chiuso (`provision.py set-shift --role technician --closed`).
- **Azione:** passaggio badge `op-01` + PIN corretto.
- **Esito osservato:** autenticazione completata (senza rivelare il turno prima del PIN, per anti-enumerazione), autorizzazione negata con LED rosso; evento `gw-02/5` (`ACCESS_DENIED`, `reason=OUT_OF_SHIFT`, `online=True`) confermato (`acked_up_to: 5`) e ancorato nel **lotto 34** (blocco `2524`).
- **Verifica crittografica (`npm run prove -- gw-02 5 --tamper`):** **5/5 OK** (incluso rifiuto evento alterato `type → ACCESS_GRANTED` e notifica auditor al blocco `2538`).

### Scenario 3 — Accesso consentito offline e sincronizzazione automatica

- **Configurazione:** turno `technician` riaperto (`00:00–23:59`), tunnel SSH verso Mosquitto interrotto per simulare l'assenza del backend.
- **Azione:** un tentativo con PIN errato (`seq 6`, LED rosso) seguito da un accesso valido (`seq 7` `ACCESS_GRANTED` con LED verde 5 s e `seq 8` `SIMULATED_UNLOCK_ENDED`).
- **Verifica coda offline sul Pi (`provision.py queue`):** 3 eventi firmati in coda locale SQLite con `online=False` (`seq 6, 7, 8`).
- **Riconnessione:** riaperto il tunnel SSH senza riavviare `main.py`; il client MQTT si è riconnesso automaticamente, ha trasmesso i 3 eventi, ricevuto `acked_up_to: 8` e svuotato la coda locale (`0` eventi residui).
- **Ancoraggio e verifica (`npm run prove -- gw-02 7 --tamper`):** tutti e 3 gli eventi ancorati nel **lotto 40** (blocco `2704`); prova di inclusione (2 hash, posizione 2 di 3) superata **5/5 OK** (notifica auditor al blocco `2721`).

### Verifica aggiuntiva — Allarme PIN errati ripetuti (`PIN_FAILURE_BURST`)

- **Azione:** 2 ulteriori tentativi con PIN errato sullo stesso badge `op-01` (`seq 9`, `seq 10`), sommati al tentativo offline `seq 6` entro la finestra di 10 minuti (nonostante l'accesso riuscito `seq 7` intermedio).
- **Esito osservato:** il backend ha emesso il warning `ALLARME: PIN errati ripetuti sullo stesso badge` (`attempts: 3`, `gateways: ["gw-02"]`) e `check-db.sh` ha riportato `allarmi: 1 (aperti: 1)` con `PIN_FAILURE_BURST`.

---

## Modifica firmware registrata e limiti aperti

- **Messaggio errore lettura RF (`firmware/terminal_2fa/terminal_2fa.ino`):** distinti gli errori radio transitori dell'RC522 (`STATUS_TIMEOUT`, `STATUS_COLLISION`, `STATUS_CRC_WRONG`) dal rifiuto del badge, mostrando sull'OLED `ERRORE LETTURA` / `RIPROVA` senza chiudere la sessione armata e senza esporre stato di autorizzazione.
  - **Stato verifica:** modifica verificata solo tramite revisione del codice; **non ancora compilata né ricaricata sull'Arduino Uno** (`arduino-cli` non presente sul Mac di prova). Da compilare e collaudare sul banco prima della demo.
- **Limiti ancora aperti (invariati rispetto a `architecture_guidelines.md`):**
  - trasporto MQTT protetto in questa prova via tunnel SSH (mTLS / TLS 1.3 diretto su Mosquitto ancora da abilitare);
  - autenticazione badge basata su Crypto1 / chiave di fabbrica (non costituisce un fattore di possesso robusto da solo);
  - distribuzione firmata della policy da remoto via MQTT e cancellazione a scadenza `RETENTION_SECONDS` da collaudare nella sessione di prova successiva.
