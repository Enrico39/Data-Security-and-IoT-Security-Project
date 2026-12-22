# Backend: ricezione, verifica e archiviazione degli eventi

Il backend Node.js riceve tramite MQTT gli eventi firmati dai gateway, li verifica secondo [`docs/event-schema.md`](../docs/event-schema.md), li archivia in MongoDB e conferma al gateway fino a quale evento non ci sono mancanze. Poi raggruppa gli eventi in lotti per finestre temporali e ne registra i commitment sul contratto `AuditAnchor` della rete Besu. Broker MQTT, database e rete Besu girano in Docker.

## Struttura

```
backend/
├── package.json              dipendenze a versione esatta e comandi npm
├── config/gateways.json      registro delle chiavi pubbliche dei gateway autorizzati
├── src/
│   ├── config.js             lettura del .env; avvio rifiutato se manca un valore
│   ├── event-schema.js       validazione rigida della struttura degli eventi (§2)
│   ├── signature.js          forma canonica RFC 8785 e verifica ECDSA P-256 (§4)
│   ├── ingest.js             controlli di ricezione e archiviazione idempotente (§7)
│   ├── index.js              collegamento a MQTT, MongoDB e Besu, conferme (§5.1), ancoraggio periodico
│   ├── alerts.js             allarme per PIN errati ripetuti sullo stesso badge
│   ├── api.js                API HTTP della dashboard dell'auditor (solo 127.0.0.1)
│   ├── backup.js             cifratura dei backup e verifica dei lotti ripristinati contro Besu
│   ├── preflight.js          regole del controllo prima della demo (scadenze, CRL, confronto con il Pi)
│   ├── anchor/
│   │   ├── merkle.js         albero di Merkle RFC 6962, prove di inclusione e commitment (§8.2)
│   │   ├── anchorer.js       lotti per finestre temporali e ancoraggio con ripresa dopo interruzioni (§8.1)
│   │   ├── retention.js      cancellazione dei lotti scaduti: prima i dati, poi eraseBatch (§8.4)
│   │   ├── registry.js       collegamento al contratto AuditAnchor con l'account publisher (ethers.js)
│   │   └── proof.js          prova di inclusione di un singolo evento e sua verifica (§8.3)
│   └── store/
│       ├── mongo-store.js    archivio MongoDB: eventi, conferme, lotti, allarmi e consultazioni
│       └── memory-store.js   archivio in memoria per i test
├── test/                     test automatici (node:test), senza servizi esterni
├── bench/                    misure e campagne d'attacco per la relazione (prove di inclusione,
│                             copie cifrate, consegna degli eventi, broker mTLS in Docker);
│                             vedi docs/relazione/analisi/misura.sh
├── test-mongo/               test d'integrazione su MongoDB, in un database temporaneo
├── scripts/
│   ├── replay-vectors.js     gateway simulato: pubblica docs/test-vectors sul broker
│   ├── check-db.sh           controllo del database con l'utente applicativo
│   ├── admin-access-log.js   registro degli accessi degli amministratori di sistema
│   ├── backup.js             backup cifrati, prova di ripristino e ripristino
│   ├── prove-event.js        prova di inclusione di un evento, verificata contro Besu
│   ├── preflight.js          controllo prima della demo (npm run preflight), in sola lettura
│   └── setup-besu.sh         generazione di chiavi, genesis e permessi della rete Besu
├── docker-compose.yml        Mosquitto, MongoDB e Besu
└── infra/                    configurazione di Mosquitto, MongoDB e Besu
```

## Elaborazione di un evento

`ingest.js` applica a ogni messaggio, nell'ordine:

1. topic `ac/v1/<gateway_id>/events` e dimensione massima di 8 KB;
2. JSON valido e struttura della busta e dell'evento: campi non previsti, come un UID del badge, fanno rifiutare il messaggio (minimizzazione dei dati);
3. `gateway_id` dell'evento uguale a quello del topic, indipendentemente dall'ACL del broker;
4. firma: algoritmo `ES256`, chiave nota e appartenente al gateway dichiarato, firma valida sulla forma canonica;
5. istante non successivo all'orologio del backend di oltre 2 minuti; gli eventi passati sono ammessi perché possono provenire dalla coda offline;
6. archiviazione: un evento già presente con lo stesso contenuto è un duplicato e viene riconfermato; lo stesso `(gateway_id, seq)` con contenuto diverso è un conflitto, registrato come errore. Un evento con `seq` già confermato che non è più nel database è stato cancellato alla scadenza della conservazione: una nuova copia è un **replay** e viene rifiutata, ripetendo la conferma al gateway;
7. calcolo di `acked_up_to`, il numero progressivo fino al quale non mancano eventi, pubblicato come messaggio retained su `ac/v1/<gateway_id>/ack`, e segnalazione dei buchi nella sequenza.

I messaggi sono elaborati uno alla volta nell'ordine di arrivo. La sessione MQTT del backend è persistente: con il backend spento il broker conserva i messaggi QoS 1 e li consegna alla riconnessione. I log sono righe JSON con identificativi tecnici ed esiti, senza lo pseudonimo dell'operatore.

I numeri progressivi di ogni gateway partono da 1.

## Allarme per PIN errati ripetuti

Il gateway blocca un badge dopo 3 PIN errati consecutivi, ma il blocco è locale e silenzioso: nessuno ne viene avvisato, il contatore si azzera con un PIN corretto e ogni gateway ha il proprio. Il backend riceve gli eventi di tutti i gateway e può riconoscere uno schema che il singolo gateway non vede. È il caso tipico di un badge clonato o sottratto, usato da chi non conosce il PIN.

**Regola.** `alerts.js` genera un allarme `PIN_FAILURE_BURST` quando lo stesso pseudonimo (`subject`) accumula almeno 3 dinieghi `PIN_WRONG` o `PIN_LOCKED` entro 10 minuti:

