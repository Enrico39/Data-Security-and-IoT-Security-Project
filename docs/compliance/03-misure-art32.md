# Misure tecniche e organizzative (art. 32 GDPR)

**Titolare:** Alfa Biotech S.r.l. (scenario fittizio, vedi [README](README.md))
**Versione:** bozza 0.1 — dicembre 2026
**Trattamenti:** T1, T2 e T3 del [registro](01-registro-trattamenti.md)

L'art. 32 GDPR chiede al titolare di mettere in atto misure tecniche e organizzative adeguate al rischio, tenendo conto dello stato dell'arte, dei costi, della natura del trattamento e dei rischi per i diritti degli interessati. Indica in particolare quattro famiglie di misure (par. 1, lett. a–d), che organizzano questo documento.

Per ogni misura si indicano dove è attuata nel repository e il suo stato:

- **Attuata**: implementata nel prototipo e coperta da test o da una verifica documentata;
- **Parziale**: implementata in parte, o con un limite dichiarato;
- **Organizzativa**: misura dello scenario, che nel prototipo non ha codice (per esempio una nomina o una procedura);
- **Da attuare**: prevista ma non realizzata.

L'ultima sezione riassume le misure per dominio di controllo ISO/IEC 27001, usati dall'[analisi del rischio](rischio/README.md) con il metodo classico.

---

## 1. Pseudonimizzazione e cifratura (lett. a)

| Misura | Dove | Stato |
|---|---|---|
| **Pseudonimizzazione del badge.** L'UID del badge non lascia il gateway: diventa `subject = HMAC-SHA256(K_pseud, UID)`. La chiave `K_pseud` (32 byte) sta solo sul gateway, in un file con permessi `0600`. | `gateway/crypto_utils.py` | Attuata |
| **Separazione fra pseudonimo e identità.** La corrispondenza fra identificativo dell'addetto e persona è tenuta dal responsabile della biosicurezza, fuori dal sistema (trattamento T3). | registro, T3 | Organizzativa |
| **Pseudonimi abbreviati nella dashboard.** Gli elenchi mostrano solo i primi 8 e gli ultimi 4 caratteri; lo pseudonimo completo richiede un'indagine motivata. | `backend/src/api.js` | Attuata |
| **PIN mai conservato in chiaro.** Il gateway conserva solo l'hash Argon2id con sale (`t=2`, `m=19 MiB`, `p=1`, parametri minimi raccomandati da OWASP). | `gateway/crypto_utils.py` | Attuata |
| **Cifratura in transito fra gateway e backend.** MQTT su TLS 1.3 con autenticazione reciproca (mTLS): il broker accetta solo client con certificato firmato dalla CA locale, e l'identità MQTT è il CN del certificato. | `backend/docker-compose.mtls.yml`, `backend/scripts/setup-mtls.sh` | Attuata |
| **Nessun dato personale sulla blockchain.** Sulla catena vanno solo commitment `SHA-256(0x02 ‖ nonce ‖ root ‖ count ‖ window)` con nonce segreto, stato dei lotti e finalità/ruolo delle consultazioni. | `blockchain/contracts/AuditAnchor.sol`, `docs/event-schema.md` §8 | Attuata |
| **Cifratura dei dati a riposo** (database MongoDB, coda SQLite del gateway). Oggi i dati sono protetti dai permessi del sistema operativo, non cifrati. | — | Da attuare |

## 2. Riservatezza, integrità, disponibilità e resilienza (lett. b)

### Riservatezza

