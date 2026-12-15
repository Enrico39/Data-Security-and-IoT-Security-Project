# Istruzioni per gli agenti

## Contesto e fonti

Questo repository contiene un progetto universitario congiunto di Sicurezza dei dati e IoT Security, sviluppato da tre persone. Dal 26 novembre 2026 il prototipo controlla un varco simulato con LED rosso/verde usando **due fattori: badge NFC e PIN** (le prove biometriche AS608 restano in archivio).

Prima di modificare il progetto, leggere `architecture_guidelines.md` e i file del componente interessato. Usare il documento come riferimento architetturale e mantenere codice e documentazione coerenti. In caso di ambiguità, distinguere le decisioni già concordate dalle proposte e dalle capacità hardware ancora da verificare.

Consultare anche `docs/lessons_learned.md` per evidenze, motivazioni e prove derivate dal progetto di riferimento, `docs/event-schema.md` per il contratto di interfaccia tra gateway e backend, `docs/guida-integrazione-gateway.md` per la procedura di collegamento end-to-end e `docs/compliance/` per i documenti GDPR. Confermare le prove hardware e registrare le decisioni prima di introdurre nuove dipendenze.

Ricavare stack, struttura e comandi dai file presenti nei rispettivi moduli (`firmware/`, `gateway/`, `backend/`, `frontend/`, `blockchain/`, `tests/`). Aggiungere dipendenze e componenti solo quando servono al lavoro richiesto.

## Confini architetturali

- Arduino Uno gestisce lettore NFC (RC522), tastierino 3×4 (collegamento diretto, senza 74HC595) e mini display OLED, con il firmware in `firmware/terminal_2fa/` e il cablaggio collaudato in `docs/hardware/current_wiring.md` (con LED bicolore provvisorio su D5/D6 per banco con Pi Zero W privo di header GPIO). D0/D1 sono riservati alla seriale USB verso il Pi. La precedente mappa del 18 novembre (`docs/hardware/terminal_integration.md`, con AS608, 74HC595, rotella e tasto CONFIRM) resta come riferimento d'archivio; non riusare i pin degli sketch isolati senza adattare il firmware.
- Raspberry Pi Zero W (Pi 1) esegue il servizio locale in Python (`gateway/`), verifica le credenziali (Argon2id per il PIN), applica le policy locali (SQLite), comanda il LED tramite GPIO (o via Arduino nel cablaggio provvisorio) e firma gli eventi (ECDSA P-256 su JSON canonico RFC 8785).
- Il PC ospita Mosquitto, MongoDB, il backend Node.js/Express (`backend/`) e la dashboard auditor React/Vite (`frontend/`). Il backend verifica e conserva gli eventi, pubblica le conferme `acked_up_to`, rileva gli allarmi `PIN_FAILURE_BURST`, ancora i commitment dei lotti, gestisce la cancellazione a scadenza (`RETENTION_SECONDS`) ed espone le API auditor su `127.0.0.1:3001` (attive con utenti nominativi creati da `npm run api-user` oppure, in loro assenza, con `API_AUDITOR_TOKEN`, senza mai restituire il `nonce` né dati non pseudonimizzati).
- Il contratto Solidity `AuditAnchor` (`blockchain/`), sviluppato con Hardhat su rete Hyperledger Besu permissioned, registra i commitment dei lotti, lo stato di cancellazione GDPR e gli accessi con finalità dichiarata tramite un account autorizzato. La decisione di accesso rimane locale al Pi 1.
- Il LED verde rappresenta una finestra di accesso autorizzata di cinque secondi. Gli eventi devono descrivere la simulazione, senza dichiarare un ingresso fisico osservato.

## Hardware e verifiche aperte

Il lettore acquistato è un RC522 MINI da 13,56 MHz, alimentato a 3,3 V e con interfaccia SPI. Il 18 novembre 2026 sono state verificate lettura e autenticazione di settore Crypto1 sui due supporti disponibili, compatibili con MIFARE Classic 1K. Modelli esatti dei chip e hardware del collega restano da identificare. Evidenze in `tests/rfid/test_rc522_auth/README.md` e stato dei punti aperti in `architecture_guidelines.md`.

La challenge-response Crypto1 è verificata funzionalmente, ma la chiave di fabbrica è pubblica e Crypto1 è compromesso: non dichiarare un fattore di possesso robusto. Il protocollo non diventa moderno cambiando soltanto la challenge nello sketch. La personalizzazione delle chiavi A/B è documentata ma non ancora provata sui supporti; un eventuale cambio richiede una procedura che verifichi permessi, bit di accesso e gestione degli errori, inclusi i possibili blocchi irreversibili. La scelta di usarla nella demo e l'eventuale hardware per autenticazione moderna restano aperti. Distinguere sempre lettura UID, autenticazione completata e garanzie contro clonazione/replay/relay; non dichiarare prove non eseguite.