- **Su qualsiasi gateway:** i tentativi su porte diverse si sommano.
- **Anche con un PIN corretto in mezzo:** il conteggio non si azzera.
- **In base all'istante dell'evento (`ts`)**, non a quello di ricezione: la regola vale anche per gli eventi che arrivano in ritardo dalla coda offline.
- **Un allarme per raffica:** i tentativi successivi estendono l'allarme aperto invece di crearne di nuovi.
- **Solo eventi nuovi:** le ritrasmissioni (duplicati) non vengono contate.

Soglia e intervallo si possono cambiare in `.env` con `ALERT_PIN_FAILURES` e `ALERT_PIN_WINDOW_SECONDS`.

**Dove finisce.** L'allarme viene salvato nella collezione `alerts` con lo pseudonimo e i riferimenti `(gateway_id, seq)` degli eventi coinvolti, perché l'auditor possa indagare. Il log del backend riporta solo identificativo dell'allarme, numero di tentativi, gateway coinvolti e intervallo, senza lo pseudonimo:

```json
{"level":"warn","msg":"ALLARME: PIN errati ripetuti sullo stesso badge","alert_id":"…","attempts":3,"gateways":["gw-01"],"first_ts":"…","last_ts":"…"}
```

**Conservazione.** Un allarme deriva dagli eventi e non deve sopravvivere loro. Quando la cancellazione a scadenza è attiva, gli allarmi i cui eventi sono tutti scaduti vengono cancellati nello stesso giro.

Gli allarmi si consultano e si chiudono dalla dashboard dell'auditor (vedi sotto), oppure si vedono con `bash scripts/check-db.sh`.

## Registro degli accessi degli amministratori di sistema

Il provvedimento del Garante del 27 novembre 2008 chiede di registrare gli accessi degli amministratori di sistema, con registrazioni complete, inalterabili, con integrità verificabile e conservate almeno sei mesi. MongoDB Community non ha il registro di audit della versione Enterprise, quindi `scripts/admin-access-log.js` ricava gli accessi da due fonti:

- **log di MongoDB:** accessi riusciti degli utenti diversi da quello applicativo (cioè degli amministratori) e accessi falliti di qualunque utente, con utente, database e indirizzo;
- **eventi Docker:** i comandi avviati con `docker exec` nei container del progetto. Si registra solo il nome del programma, mai gli argomenti, che potrebbero contenere una password.

Ogni voce contiene l'hash della precedente (catena di hash, calcolata sulla forma canonica RFC 8785): modificare, togliere o riordinare una voce spezza la catena.

```bash
npm run admin-log                 # raccoglie i nuovi accessi e cancella quelli scaduti
npm run admin-log -- --watch      # ripete la raccolta ogni 15 minuti (--watch 5: ogni 5)
npm run admin-log -- --verify     # verifica la catena (e, se configurato, il confronto con Besu)
npm run admin-log -- --show 20    # mostra le ultime 20 voci
```

Il registro sta in `infra/admin-log/access.jsonl`, escluso da Git e con permessi `0600`.

- **Raccolta automatica.** Docker conserva i log di un container finché il container esiste e solo gli eventi recenti, quindi la raccolta va ripetuta spesso. Durante una sessione di lavoro basta lasciare `npm run admin-log -- --watch` aperto in un terminale, oppure usare `./start-backend.sh` (`start-backend.bat` su Windows) dalla radice del repository, che la avvia in background insieme al backend; su un server si usa cron (`*/15 * * * * cd <percorso>/backend && npm run admin-log`). Due raccolte contemporanee non sono possibili: la seconda salta il giro.
- **Processo separato dal backend.** Leggere log ed eventi di Docker richiede l'accesso a Docker, che equivale a pieni poteri sulla macchina. Il backend, che riceve dati dalla rete, non lo ha: la raccolta è un processo a parte, avviato dall'amministratore.
- **Conservazione.** Ogni raccolta cancella le voci più vecchie di `ADMIN_LOG_RETENTION_DAYS` giorni (predefinito 365, come il resto dei dati; lo script rifiuta valori sotto i 183 giorni, i sei mesi minimi del provvedimento). Del tratto cancellato si conservano numero e hash dell'ultima voce (`state.json`): la verifica controlla che il registro riparta esattamente da lì, quindi anche la cancellazione indebita delle prime voci viene rilevata.
- **Raccolta solo su catena integra.** Prima di aggiungere voci la raccolta verifica la catena; se è alterata si ferma, invece di allungare un registro manomesso.
- **Modifiche agli utenti della dashboard.** Ogni creazione o revoca con `npm run api-user` è un atto dell'amministratore e finisce nel registro, con l'account di sistema che l'ha eseguita (fonte `api-user`). Così un amministratore non può crearsi in silenzio un utente con un nome inventato per consultare i dati.
- **Ancoraggio su Besu (facoltativo).** La catena da sola rileva modifiche all'interno e all'inizio, ma non la cancellazione delle ultime voci. Con `ADMIN_LOG_ANCHOR_ADDRESS` in `.env` (contratto `AdminLogAnchor`, installazione nel README di `blockchain/`), dopo ogni raccolta con voci nuove la testa del registro viene registrata su Besu come commitment `SHA-256(0x03 ‖ nonce ‖ numero ‖ hash)`. Il nonce resta in `state.json`: on-chain non va nulla di ricollegabile agli accessi, e alla cancellazione a scadenza delle voci si cancellano anche i nonce delle loro teste. `--verify` controlla che le teste su Besu e quelle annotate coincidano e che ogni testa si ricalcoli dal registro: segnala voci ancorate cancellate, uno stato della raccolta perso o sostituito e voci recenti spacciate per scadute. Se Besu non risponde, la raccolta salva comunque le voci e ancora la testa al giro successivo.

Limiti, da tenere presenti:

- **Ultime voci non ancora ancorate.** Le voci aggiunte dopo l'ultima testa, al massimo quelle di un intervallo di raccolta, restano protette solo dalla catena. Senza ancoraggio, l'ultimo hash stampato va annotato periodicamente fuori dal PC, per esempio dal DPO.
- **Chiave del publisher.** La raccolta usa la stessa chiave del backend (`BESU_PUBLISHER_PRIVATE_KEY`), che nel prototipo sta in `.env` sul PC: un amministratore con quella chiave può aggiungere teste, ma non modificare né togliere quelle registrate. In produzione la chiave starebbe in un modulo hardware (HSM).
- **Account, non persona.** Il registro riporta l'account usato (`root`), non chi lo ha usato. Nello scenario l'amministratore è designato individualmente e custodisce la password di `root`: l'attribuzione alla persona è una misura organizzativa.