| Misura | Dove | Stato |
|---|---|---|
| **Minimizzazione imposta dallo schema.** Un evento con campi non previsti, per esempio un UID o un nome, viene rifiutato prima della verifica della firma. | `backend/src/event-schema.js`, `docs/event-schema.md` | Attuata |
| **Servizi esposti solo in locale.** MongoDB, Besu e la porta MQTT senza TLS sono pubblicati solo su `127.0.0.1`; dalla rete è raggiungibile solo la porta MQTT con mTLS (8883). | `backend/docker-compose.yml` | Attuata |
| **Minimo privilegio sul broker.** ACL per topic: ogni gateway pubblica solo i propri eventi e legge solo le proprie conferme e policy; il backend non può pubblicare eventi. | `backend/infra/mosquitto/acl` | Attuata |
| **Minimo privilegio sul database.** Il backend usa un utente con `readWrite` solo sul proprio database; `check-db.sh` verifica che l'accesso al database `admin` sia negato. | `backend/infra/mongo/`, `backend/scripts/check-db.sh` | Attuata |
| **Separazione delle chiavi mTLS.** La chiave privata della CA sta in `infra/pki/` e non viene mai montata in un container; nel broker ci sono solo `ca.crt`, `server.crt`, `server.key` e la lista di revoca pubblica. | `backend/scripts/setup-mtls.sh` | Attuata |
| **Revoca dei certificati.** Il certificato di un gateway sottratto si revoca con una lista di revoca (CRL) firmata dalla CA, che il broker controlla a ogni connessione. | `backend/scripts/pki-mtls.sh`, `infra/mosquitto/mosquitto-mtls.conf` | Attuata |
| **Accesso nominativo alla dashboard.** API solo su `127.0.0.1`; token personale casuale da 256 bit per ogni persona autorizzata, con ruolo (auditor, responsabile della biosicurezza, DPO), di cui il backend conserva solo l'impronta SHA-256; revoca immediata. Permessi per ruolo (minimo privilegio): indagini sugli allarmi solo all'auditor, diritto di accesso solo al DPO, registro delle consultazioni ad auditor e DPO. Ogni consultazione registra chi ha agito; on-chain va solo il ruolo. | `backend/src/api-users.js`, `backend/scripts/api-user.js`, `backend/src/api.js` | Attuata |
| **Segreti fuori da Git.** File `.env`, chiavi, certificati e registri sono esclusi da Git; i file segreti hanno permessi `0600`. | `.gitignore` di ogni componente | Attuata |

### Integrità

| Misura | Dove | Stato |
|---|---|---|
| **Firma degli eventi alla fonte.** Ogni evento è firmato dal gateway con ECDSA P-256 sulla forma canonica RFC 8785, con nonce deterministico RFC 6979; il backend verifica firma e chiave registrata per quel gateway. | `gateway/crypto_utils.py`, `backend/src/signature.js` | Attuata |
| **Controllo di sequenza e replay.** Deduplica su `(gateway_id, seq)`; rifiuto degli eventi già confermati e poi cancellati. | `backend/src/ingest.js` | Attuata |
| **Ancoraggio su blockchain permissioned.** I lotti per finestra temporale sono ancorati su Hyperledger Besu (QBFT, permissioning degli account); ogni evento ha una prova di inclusione Merkle (RFC 6962) verificabile, e la cancellazione di un lotto dal database diventa rilevabile. | `backend/src/anchor/`, `blockchain/` | Attuata |
| **Policy firmate.** Le policy di accesso sono firmate dal backend (ES256) e verificate dal gateway, con protezione dal ritorno a versioni precedenti e scadenza. | `backend/src/policy-signer.js`, `gateway/policy.py` | Attuata |
| **Registro degli accessi degli amministratori con catena di hash.** Modificare, togliere o riordinare una voce spezza la catena, anche all'inizio del registro. Raccolta periodica in un processo separato dal backend (che non ha accesso a Docker); conservazione 12 mesi con cancellazione automatica. Anche creazioni e revoche degli utenti della dashboard finiscono nel registro. La testa del registro è ancorata su Besu (contratto `AdminLogAnchor`), così si rileva anche la cancellazione delle ultime voci. | `backend/src/admin-log.js`, `backend/src/admin-log-anchor.js`, `backend/scripts/admin-access-log.js`, `blockchain/contracts/AdminLogAnchor.sol` | Attuata; restano scoperte solo le voci dell'ultimo intervallo di raccolta |

### Autenticazione degli addetti

| Misura | Dove | Stato |
|---|---|---|
| **Due fattori.** Badge (possesso) e PIN di 6 cifre (conoscenza), generato casualmente; i PIN banali sono rifiutati. | `gateway/provision.py`, `gateway/controller.py` | Attuata |
| **Limitazione dei tentativi.** Blocchi temporanei crescenti dopo 3, 6 e 9 errori; blocco definitivo al 10° errore consecutivo, con sblocco solo amministrativo (FIPS 201-3). | `gateway/db.py` | Attuata |
| **Rilevazione di badge clonati.** Allarme quando lo stesso pseudonimo accumula 3 PIN errati in 10 minuti, anche su porte diverse. | `backend/src/alerts.js` | Attuata |
| **Badge con autenticazione forte.** Il MIFARE Classic del prototipo usa Crypto1, cifrario compromesso: il badge si può clonare e la sicurezza poggia sul PIN. | — | Da attuare: DESFire EV2/EV3 (AES) |