Verificare il supporto del sensore al confronto biometrico 1:1 e alla memorizzazione interna dei template. Confermare interfacce, livelli elettrici e pinout su documentazione del produttore prima di proporre cablaggi. Misurare memoria e tempi delle librerie crittografiche sull'Uno.

## Requisiti di sicurezza

- Legare badge, PIN ed esito biometrico allo stesso utente e alla stessa sessione breve, utilizzabile una sola volta.
- Applicare l'autorizzazione sul Pi, includendo ruolo, turno e revoca. Un'autenticazione riuscita deve comunque passare questi controlli.
- Documentare il perimetro della seriale Arduino-Pi e validare messaggi, fase e ID sessione. Per la demo con PIN fittizi, il collegamento può essere in chiaro se cavo e connettori sono nel perimetro fisico fidato. Se il bus è esposto, usare cifratura autenticata, protezione dal replay e gestione sicura del riavvio, con nonce univoci per chiave e sessioni del canale autenticate.
- Usare primitive e librerie consolidate. Non progettare algoritmi crittografici propri. Documentare formato dei messaggi, gestione delle chiavi e condizioni di rifiuto.
- Conservare il verificatore del PIN con Argon2id e salt. Applicare rate limiting e ridurre la permanenza del PIN in memoria, documentando i limiti della piattaforma.
- Proteggere MQTT con TLS e autenticazione reciproca, verifica dei certificati e permessi per topic. Firmare gli eventi con ECDSA P-256.
- Firmare una rappresentazione deterministica degli eventi. Il backend deve rifiutare firme invalide e gestire ritrasmissioni senza creare duplicati.
- Tenere PIN, campioni e template biometrici fuori da log, MQTT e blockchain. Usare identità pseudonime e dati fittizi negli esempi.
- Rispettare `.gitignore`. Conservare chiavi private, credenziali e dati di enrollment in percorsi locali esclusi da Git. Fornire configurazioni di esempio prive di segreti.
- Rendere esplicite durata della cache offline, scadenza della policy, gestione del tempo e comportamento dopo riavvii o errori. Sincronizzare la coda degli eventi in modo recuperabile.
- Distinguere l'integrità verificabile dei log dalla veridicità degli input fisici. Documentare il perimetro fidato dei cablaggi e i limiti dell'ancoraggio sulla blockchain scelta.

## Lezioni da applicare durante lo sviluppo

- Usare ID operatore stabili, separati da UID e slot biometrici. Legare ogni risultato alla sessione e alla fase corretta, rifiutando risposte tardive.
- Autorizzare enrollment e operazioni amministrative nel servizio che le esegue. Gestire esplicitamente stati incompleti e pulizia ripetibile; lo slot 0 è valido.
- Limitare accesso alle periferiche a un proprietario per volta. Rendere recuperabili persistenza e ritrasmissioni degli eventi.
- Rifiutare configurazioni prive dei segreti richiesti e verificare le protezioni nella configurazione realmente avviata.
- Non importare automaticamente dal riferimento le sue scelte di JWT, dashboard, Schnorr o database. Applicare le decisioni del gruppo e motivare le dipendenze.

## Metodo di lavoro

Preferire modifiche piccole, leggibili e verificabili. Riutilizzare le convenzioni e la logica presenti. Evitare funzionalità estranee alla richiesta e dipendenze superflue per i dispositivi disponibili. Rimuovere il nome dell'agente IA dalla firma dei commit github. L'autore del commit deve essere solo l'utente.

Scrivere documentazione e spiegazioni in italiano. Usare identificatori di codice coerenti con il componente, preferibilmente in inglese. Aggiornare le linee guida quando una modifica concordata cambia l'architettura o il comportamento osservabile.

Consultare fonti primarie per standard, protocolli e capacità hardware. Citare norma, versione e collegamento quando pertinenti. Separare requisiti normativi, scelte progettuali e ipotesi. Dichiarare una conformità soltanto se verificata.

## Verifica e consegna

Eseguire i controlli disponibili per il componente modificato, ricavando i comandi dalle configurazioni reali. Per modifiche di sicurezza verificare anche rifiuti, timeout, replay, manomissioni, disconnessioni e riavvii pertinenti. Indicare chiaramente quali prove richiedono hardware e quali sono state eseguite in simulazione.

Preservare i tre scenari dimostrativi concordati:

1. Credenziali corrette e operatore in turno, con LED verde per cinque secondi.
2. Stesse credenziali fuori turno, con LED rosso e accesso negato.
3. Accesso consentito offline entro la validità della policy, seguito dalla sincronizzazione e verifica della firma.

Nel resoconto delle modifiche indicare comportamento ottenuto, verifiche eseguite e limiti ancora aperti. Non dichiarare superati controlli non eseguiti.