## Backup cifrati e ripristino

L'art. 32, lett. c, del GDPR chiede di poter ripristinare tempestivamente i dati dopo un incidente. `scripts/backup.js` salva in un unico file cifrato tutte le collezioni del database dell'applicazione e i segreti del backend (`.env`, chiave della CA, policy, utenti della dashboard, registro degli accessi degli amministratori, chiave e configurazione del nodo Besu). Gli hash delle password del broker (`infra/mosquitto/passwd`) non sono inclusi: appartengono all'utente del container e si rigenerano dalle password del `.env` con il comando di [Prima configurazione](#prima-configurazione). Un file segreto non leggibile viene escluso con un avviso, senza bloccare il backup.

**Cifratura.** Ogni backup è cifrato per una chiave pubblica di backup, con soli algoritmi approvati dal NIST: ECDH su P-256 con una chiave effimera nuova per ogni backup (SP 800-56A), derivazione con HKDF-SHA256 (SP 800-56C) e AES-256-GCM (SP 800-38D), che cifra e autentica. Il server conserva solo la chiave pubblica: può creare backup ma non leggerli. La chiave privata serve solo per ripristinare e va custodita fuori dal server, per esempio dal DPO su un supporto rimovibile. Chi ruba un backup, o il server, non ottiene né i dati né i segreti.

```bash
mkdir -p ~/chiavi-backup
npm run backup -- --keygen --private-out ~/chiavi-backup/backup-private.pem   # una volta sola
npm run backup                                                                # crea un backup in backups/
npm run backup -- --test-restore backups/<file>.acbk --key ~/chiavi-backup/backup-private.pem
```

- **Backup.** Il database si legge con l'utente applicativo (minimo privilegio). Il file va in `backups/` con permessi `0600`; `backups/` e `infra/backup/` sono esclusi da Git.
- **Conservazione dei backup.** Ogni esecuzione cancella i backup più vecchi di `BACKUP_RETENTION_DAYS` giorni (predefinito 30). Un backup contiene eventi e nonce che nel database vengono cancellati alla scadenza dei 12 mesi: conservarlo a lungo renderebbe inutile la cancellazione.
- **Prova di ripristino.** `--test-restore` decifra il backup (un file alterato o una chiave sbagliata vengono rifiutati), lo ripristina in un database temporaneo, ricalcola radice di Merkle e commitment di ogni lotto ancorato e li confronta con quelli registrati su Besu; poi elimina il database temporaneo. I dati veri non vengono toccati. Va lanciata periodicamente, per esempio una volta al mese.
- **Ripristino reale.** `--restore` fa lo stesso nel database dell'applicazione, ma solo se è vuoto, per esempio dopo aver ricreato il volume di MongoDB: non sovrascrive mai dati esistenti. Con `--secrets-out <cartella nuova>` estrae anche i segreti, fuori dal repository, da ricopiare a mano dove servono.
- **Lotti scaduti dopo il backup.** Se un lotto contenuto nel backup è stato poi cancellato su Besu, il ripristino lo segnala e il backend ne ricancella i dati al primo giro della conservazione.

Limiti: i dati della catena Besu (`infra/besu/work/`) non sono nel backup, perché con un solo nodo vanno copiati a nodo fermo; con più validatori la catena si recupera dagli altri nodi. Le chiavi del gateway (`K_pseud` e chiave di firma) stanno sul Raspberry Pi e non sono coperte da questo script. Su un server il backup andrebbe pianificato con cron e copiato anche su un supporto separato.

## API della dashboard dell'auditor

L'API ascolta solo su `127.0.0.1` (porta `API_PORT`, predefinita 3001) e ogni richiesta, tranne `/api/health`, deve presentare un token.

**Utenti nominativi.** Ogni persona autorizzata ha un token personale e un ruolo: `AUDITOR`, `BIOSICUREZZA` (responsabile della biosicurezza) o `DPO`. Il medico competente non accede alla dashboard: riceve da chi indaga solo gli eventi utili a ricostruire un'esposizione.

```bash
npm run api-user -- --add m.rossi --name "Mario Rossi" --role AUDITOR   # stampa il token una sola volta
npm run api-user -- --list                                               # elenco, senza token
npm run api-user -- --revoke m.rossi                                     # revoca immediata
```

- Il token è casuale a 256 bit. Il backend conserva solo la sua impronta SHA-256, in `infra/api-users.json` (escluso da Git, permessi `0600`): chi legge il file non ottiene token utilizzabili. Il token va consegnato alla persona in modo riservato, mai via e-mail.
- Aggiunte e revoche valgono subito, senza riavviare il backend. Un utente revocato resta nell'elenco, così le sue consultazioni passate restano attribuibili. Per cambiare token a una persona si revoca l'utente e se ne crea uno nuovo con un altro identificativo.
- Se il file degli utenti non è valido, l'API rifiuta tutti invece di accettare un elenco sbagliato.
- La dashboard mostra in alto nome e ruolo di chi è collegato.

**Permessi per ruolo (minimo privilegio).** Ogni ruolo può fare solo ciò che gli serve (`PERMISSIONS` in `src/api.js`). Una richiesta non ammessa riceve `403` prima di leggere qualunque dato, e il rifiuto finisce nel log del backend; la dashboard nasconde i comandi non ammessi leggendo i permessi da `GET /api/me`.

| Operazione | AUDITOR | BIOSICUREZZA | DPO |
| --- | --- | --- | --- |
| Elenchi pseudonimizzati (riepilogo, eventi, lotti, allarmi, blocchi) | sì | sì | sì |
| Indagine e chiusura degli allarmi | sì | no | no |
| Verifica della prova di un evento | sì | sì | no |
| Creazione di un blocco di conservazione | sì | sì | no |
| Revoca di un blocco di conservazione | sì | sì | sì |
| Registro delle consultazioni | sì | no | sì |
| Diritto di accesso (art. 15) | no | no | sì |