### Disponibilità e resilienza

| Misura | Dove | Stato |
|---|---|---|
| **Funzionamento offline.** Il gateway decide con la policy locale anche senza rete, finché la policy è valida; gli eventi restano in una coda SQLite persistente (WAL). | `gateway/` | Attuata |
| **Consegna affidabile.** MQTT QoS 1 e conferma applicativa `acked_up_to`; il gateway cancella un evento dalla coda solo dopo la conferma del backend. | `gateway/mqtt_client.py`, `backend/src/index.js` | Attuata |
| **Ripresa dopo un arresto.** L'ancoraggio registra il lotto prima di inviarlo alla catena e, al riavvio, completa o riconcilia i lotti in sospeso; in caso di incoerenza si ferma invece di proseguire. | `backend/src/anchor/anchorer.js` | Attuata |
| **Ridondanza.** Un solo nodo Besu, un solo broker, un solo database. | — | Da attuare: più validatori QBFT, replica di MongoDB |

## 3. Ripristino tempestivo (lett. c)

| Misura | Dove | Stato |
|---|---|---|
| **Backup cifrati del backend.** Database e segreti del backend in un file cifrato per una chiave pubblica (ECDH P-256, HKDF-SHA256, AES-256-GCM): il server crea i backup ma non può leggerli; la chiave privata è custodita fuori dal server. I backup si cancellano dopo 30 giorni, così non prolungano la conservazione dei dati oltre i 12 mesi. | `backend/scripts/backup.js`, `backend/src/backup.js` | Attuata |
| **Prova periodica di ripristino.** Il backup si ripristina in un database temporaneo e ogni lotto viene confrontato con il commitment registrato su Besu; il ripristino reale avviene solo in un database vuoto. | `npm run backup -- --test-restore` | Attuata |
| **Chiavi del gateway** (`K_pseud` e chiave di firma, sul Raspberry Pi) senza copie, perché una copia sarebbe un altro punto da cui sottrarle; gli eventi già registrati restano attribuibili grazie agli pseudonimi annotati nell'elenco degli addetti. | [procedura 2.1](07-procedure.md#21-autorizzazione-di-un-nuovo-addetto) | Parziale: limite accettato nella DPIA |
| **Verifica dell'integrità di un singolo evento.** I commitment sulla catena permettono di provare che un evento ripristinato è quello originale (`npm run prove`). | `backend/scripts/prove-event.js` | Attuata |
| **Riproducibilità dell'installazione.** Guide e script ricostruiscono l'intero sistema su una macchina nuova. | `docs/guida-setup-windows.md`, `backend/README.md` | Attuata |

## 4. Test e verifica periodica dell'efficacia (lett. d)

| Misura | Dove | Stato |
|---|---|---|
| **Test automatici** di gateway (`pytest`), backend (`npm test`), backend su MongoDB reale (`npm run test:mongo`) e contratto (`npx hardhat test`). | cartelle `tests/`, `test/`, `test-mongo/` | Attuata |
| **Interoperabilità delle firme** fra gateway (Python) e backend (Node.js), con vettori di prova validi, manomessi e con chiave errata. | `docs/test-vectors/` | Attuata |
| **Collaudo end-to-end sull'hardware reale**, con i tre scenari dimostrativi, l'allarme e le prove di inclusione. | `docs/prove-integrazione-2026-12-09.md` | Attuata |
| **Controllo delle dipendenze.** Versioni bloccate dai file di lock e `npm audit` senza vulnerabilità note; correzione forzata di `ws` per l'avviso GHSA-37g9-w4hg-h9qr. | `package.json`, `package-lock.json` | Attuata |
| **Verifica della catena del registro degli amministratori** (`npm run admin-log -- --verify`). | `backend/scripts/admin-access-log.js` | Attuata |
| **Riesame periodico** delle misure, dei permessi e del registro dei trattamenti. | — | Organizzativa |

## 5. Misure organizzative

