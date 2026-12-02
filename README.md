# Data-Security-and-IoT-Security-Project

Progetto universitario congiunto di **Sicurezza dei Dati** e **IoT Security**: prototipo di controllo accessi a due fattori (**badge NFC + PIN**) con decisioni locali anche offline, audit firmato con curve ellittiche e ancoraggio on-chain conforme al GDPR.

## Architettura in breve

- **Terminale utente (Arduino Uno)** — Lettore NFC RC522, tastierino 3×4 (via 74HC595) e display OLED; comunica via USB seriale locale con il Raspberry Pi.
- **Gateway locale (Raspberry Pi Zero W)** — Servizio Python con SQLite: gestisce sessioni brevi, verifica PIN (`Argon2id`), applica la policy locale (ruolo, turno, revoca, scadenza), comanda il LED rosso/verde (finestra simulata di 5 s), pseudonimizza l'operatore (`HMAC-SHA256`) e firma gli eventi (`ECDSA P-256` su JSON canonico `RFC 8785`).
- **Backend PC (Mosquitto + MongoDB + Node.js/Express + React)** — Riceve gli eventi via MQTT (`QoS 1`, previsto `TLS 1.3` con mTLS), verifica firme e sequenze, deduplica, conferma `acked_up_to`, distribuisce le policy firmate e forma i lotti.
- **Registro on-chain (Hyperledger Besu permissioned + Solidity/Hardhat)** — Contratto `AuditAnchor` che registra commitment GDPR-compliant (Merkle tree `RFC 6962` + `nonce` off-chain), stato di cancellazione e accessi di audit con finalità dichiarata.

## Struttura del repository

| Percorso | Contenuto | Documentazione |
| --- | --- | --- |
| `firmware/terminal_2fa/` | Firmware Arduino Uno (badge + PIN + OLED) e protocollo seriale | [firmware/terminal_2fa/README.md](firmware/terminal_2fa/README.md) |
| `backend/` | Broker Mosquitto, MongoDB, Besu (Docker) e servizio Node.js di verifica/ingestion | [backend/README.md](backend/README.md) |
| `blockchain/` | Contratto Solidity `AuditAnchor`, test Hardhat e script Besu | [blockchain/README.md](blockchain/README.md) |
| `docs/` | Schemi hardware, formato eventi e lezioni dal progetto di riferimento | [docs/event-schema.md](docs/event-schema.md) · [docs/hardware/current_wiring.md](docs/hardware/current_wiring.md) · [docs/lessons_learned.md](docs/lessons_learned.md) |
| `tests/` | Sketch isolati per componente (RFID, tastierino, display, integrazione, archivio AS608) e prova firma Python ↔ Node | [tests/signature_interop/README.md](tests/signature_interop/README.md) |

## Documenti principali

- [Linee guida architetturali e scelte crittografiche](architecture_guidelines.md)
- [Guida al varco simulato: accesso in turno, dinieghi, tentativi PIN e funzionamento offline](firmware/terminal_2fa/README.md#cosa-succede-al-varco)
- [Formato degli eventi, firme, policy e ancoraggio on-chain](docs/event-schema.md)
- [Cablaggio attuale del terminale 2FA](docs/hardware/current_wiring.md)