Gli allarmi sono dell'auditor della sicurezza, come dice l'informativa. Il responsabile della biosicurezza ricostruisce le esposizioni dopo un incidente (verifica delle prove e blocchi), ma non indaga sugli allarmi. Il DPO non indaga e non verifica prove, per non decidere sui trattamenti che sorveglia (art. 38, par. 6, GDPR); risponde al diritto di accesso, vede il registro delle consultazioni e può revocare un blocco, perché vigila sulla cancellazione a scadenza. Addetti, turni e revoche dei badge non si gestiscono dalla dashboard: li decide il responsabile della biosicurezza e li applica l'amministratore con `npm run policy`, e ogni modifica entra nel registro degli amministratori.

**Token unico (compatibilità).** Finché non si crea il primo utente, vale il token unico `API_AUDITOR_TOKEN` del `.env` (almeno 32 caratteri casuali, `openssl rand -hex 32`), con ruolo `AUDITOR`. Dal primo utente in poi il token unico non è più accettato.

Le regole seguono il registro dei trattamenti (`docs/compliance/`):

- **Minimizzazione.** Elenchi di eventi e allarmi mostrano solo uno pseudonimo abbreviato (primi 8 e ultimi 4 caratteri): basta per vedere che più eventi riguardano lo stesso badge, non per ricondurli a una persona. Il nonce dei lotti non esce mai dal database.
- **Indagine motivata.** Lo pseudonimo completo e il dettaglio degli eventi di un allarme si ottengono solo con `POST /api/alerts/:id/investigate`, indicando una motivazione (da 10 a 500 caratteri). Prima di rispondere, il backend notifica la consultazione sul contratto (`notifyAccess`) per ogni lotto coinvolto: se la notifica fallisce, i dati non vengono restituiti.
- **Chiusura motivata.** Un allarme si chiude una sola volta, con una motivazione che resta salvata nell'allarme.
- **Registro delle consultazioni.** Indagini, verifiche di prova, chiusure e blocchi di conservazione vengono annotati nella collezione `consultations` con istante, chi ha agito, finalità, ruolo, motivazione, lotti e blocchi della notifica. Sulla catena va solo il ruolo, mai l'identità della persona. Si consulta con `GET /api/consultations` e nella scheda "Consultazioni" della dashboard, e si cancella con lo stesso periodo di conservazione degli eventi. La motivazione resta fuori dalla catena, perché è testo libero.

- **Diritto di accesso dell'interessato (art. 15 GDPR).** Quando un addetto chiede i propri dati, il DPO, e solo lui, estrae dalla scheda "Consultazioni" tutti gli eventi conservati con il suo pseudonimo (`POST /api/subject-access`, con `subject` e `motivazione`), e li consegna all'interessato come file JSON. Lo pseudonimo si ricava dall'elenco del responsabile della biosicurezza (vedi `docs/compliance/07-procedure.md`, procedura 2.6). Come per le indagini, l'estrazione è notificata sulla catena prima di restituire i dati, ma con una finalità propria, `DIRITTO_ACCESSO`, ed è annotata nel registro delle consultazioni con lo pseudonimo abbreviato.

La finalità `DIRITTO_ACCESSO` è ammessa dai contratti installati con lo script attuale. Su un contratto `AuditAnchor` installato prima va ammessa una volta, dall'amministratore:

```bash
cd ../blockchain
(set -a; . ../backend/.env; set +a; PURPOSE=DIRITTO_ACCESSO npx hardhat run scripts/allow-purpose.ts --network besu)
```

Senza, l'estrazione viene rifiutata con un messaggio che indica questo comando, e nessun dato viene restituito.

## Ancoraggio dei lotti

Si attiva quando in `.env` è presente `ANCHOR_ADDRESS`. Ogni 15 secondi `anchorer.js` controlla se ci sono finestre chiuse da ancorare. La durata delle finestre è letta dal contratto, che la fissa all'installazione.

1. **Composizione del lotto.** Un lotto contiene gli eventi **ricevuti** dal backend nella finestra, ordinati per `(gateway_id, seq)`. Conta l'istante di ricezione, non quello dell'evento, quindi un evento della coda offline entra nella finestra in cui arriva.
2. **Commitment.** Il backend calcola la radice di Merkle (RFC 6962), genera un nonce casuale da 32 byte e calcola il commitment.
3. **Salvataggio prima dell'invio.** Il lotto viene salvato nella collezione `batches` con stato `pending` **prima** di inviare la transazione `anchorBatch` con l'account publisher.
4. **Conferma.** A transazione confermata, lotto ed eventi vengono segnati come ancorati (`batch_id`, `anchored_at`).

Comportamenti previsti:

- **Finestre vuote.** Mentre il backend è in funzione si registra un lotto per ogni finestra, anche vuota: sulla catena non risulta nemmeno se in un certo intervallo qualcuno è passato. Le finestre vuote di quando il backend era spento si saltano.
- **Ripresa dopo un'interruzione.** Se il backend si ferma fra il salvataggio e la conferma, al riavvio confronta il lotto `pending` con il registro: se la transazione era già andata a buon fine lo completa, altrimenti la invia di nuovo con lo **stesso** commitment. Non si creano mai doppioni.
- **Errori di rete.** Se Besu non risponde, il lotto resta `pending` e si riprova al giro successivo.
- **Incoerenze.** Se il registro contiene per lo stesso lotto un commitment diverso, o si aspetta un altro identificativo, l'ancoraggio si **ferma** con un errore nel log. Succede per esempio se qualcuno scrive nel registro con lo stesso account o se il database è stato azzerato. Il backend non prova a correggere da solo: serve un intervento.
- **Privilegio minimo.** Il backend usa solo la chiave del publisher (`BESU_PUBLISHER_PRIVATE_KEY`) e all'avvio controlla che abbia `PUBLISHER_ROLE`. Non legge la chiave dell'amministratore, quindi non può cambiare ruoli né finalità del registro.
- **Riservatezza del nonce.** Il nonce resta solo in MongoDB e non compare nei log né nell'output degli script.

