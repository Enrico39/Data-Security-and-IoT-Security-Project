# Data-Security-and-IoT-Security-Project

Progetto universitario congiunto di **Sicurezza dei Dati** e **IoT Security**: prototipo di controllo accessi a due fattori (**badge NFC + PIN**) con decisioni locali anche offline, audit firmato con curve ellittiche e ancoraggio on-chain conforme al GDPR.

## Architettura in breve

- **Terminale utente (Arduino Uno)** — Lettore NFC RC522, tastierino 3×4 (collegamento diretto, senza 74HC595), display OLED e LED bicolore provvisorio su D5/D6; comunica via USB seriale locale con il Raspberry Pi.
- **Gateway locale (Raspberry Pi Zero W)** — Servizio Python (`gateway/`) con SQLite: gestisce sessioni brevi, verifica PIN a 6 cifre (`Argon2id` + backoff progressivo e blocco definitivo al 10° errore), applica la policy locale firmata (ruolo, turno, revoca, scadenza), comanda il LED rosso/verde (finestra simulata di 5 s), pseudonimizza l'operatore (`HMAC-SHA256`) e firma gli eventi (`ECDSA P-256` deterministico `RFC 6979` su JSON canonico `RFC 8785`).
- **Backend PC (`backend/`) e Dashboard Auditor (`frontend/`)** — Mosquitto (TLS 1.3 con **mTLS** e `ca.key` isolata in `backend/infra/pki/`) + MongoDB + Node.js/Express + React/Vite. Riceve gli eventi via MQTT (`QoS 1`), verifica firme e sequenze, deduplica, conferma `acked_up_to`, distribuisce policy firmate (`ES256`), rileva allarmi `PIN_FAILURE_BURST`, ancora i lotti su Besu, gestisce la cancellazione a scadenza (`RETENTION_SECONDS`) con blocchi di conservazione per indagini ed espone la console auditor protetta da token Bearer (senza mai esporre il `nonce`).
- **Registro on-chain (`blockchain/`, Hyperledger Besu permissioned + Solidity/Hardhat)** — Contratto `AuditAnchor` che registra commitment GDPR-compliant (Merkle tree `RFC 6962` + `nonce` off-chain), stato di cancellazione (`eraseBatch`) e accessi di audit con finalità dichiarata (`notifyAccess`).

## Struttura del repository

| Percorso | Contenuto | Documentazione |
| --- | --- | --- |
| `firmware/terminal_2fa/` | Firmware Arduino Uno (badge + PIN + OLED) e protocollo seriale | [firmware/terminal_2fa/README.md](firmware/terminal_2fa/README.md) |
| `gateway/` | Servizio Python su Raspberry Pi Zero W (Argon2id, policy SQLite, firma ES256, coda offline, MQTT) | [gateway/README.md](gateway/README.md) |
| `backend/` | Mosquitto, MongoDB, Besu (Docker), verifica/ingestion MQTT, ancoraggio Merkle, allarmi e API Express | [backend/README.md](backend/README.md) |
| `frontend/` | Dashboard React + Vite per l'auditor (eventi, lotti Besu, verifica prove Merkle, allarmi) | [frontend/README.md](frontend/README.md) |
| `blockchain/` | Contratto Solidity `AuditAnchor`, test Hardhat e script Besu | [blockchain/README.md](blockchain/README.md) |
| `docs/` | Schemi hardware, formato eventi, conformità GDPR, guida integrazione e verbali di prova | [docs/event-schema.md](docs/event-schema.md) · [docs/guida-integrazione-gateway.md](docs/guida-integrazione-gateway.md) · [docs/compliance/README.md](docs/compliance/README.md) |
| `tests/` | Sketch isolati per componente (RFID, tastierino, display, integrazione, archivio AS608) e prova firma Python ↔ Node | [tests/signature_interop/README.md](tests/signature_interop/README.md) |

## Documenti principali

- [Linee guida architetturali e scelte crittografiche](architecture_guidelines.md)
- [Guida pratica di integrazione Pi → Mosquitto → Backend → Besu](docs/guida-integrazione-gateway.md) · [Guida setup Windows/WSL2 con mTLS](docs/guida-setup-windows.md)
- [Verbale prove end-to-end su hardware reale (9 dicembre 2026)](docs/prove-integrazione-2026-12-09.md)
- [Pacchetto conformità GDPR e DPIA (scenario laboratorio BSL-3)](docs/compliance/README.md)
- [Formato degli eventi, firme, policy e ancoraggio on-chain](docs/event-schema.md)
- [Cablaggio attuale del terminale 2FA](docs/hardware/current_wiring.md)
- [Attività rimanenti e coordinamento (TODO)](TODO.md)