| Misura | Stato |
|---|---|
| Nomina del responsabile della biosicurezza, unico autorizzato a rilasciare e revocare badge e PIN. | Organizzativa |
| Designazione individuale degli amministratori di sistema e verifica annuale del loro operato (provv. Garante 27/11/2008). | Organizzativa; il registro tecnico degli accessi è attuato |
| Accesso alla dashboard limitato ad auditor, responsabile della biosicurezza e DPO; il medico competente riceve da chi indaga solo gli eventi utili a ricostruire un'esposizione. Consegna riservata dei token personali e revoca alla cessazione dell'incarico. | Tecnica (utenti nominativi) e organizzativa |
| [Informativa agli addetti](06-informativa.md) prima dell'attivazione del varco (art. 13 GDPR, art. 4 c. 3 Statuto dei lavoratori), integrata nella formazione sul rischio biologico (art. 278 TUSL). | Organizzativa: testo redatto; consegna e formazione sono dello scenario |
| [Procedura di gestione degli incidenti](07-procedure.md#1-gestione-degli-incidenti-e-delle-violazioni-dei-dati): rilevazione, contenimento, indagine motivata, blocchi di conservazione, notifica di violazioni (artt. 33–34 GDPR) e registro delle violazioni. | Attuata: strumenti collaudati e procedura scritta |
| [Procedure di gestione degli addetti, degli utenti della dashboard, degli amministratori e delle copie di sicurezza](07-procedure.md), con riesame trimestrale dell'elenco degli addetti e verifica annuale dell'operato degli amministratori. | Organizzativa: procedure scritte, applicazione dello scenario |
| Distribuzione dei PIN all'addetto in modo riservato (consegna di persona, mai via e-mail). | Organizzativa |

## 6. Riepilogo per dominio ISO/IEC 27001

L'analisi del rischio con il metodo classico valuta l'efficacia dei controlli sui 14 domini dell'Allegato A di ISO/IEC 27001:2013. La tabella collega i domini alle misure di questo documento; i valori numerici da usare nel calcolo del rischio saranno fissati nei file di ingresso degli script di analisi, non qui.

| Dominio | Misure principali | Stato complessivo |
|---|---|---|
| A.5 Politiche per la sicurezza | registro dei trattamenti, questo documento, procedure organizzative | Parziale: manca una politica di sicurezza approvata formalmente |
| A.6 Organizzazione della sicurezza | ruoli nel registro (biosicurezza, DPO, auditor, amministratori) | Organizzativa |
| A.7 Sicurezza delle risorse umane | informativa e formazione | Organizzativa: informativa redatta |
| A.8 Gestione degli asset | registro dei gateway (`gateways.json`), elenco degli addetti | Parziale |
| A.9 Controllo degli accessi | 2FA, blocchi, ACL, minimo privilegio, utenti nominativi della dashboard | Parziale: l'account amministrativo di MongoDB è unico |
| A.10 Crittografia | ECDSA P-256, RFC 6979, Argon2id, HMAC, TLS 1.3, commitment, backup cifrati | Parziale: manca la cifratura a riposo del database |
| A.11 Sicurezza fisica e ambientale | terminale e gateway nel perimetro del laboratorio | Organizzativa |
| A.12 Sicurezza delle attività operative | registro degli amministratori, allarmi, controllo delle dipendenze, backup cifrati del backend | Parziale: le chiavi del gateway non hanno copie (limite accettato nella DPIA) |
| A.13 Sicurezza delle comunicazioni | mTLS, servizi solo in locale, Besu permissioned | Attuata |
| A.14 Acquisizione, sviluppo e manutenzione | test automatici, vettori di interoperabilità, revisione del codice | Attuata |
| A.15 Relazioni con i fornitori | nessun responsabile esterno: tutto gestito dal titolare | Non applicabile |
| A.16 Gestione degli incidenti | allarmi, indagini motivate, blocchi di conservazione, procedura scritta con notifica delle violazioni | Attuata |
| A.17 Continuità operativa | funzionamento offline, coda persistente, ripresa dell'ancoraggio, backup cifrati con prova di ripristino | Parziale: nodo Besu e database unici |
| A.18 Conformità | registro, basi giuridiche, informativa, conservazione 12 mesi, DPIA | Attuata |

---

## Fonti

- Regolamento (UE) 2016/679 (GDPR), artt. 5, 13, 25, 32, 33, 34.
- D.Lgs. 9 aprile 2008, n. 81 (TUSL), artt. 275 e 278.
- Garante per la protezione dei dati personali, provvedimento sugli amministratori di sistema, 27 novembre 2008, doc. web n. 1577499.
- ISO/IEC 27001:2013, Allegato A.
- NIST FIPS 201-3, *Personal Identity Verification (PIV) of Federal Employees and Contractors*, 2022.
- OWASP, *Password Storage Cheat Sheet* (parametri di Argon2id).
- RFC 6962 (Merkle tree), RFC 6979 (ECDSA deterministico), RFC 8446 (TLS 1.3), RFC 8785 (JSON canonico).