## Cancellazione a scadenza

Si attiva quando in `.env` è presente `RETENTION_SECONDS`, il periodo di conservazione in secondi. Richiede l'ancoraggio attivo. Un lotto scade quando la sua finestra si è chiusa da più di quel periodo. Nello stesso giro dell'ancoraggio, `retention.js` tratta ogni lotto scaduto in due passi, sempre in questo ordine:

1. **Cancellazione off-chain:** dal database si eliminano gli eventi del lotto e, dal documento del lotto, nonce, radice e numero di eventi. Il lotto passa a `erasing`.
2. **Dichiarazione on-chain:** il backend chiama `eraseBatch` e il lotto passa a `erased`.

Il registro quindi non dichiara mai cancellato un lotto i cui dati esistono ancora. Se il backend si ferma fra i due passi, al riavvio completa il lotto `erasing`; se il contratto lo risulta già cancellato, non invia una seconda transazione.

Nello stesso giro si cancellano anche gli allarmi i cui eventi sono tutti scaduti.

**Blocchi di conservazione per indagini.** Se un incidente è in corso di indagine, i dati che lo riguardano possono essere conservati oltre la scadenza (art. 17, par. 3, lett. e, GDPR). L'auditor crea dalla dashboard un blocco per un allarme o per un periodo, con una motivazione; il blocco copre un intervallo di finestre (collezione `holds`). Finché è attivo, la cancellazione salta i lotti e gli allarmi di quell'intervallo e continua normalmente con tutti gli altri. Dopo la revoca, anch'essa motivata, i dati scaduti vengono cancellati al giro successivo. API: `GET /api/holds`, `POST /api/holds` (con `alert_id` oppure `from` e `to`, più la `motivazione`), `POST /api/holds/:id/release`.

Dopo la cancellazione restano solo identificativo, finestra, commitment e gli estremi delle transazioni. Senza il nonce il commitment non è più ricollegabile ad alcun dato (linee guida EDPB 02/2025 su blockchain e GDPR). Si cancellano anche i lotti vuoti, così lo stato nel registro è uniforme. I lotti non ancorati non vengono toccati e gli eventi scaduti che contengono sono segnalati nel log (vedi "Limiti noti").

In sviluppo e demo si usa `RETENTION_SECONDS=300` (5 minuti). Il valore per l'esercizio va motivato nel registro dei trattamenti.

**Prova di inclusione di un evento** (con backend, MongoDB e Besu attivi):

```bash
npm run prove -- gw-test-01 2 --tamper
```

Lo script:
1. costruisce la prova dell'evento;
2. la verifica in modo indipendente (foglia → radice → commitment);
3. confronta il commitment con quello registrato su Besu;
4. con `--tamper`, controlla che un evento alterato venga respinto;
5. notifica al registro l'accesso, con finalità `AUDIT_SICUREZZA` e ruolo `AUDITOR`.

## Servizi

| Servizio | Immagine | Indirizzo sul PC | Ruolo |
|---|---|---|---|
| Mosquitto | `eclipse-mosquitto:2.1.2-alpine` | `127.0.0.1:1884` | Broker MQTT fra gateway e backend |
| MongoDB | `mongo:8.0.38` | `127.0.0.1:27018` | Archivio degli eventi verificati |
| Besu | `hyperledger/besu:26.11.3` | `127.0.0.1:8545` (JSON-RPC) | Rete blockchain permissioned su cui il contratto `AuditAnchor` registra i lotti |

Le versioni delle immagini sono fissate: non si usa `latest`.

## Scelte di sicurezza

- **Solo localhost.** Le porte sono pubblicate su `127.0.0.1`: i servizi non sono raggiungibili da altri computer della rete. Le porte 1884 e 27018 evitano conflitti con altre istanze locali di Mosquitto o MongoDB.
- **Nessun accesso anonimo a MQTT.** Ogni client ha utente e password.
- **Permessi per topic (ACL).** Il backend legge gli eventi di tutti i gateway e scrive conferme e policy. Ogni gateway usa il proprio `gateway_id` come nome utente e può pubblicare solo su `ac/v1/<gateway_id>/events` e leggere solo le proprie conferme e la propria policy.
- **Minimo privilegio su MongoDB.** L'utente amministratore serve solo all'inizializzazione; il backend usa un utente con ruolo `readWrite` limitato al database `access_audit`, autenticato con SCRAM-SHA-256.
- **Segreti fuori dal repository.** Le password stanno in `.env` (permessi `0600`) e gli hash MQTT in `infra/mosquitto/passwd` (proprietario: utente del broker, permessi `0600`). Entrambi sono esclusi da Git. Se una variabile manca, Docker Compose rifiuta di avviare i servizi.
- **Blockchain permissioned.** Besu forma una rete privata con consenso QBFT. Solo gli account elencati in `infra/besu/permissions_config.toml` (amministratore del contratto e publisher del backend) possono inviare transazioni: il nodo rifiuta tutte le altre con `Sender account not authorized to send transactions`. La scoperta di altri nodi è disattivata, la porta P2P non è pubblicata e il JSON-RPC espone solo le API `ETH`, `NET`, `WEB3` e `QBFT`, senza quelle di amministrazione. Sulla catena vanno solo i commitment dei lotti (vedi `docs/event-schema.md` §8).
- **Chiavi della rete fuori dal repository.** Le chiavi private di amministratore e publisher stanno in `.env`; genesis, chiave del nodo validatore e permessi in `infra/besu/`, con permessi `0600` ed esclusi da Git.
- **Dati nei volumi Docker**, non nella cartella del progetto.
- **Nessun avvio automatico** (`restart: "no"`).

**MQTT con TLS 1.3 e autenticazione reciproca (mTLS).** Con `docker-compose.mtls.yml` il broker accetta i gateway solo sulla porta 8883, con un certificato firmato dalla CA locale; l'identità MQTT è il CN del certificato (`gw-01`, `gw-02`, `backend`). La PKI si genera con `bash scripts/setup-mtls.sh <IP_LAN_DEL_PC>`:

- la **chiave privata della CA** sta in `infra/pki/ca.key`, serve solo a firmare i certificati e non viene mai montata in un container né copiata sul Pi;
- nel container del broker vengono montati **solo** `ca.crt`, `server.crt`, `server.key` e la lista di revoca `crl.pem`, che è pubblica: una compromissione del broker non espone la chiave della CA né le chiavi private di backend e gateway (separazione delle chiavi, NIST SP 800-57 parte 1);
- un certificato client si **revoca** con `bash scripts/pki-mtls.sh revoke <nome>` (per esempio dopo il furto di un gateway): lo script lo aggiunge alla lista di revoca (CRL, RFC 5280) firmata dalla CA e riavvia il broker, che da quel momento lo rifiuta durante la negoziazione TLS. `bash scripts/pki-mtls.sh issue <nome>` emette un nuovo certificato con la CA esistente, `list` elenca le revoche e `crl` rigenera la CRL mantenendole. Sulle installazioni create prima della CRL, `start-backend.sh` la genera da solo al primo avvio; con `start-backend.ps1` va generata una volta da WSL con `bash scripts/pki-mtls.sh crl`;
- `infra/pki/` e `infra/mosquitto/certs/` sono escluse da Git.

Senza l'override mTLS, il canale MQTT resta in chiaro e limitato a localhost, come nella configurazione di sviluppo.

## Prima configurazione

Requisiti: Docker con Docker Compose e Node.js 22 o successivo. Tutti i comandi si eseguono dalla cartella `backend/`.

**1. Creare `.env` con password casuali** a partire da `.env.example`:

```bash
gen() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32; }
umask 077
sed -e "s/^MONGO_ROOT_PASSWORD=.*/MONGO_ROOT_PASSWORD=$(gen)/" \
    -e "s/^MONGO_APP_PASSWORD=.*/MONGO_APP_PASSWORD=$(gen)/" \
    -e "s/^MQTT_BACKEND_PASSWORD=.*/MQTT_BACKEND_PASSWORD=$(gen)/" \
    -e "s/^MQTT_GATEWAY_PASSWORD=.*/MQTT_GATEWAY_PASSWORD=$(gen)/" \
    .env.example > .env
umask 022
```

**2. Generare il file delle password del broker** dagli stessi valori:

```bash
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
```

Le password sono lette in una sotto-shell e passate al container come variabili d'ambiente, senza comparire nella cronologia dei comandi.

**3. Generare la rete Besu** (chiavi, genesis e account ammessi):

```bash
bash scripts/setup-besu.sh
```

Lo script aggiunge a `.env` l'URL della rete e le chiavi private dei due account, e stampa solo gli indirizzi pubblici. Va eseguito prima del primo avvio: senza i file di `infra/besu/`, Docker creerebbe al loro posto cartelle vuote.

**4. Avviare e controllare:**

```bash
docker compose config --quiet && echo "configurazione valida"
docker compose up -d
docker compose ps
```

`docker compose config` va usato con `--quiet`: senza, stampa la configurazione completa con le password.

**5. Installare le dipendenze e lanciare i test:**

```bash
npm ci --ignore-scripts
npm audit
npm test
```

Risultato atteso: `found 0 vulnerabilities` e tutti i test superati.

Con i servizi Docker avviati si può lanciare anche il test d'integrazione su MongoDB:

```bash
npm run test:mongo
```

Il test crea un database temporaneo con nome casuale, vi prova gli allarmi e lo elimina alla fine, senza toccare i dati del backend. Usa l'utente amministratore di MongoDB letto da `.env`, perché l'utente applicativo può lavorare solo sul proprio database.

`package.json` contiene un `override`: `ethers` 6.17.0 richiede `ws` 8.21.0, che ha una vulnerabilità nota di gravità alta (GHSA-37g9-w4hg-h9qr, esaurimento della memoria). L'override impone `ws` 8.23.1, che la corregge. Il backend comunque non usa WebSocket verso Besu, solo HTTP.

**6. Avviare il backend** (il terminale resta occupato; si ferma con Ctrl+C):

```bash
npm start
```

**7. Prova completa**, in un secondo terminale:

```bash
npm run replay
bash scripts/check-db.sh
```

Con l'ancoraggio attivo, dopo la chiusura della finestra `check-db.sh` mostra gli eventi collegati a un lotto. A quel punto si può eseguire `npm run prove`.

**Spegnimento** a fine sessione: Ctrl+C sul backend, poi `docker compose stop`. I dati restano nei volumi; `docker compose down -v` li cancella.

## Rete Besu

Dopo il primo avvio, il contratto `AuditAnchor` si installa e si collauda dalla cartella `blockchain/` come descritto nel suo README. L'indirizzo del contratto va aggiunto a `.env` come `ANCHOR_ADDRESS`: da quel momento il backend ancora i lotti.

La durata delle finestre si sceglie all'installazione (`ANCHOR_WINDOW_SECONDS`) e non si può cambiare. Per sviluppo e demo si usano **60 secondi**, così un lotto compare dopo circa un minuto. In esercizio il valore previsto è un'ora. Cambiarla significa installare un nuovo contratto e azzerare la collezione `batches`.

Lo script `check-besu.ts` aggiunge un lotto di prova al registro. Va usato solo su un contratto appena installato, **prima** di avviare il backend con l'ancoraggio: dopo, il backend troverebbe nel registro un lotto che non conosce e si fermerebbe.

Per ricreare la rete da zero (si perdono catena e contratto installato):

```bash
docker compose rm -sf besu
docker volume rm ac-backend_besu-data
rm -f infra/besu/genesis.json infra/besu/node.key infra/besu/permissions_config.toml
sed -i '/^# Rete Besu locale/d; /^BESU_/d; /^ANCHOR_ADDRESS=/d' .env
bash scripts/setup-besu.sh
```

## Policy dei gateway gestite dal backend

La policy dice chi può entrare da un gateway: pseudonimi con ruolo e stato (attivo o revocato) e turni per ruolo (`docs/event-schema.md` §6). Per ogni gateway con un file `infra/policy/gateways/<gateway_id>.json` (escluso da Git, permessi `0600`, perché contiene pseudonimi) il backend:

- la **firma** con la chiave delle policy (`infra/policy/policy.key`, creata da `scripts/setup-policy-key.sh`) e la **pubblica** come messaggio conservato dal broker su `ac/v1/<gateway_id>/policy`, appena si avvia;
- la **rinnova** ogni 6 ore con validità 72 ore (`POLICY_RENEW_HOURS` e `POLICY_VALID_HOURS` in `.env`): finché il gateway è collegato la policy non scade mai; se resta isolato, il varco si chiude al più tardi dopo 72 ore, così non applica all'infinito una policy che ignora le revoche;
- la **ripubblica entro 10 secondi** da ogni modifica del file, quindi una revoca parte subito.

La versione è l'istante di emissione in secondi: è sempre più alta delle versioni locali create da `provision.py` sul Pi e cresce anche fra un riavvio e l'altro. Un gateway senza file continua a usare la sua policy locale, e per lui si può ancora usare `npm run publish-policy`; per un gateway gestito lo script si rifiuta.

Il file si modifica solo con questi comandi, che annotano ogni modifica nel registro degli amministratori con lo pseudonimo abbreviato:

```bash
npm run policy -- import-from-pi gw-01 <utente>@<IP_PI>   # importa la policy dal Pi via SSH
npm run policy -- list gw-01                     # regole e addetti (pseudonimi abbreviati)
npm run policy -- revoke gw-01 <pseudonimo>      # revoca (bastano i primi 12 caratteri)
npm run policy -- activate gw-01 <pseudonimo>    # riattiva
npm run policy -- shift gw-01 --role technician --from 08:00 --to 16:00 --days 1,2,3,4,5
npm run policy -- shift gw-01 --role technician --closed
```

**Prima importazione e nuovi addetti.** Badge e PIN si registrano sul Pi con `provision.py add-operator`, perché pseudonimo e verificatore del PIN si calcolano con chiavi che restano sul Pi. Dopo la registrazione la policy del Pi si importa nel backend: la prima volta il file nasce uguale alla policy del Pi; le volte successive si aggiungono solo gli addetti nuovi, e quelli già presenti restano come nel backend (un revocato non torna attivo). Basta un comando dal PC, con il backend acceso o spento:

```bash
npm run policy -- import-from-pi gw-01 <utente>@<IP_PI>
# se il progetto sul Pi è in un'altra cartella o serve una chiave SSH specifica:
npm run policy -- import-from-pi gw-02 <utente>@<IP_PI> --dir '~/progetto/gateway' --identity ~/.ssh/<chiave>
```

Il comando legge con SSH il database del gateway in sola lettura (cartella predefinita `~/Data-Security-and-IoT-Security-Project/gateway`) e importa la policy senza lasciare file né sul PC né sul Pi. Con il backend acceso, entro 10 secondi la policy firmata parte verso il gateway; sul Pi `journalctl -u ac-gateway.service -n 30 | grep "Policy remota"` deve mostrare `Policy remota applicata`. Se mostra `firma ES256 non valida`, sul Pi c'è la chiave pubblica delle policy di un altro PC: va copiato `infra/policy/policy_public.pem` di questo PC in `gateway/secrets/policy_public.pem` sul Pi. Senza importazione, un addetto registrato sul Pi perde l'accesso al primo rinnovo.

In alternativa, sul Pi nella cartella `gateway` si esporta la policy in un file (`python3 -c "import sqlite3; print(sqlite3.connect('data/gateway.db').execute('SELECT policy_json FROM policy_state').fetchone()[0])" > ~/policy-gw-01.json`), lo si copia sul PC e lo si importa con `npm run policy -- import gw-01 <file>`; poi si cancella il file su entrambi, perché contiene pseudonimi.

Una revoca fatta solo sul Pi con `provision.py revoke` vale subito ma viene sostituita dalla policy successiva del backend: per un gateway gestito si revoca **sempre anche** con `npm run policy -- revoke`.

## Collegamento del Raspberry Pi

Per collegare il gateway reale (`gw-01`) al backend e alla blockchain su un qualsiasi PC del gruppo, la procedura completa è in [`docs/guida-integrazione-gateway.md`](../docs/guida-integrazione-gateway.md): registrazione della chiave pubblica e dell'utente MQTT del Pi, tunnel SSH e prova dall'accesso alla verifica on-chain.

## Chiavi dei gateway

`config/gateways.json` elenca i gateway autorizzati e, per ciascuno, gli identificativi (`kid`) e i file delle chiavi **pubbliche**. Più chiavi per gateway permettono la rotazione. Il gateway di prova `gw-test-01` usa `docs/test-vectors/public_key.pem`, generata da `tests/signature_interop`: se i vettori vengono rigenerati con una nuova chiave, i test e il backend usano automaticamente quella nuova.

## Verifica dei controlli di accesso MQTT

Prove eseguite il 24/11/2026 con i client MQTT del container:

| Prova | Esito atteso | Esito |
|---|---|---|
| Connessione anonima | Rifiutata | `Connection Refused: not authorised` |
| Password errata | Rifiutata | `Connection Refused: not authorised` |
| Gateway che pubblica sul proprio topic | Ricevuta dal backend | Ricevuta |
| Gateway che pubblica sul topic di un altro gateway | Scartata dal broker | `Publish failed: Not authorized` (MQTT 5); nessun messaggio ricevuto dal backend |

Con MQTT 3.1.1 il broker scarta in silenzio le pubblicazioni non autorizzate e il client non riceve errori. Per questo il backend verifica comunque che il `gateway_id` dell'evento coincida con quello del topic (§7 di `event-schema.md`): il controllo dell'ACL e quello del backend sono indipendenti.

## Prova completa con i servizi reali

Eseguita il 25/11/2026 con Mosquitto 2.1.2, MongoDB 8.0.38 e i vettori di `docs/test-vectors`, pubblicati con le credenziali del gateway di prova:

| Verifica | Esito |
|---|---|
| Tre eventi validi (seq 1, 2, 3) | Verificati, salvati e confermati: `acked_up_to = 3` |
| Evento manomesso dopo la firma | Rifiutato: firma non valida |
| Evento firmato con una chiave estranea | Rifiutato: firma non valida |
| Firma malformata | Rifiutata, senza interruzione del servizio |
| Seconda pubblicazione degli stessi vettori | Tre duplicati riconosciuti, nessun documento aggiunto, conferma invariata |
| Contenuto del database | 3 eventi, indice `gateway_seq_unique`, stato `acked_up_to: 3` |
| Utente applicativo verso il database `admin` | Accesso negato |

## Controllo prima della demo

`npm run preflight` dice in pochi secondi se il sistema è pronto, senza cambiare nulla (sola lettura). Funziona uguale su macOS, Linux, WSL e Windows: è uno script Node.js e usa solo `ssh` per il Pi.

```bash
cd backend
npm run preflight                                                     # solo questo PC
npm run preflight -- --pi gw-01 <utente>@<IP_PI>                      # in più un Raspberry Pi
npm run preflight -- --pi gw-02 <utente>@<IP_PI> --dir '~/progetto/gateway' --identity ~/.ssh/<chiave>
```

| Dove | Che cosa controlla |
|---|---|
| Questo PC | `.env` valido; MongoDB, broker MQTT (con o senza mTLS), Besu e contratti, API e dashboard rispondono; scadenza di CA, certificati del broker e del backend e della CRL; chiave delle policy e file delle policy gestite; presenza di un utente `AUDITOR` attivo |
| Raspberry Pi (via SSH) | identità del gateway; ora uguale a quella del PC e sincronizzata via rete; servizio `ac-gateway` attivo; broker a cui si collega; CA mTLS e certificato emessi da questo PC e non scaduti; chiave pubblica delle policy uguale a quella di questo PC; policy presente, non scaduta e firmata dal backend |

Ogni riga è `[OK]`, `[ATTENZIONE]` (funziona, ma va sistemato presto, per esempio un certificato che scade fra meno di 30 giorni) o `[ERRORE]` (la demo fallirebbe); in caso di errori il comando esce con codice 1. Dal Pi si leggono solo dati pubblici (certificati, chiavi pubbliche, versione e scadenza della policy): un file che contiene una chiave privata non viene mai inviato. La connessione di prova al broker usa un identificativo diverso da quello del backend, quindi non lo scollega.

## Limiti noti

| Punto | Situazione | Motivazione e azione |
|---|---|---|
| Scadenza della CRL | La lista di revoca vale un anno, come i certificati. Il broker la legge all'avvio. | `pki-mtls.sh revoke` riavvia il broker da solo. Prima della scadenza rigenerare la CRL con `bash scripts/pki-mtls.sh crl`, oppure l'intera PKI con `setup-mtls.sh`: con una CRL scaduta il broker rifiuta tutti i client. |
| Algoritmo degli hash MQTT | `mosquitto_passwd` 2.1 dichiara Argon2id come predefinito, ma l'immagine ufficiale `2.1.2-alpine` non lo supporta: con `-H argon2id` restituisce `Unable to hash password` e, senza `-H`, ripiega senza avvisi su PBKDF2-SHA512 con 1000 iterazioni. Si usa quindi `-H sha512-pbkdf2` in modo esplicito. | Le iterazioni proteggono soprattutto password scelte da persone. Qui le password sono casuali da 32 caratteri alfanumerici (circa 190 bit), non indovinabili per tentativi. Rigenerare con Argon2id quando l'immagine ufficiale lo supporterà. |
| Permessi del file `acl` | Mosquitto avvisa che il file è leggibile da tutti e non appartiene all'utente `mosquitto`, e che versioni future lo rifiuteranno. | Il file non contiene segreti ed è versionato. Da sistemare insieme ai permessi degli altri file di configurazione del broker. |
| Policy di un gateway con il backend spento | Il backend rinnova le policy solo mentre è avviato. | Con il backend spento per più di 72 ore i gateway gestiti chiudono il varco (`POLICY_EXPIRED`); all'avvio il backend ripubblica subito. Per la demo basta avviare il backend. |
| Controllo della policy | La policy si firma e si pubblica con `npm run publish-policy` e il gateway la verifica, ma il backend non controlla ancora che `policy_version` e `policy_hash` di ogni evento corrispondano a una versione emessa (§7, punto 7). | I due campi sono nell'evento firmato e ancorato, quindi il controllo si può fare a posteriori. Da aggiungere registrando nel backend le versioni pubblicate. |
| Un solo validatore Besu | La rete della demo ha un solo nodo validatore: se si ferma, non si producono blocchi. QBFT tollera guasti o comportamenti malevoli solo con almeno 4 validatori. | Sufficiente per dimostrare permissioning e ancoraggio sul PC di sviluppo. In un consorzio reale ogni organizzazione gestirebbe almeno un validatore, in UE. |
| Chiavi degli account Besu in `.env` | Amministratore e publisher hanno chiavi software nello stesso file, sul PC di sviluppo. | In produzione la chiave di amministrazione starebbe fuori dal server del backend e quella del publisher in un modulo hardware (HSM). |
| Eventi scaduti non ancorati | La cancellazione a scadenza agisce solo sui lotti ancorati. Se l'ancoraggio si ferma per un'incoerenza, gli eventi delle finestre non ancorate restano nel database anche dopo la scadenza. | Il backend lo segnala nel log ("eventi scaduti non cancellabili perché non ancorati"): l'incoerenza va risolta comunque, e poi la cancellazione riprende da sola. |
| Lotti non ancora registrati | Gli eventi della finestra in corso, più il margine di 5 secondi, sono protetti solo dalla firma del gateway e dal database finché il lotto non è ancorato. | Con finestre da un'ora la finestra di esposizione è al massimo di circa un'ora; in demo di circa un minuto. |
| Compatibilità di MongoDB con il kernel | Le note di rilascio di MongoDB 8.0 segnalano crash all'avvio con i kernel Linux dalla 6.19 alla 7.0.13. Il kernel WSL in uso è il 6.18. | Verificare `uname -r` dopo gli aggiornamenti di WSL. |
