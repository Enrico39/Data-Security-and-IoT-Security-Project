# Linee guida architetturali

Dal 26 novembre 2026 il progetto usa due fattori, badge e PIN. Il banco attuale e lo sketch sono descritti nei [collegamenti del terminale](docs/hardware/current_wiring.md). Il [primo firmware del terminale](firmware/terminal_2fa/README.md) usa questo cablaggio e il protocollo USB descritto accanto allo sketch. Le prove AS608 restano in archivio.

## Schema dell'architettura

```mermaid
flowchart LR
    U["Operatore"] -->|"Badge e PIN"| A["Arduino Uno<br/>Lettore NFC, tastierino,<br/>mini display OLED"]
    A <-->|"USB seriale locale"| P["Raspberry Pi 1<br/>Verifica credenziali e applica la policy<br/>Firma gli eventi con ECDSA P-256"]
    P -->|"Comando GPIO"| L["LED rosso / verde<br/>Simulazione del varco"]
    P -->|"Eventi firmati via MQTT con mTLS"| B["PC<br/>Mosquitto e backend MERN<br/>Verifica firme e salva gli eventi"]
    B -->|"Hash del lotto di eventi"| C["Contratto Solidity<br/>Registro degli hash"]

    style L fill:#dcfce7,stroke:#15803d,color:#14532d
```

Il LED è rosso quando il varco simulato è bloccato. Se il Pi autorizza l'accesso, diventa verde per cinque secondi e poi torna rosso.

## Flusso utente

| Passo | Cosa fa o vede l'utente | Cosa succede nel prototipo |
| --- | --- | --- |
| 1. Avvicina il badge | Il display mostra «Avvicina il badge». Il LED è rosso. | L’Uno seleziona la carta e richiede l’autenticazione Crypto1 del settore 1. Invia BADGE_OK con l’UID al Pi solo in caso di successo. Il Pi cerca il badge, controlla che sia attivo e avvia una sessione breve associata all'operatore. |
| 2. Inserisce il PIN | Digita sul tastierino, vede un asterisco per ogni cifra e preme `#`. Il tasto `*` cancella una cifra o annulla a campo vuoto. | L'Arduino invia al Pi il PIN insieme all'ID della sessione sul collegamento seriale locale. Il Pi verifica il PIN e applica il limite ai tentativi. |
| 3. Riceve l'esito | Il display mostra «Accesso consentito» e il LED diventa verde, oppure mostra «Accesso negato» e il LED resta rosso. | Il Pi applica la policy locale, controllando ruolo, turno e revoca. Chiude la sessione dopo la decisione e registra l'esito. |
| 4. Il terminale torna pronto | Dopo cinque secondi il LED torna rosso e il display torna a «Avvicina il badge». | Il Pi termina la finestra di accesso simulata e il terminale si prepara al tentativo successivo. |

### Comandi e assegnazione dei pin per l'integrazione

Per il cablaggio attuale seguire la [mappa a due fattori](docs/hardware/current_wiring.md).

#### Configurazioni precedenti del 18 e 19 novembre

**Decisione concordata il 18 novembre 2026:** lasciare scollegati `BACK` ed
`ENCODER_PUSH` del modulo display. La rotazione della rotella scorre le voci,
`CONFIRM` seleziona/conferma e `*` del tastierino torna indietro nei menu o
annulla il tentativo di accesso. La pressione della rotella non esegue azioni.
Il tasto `*` rimane collegato: eliminarne l'uso non libererebbe un pin della
matrice 3×4.

La mappa per la prova integrata usa tutti i **18 GPIO disponibili** dopo aver
riservato D0/D1 alla UART collegata al convertitore USB–seriale dell'Uno.
Arduino e Pi si collegano con il cavo USB, senza fili UART aggiuntivi. A0–A3
sono usati come digitali e A4/A5 per il display; i connettori SDA/SCL duplicano
A4/A5 e non aggiungono pin. I LED del varco rimangono sul Pi.

**Configurazione tastierino salvata il 19 novembre 2026:** l'utente conferma
il funzionamento con 74HC595 dopo aver sostituito un cavetto guasto.
Le righe sono su QB–QE (pin fisici 1–4), ciascuna attraverso 1 kΩ; le colonne
restano A1–A3. D11 porta i dati, D13 il clock e A0 il latch; il 595 è alimentato
a 5 V. La prova è stata eseguita senza condensatore da 100 nF, non disponibile.
Nel piano di integrazione MOSI/SCK saranno condivisi con RFID e si recuperano
D7, D8 e D9. Questa convivenza e il firmware completo restano da verificare;
la prova del tastierino non valida tutto il terminale. Cablaggio ed evidenze in
[tests/tastierino/test_keypad_74hc595/README.md](tests/tastierino/test_keypad_74hc595/README.md).

Per la prova combinata è disponibile
[tests/integrazione/test_terminal_spi](tests/integrazione/test_terminal_spi/README.md): tastierino,
74HC595, LED da banco, RC522 su SPI condiviso e OLED su A4/A5 con bus software
senza pull-up a 5 V. Preparata e controllata in simulazione, non ancora
validata sul montaggio completo; encoder, pulsanti display e impronta non
sono gestiti. Non implementa autenticazione o decisioni di accesso.

La successiva [variante richiesta con pin RFID personalizzati](tests/integrazione/test_terminal_soft_spi/README.md)
usa SPI software: SDA/SS D12, SCK D10, MOSI D9, MISO D8. Il 595 conserva
D11/D13; il protocollo carte è gestito da MFRC522v2, mentre il trasporto GPIO
è specifico della prova. La lettura del badge è confermata dall'utente;
la validazione completa resta aperta. Non sostituisce
automaticamente la mappa integrata condivisa concordata in precedenza.

Mappa, alimentazione e schemi in
[docs/hardware/terminal_integration.md](docs/hardware/terminal_integration.md).
La navigazione è concordata; il cablaggio completo è un piano da validare,
non un'integrazione già provata. Occorrono firmware unico, verifica del budget
di corrente e dei livelli del sensore effettivo, e prove di convivenza fra
SoftwareSerial, display e interrupt dell'encoder. Gli sketch isolati non
devono essere caricati con tutti i dispositivi collegati secondo questa mappa.

L'UID identifica il badge registrato ma non ne dimostra il possesso esclusivo.
Il 18 novembre 2026 è stata verificata sui due supporti disponibili la
**challenge-response MIFARE Classic con Crypto1**, tramite RC522 MINI e
libreria MFRC522. La prova supera la sola lettura UID, ma Crypto1 è compromesso
e la chiave di fabbrica usata è pubblica: non è dimostrato un fattore di
possesso robusto. Il firmware della demo richiede questo controllo prima del PIN. Il collaudo sul banco integrato resta aperto. Risultati, limiti e punti aperti sono riportati
nella sezione [Stato della challenge e delle chiavi del badge](#stato-della-challenge-e-delle-chiavi-del-badge).

## Responsabilità hardware

- **Elegoo Uno R3 - terminale utente.** Il firmware C/C++ si sviluppa con Arduino IDE. Legge NFC e tastierino, gestisce il display OLED. Invia gli input al Pi e mostra le istruzioni che riceve.
- **Raspberry Pi Zero W - controllore locale (Pi 1).** Il servizio gira in Python. Verifica il PIN, associa i risultati alla stessa sessione, applica la policy, comanda il LED tramite GPIO e firma gli eventi di audit. I LED sono collegati al Pi perché è il Pi a prendere la decisione.
- **PC - Mosquitto e backend MERN.** Riceve gli eventi, verifica le firme, li salva e invia periodicamente allo smart contract l'hash di un lotto di eventi.
- **Contratto Solidity - registro degli hash.** Si sviluppa e si testa con Hardhat. Registra gli hash pubblicati dall'account autorizzato del backend. Chi dispone degli eventi originali può ricalcolare l'hash e confrontarlo con quello registrato.

### Installazione a incasso di riferimento

Il pannello a vista ospita il display e le interfacce per badge e PIN. Arduino Uno e Raspberry Pi 1 sono alloggiati nella parete, dietro il pannello, con il cavo USB e i connettori interni. Per la demo con PIN fittizi assumiamo che il vano sia accessibile solo a chi si occupa della manutenzione. Con questa ipotesi, la seriale può viaggiare in chiaro.

L'incasso da solo non garantisce il perimetro fidato. Se rimuovere il frontale dà accesso al cavo o al bus del sensore, quei collegamenti vanno valutati separatamente. Il Pi controlla comunque fase e ID di sessione di ogni messaggio.

## Comunicazioni e cifratura

| Collegamento | Cosa viene mandato | Come viene protetto |
| --- | --- | --- |
| Periferiche ↔ Arduino | UID dal lettore, tasti premuti, comandi ed esito del sensore, istruzioni per il display. | I cablaggi interni rientrano nel perimetro fidato della demo. Un eventuale canale protetto Arduino-Pi copre la sola seriale USB. Il bus del sensore ha un perimetro di fiducia separato. |
| Arduino ↔ Pi 1 | UID, PIN e istruzioni per il display. | Per la demo con dati fittizi, la seriale può rientrare nel perimetro fidato se schede, cavo e connettori sono protetti e l'accesso fisico al bus è fuori dal modello di minaccia. Il Pi valida tipo, fase e ID sessione dei messaggi. Se il collegamento è esposto a lettura o iniezione, usare un canale autenticato e cifrato, con protezione contro il replay. |
| Pi 1 ↔ broker MQTT | Eventi di audit con ID pseudonimo, esito, orario, numero progressivo e versione della policy. | TLS 1.3 con mTLS cifra il traffico e autentica sia il gateway sia il broker tramite certificati. Il broker limita il gateway al topic assegnato. Il Pi firma inoltre gli eventi con ECDSA P-256, così la firma resta verificabile anche dopo il salvataggio. Riferimento: RFC 9846. |
| Backend → smart contract | Hash del lotto di eventi. | Il backend verifica le firme prima di calcolare l'hash e usa il proprio account autorizzato per registrarlo. Gli eventi completi restano nel database. |

### Archivio della precedente proposta biometrica

Il badge identifica l'operatore e il Pi seleziona soltanto gli slot biometrici associati a lui. Con un template si fa un confronto 1:1. Con più template si confronta il campione con gli slot di quella persona, se il sensore lo permette. Evitare la ricerca indiscriminata nella memoria del sensore.

Se la prova conferma l'utilità di cinque slot per persona, un esempio di assegnazione è Gabriel negli slot 0–4 ed Enrico negli slot 5–9. Ogni slot contiene un template ottenuto con un'acquisizione distinta dello stesso dito, variando leggermente posizione o angolo di appoggio secondo la procedura del sensore. SQLite conserva l'associazione tra operatore e slot. Dopo badge e PIN, il confronto è limitato agli slot dell'operatore selezionato.

Confrontare 1, 2 e fino a 5 template con lo stesso numero di tentativi e la stessa soglia, usando nuove acquisizioni. Registrare rifiuti con il dito corretto, accettazioni con un dito diverso e tempo di risposta. Accettare il primo match può ridurre i rifiuti ma offre anche più occasioni di falso match. Selezionare il numero minimo che migliora la demo e verificare la cancellazione di tutti gli slot associati. Le prove su pochi partecipanti sono esplorative. [NIST SP 800-76-2, sezioni 10.4–10.5](https://nvlpubs.nist.gov/nistpubs/specialpublications/nist.sp.800-76-2.pdf)

## Gestione dei dati e significato degli eventi

Il PIN è presente in memoria durante l'inserimento e la verifica. Sul Pi si conserva il verificatore derivato con **Argon2id e salt**. Il template dell'impronta rimane nel sensore se il modulo scelto supporta il flusso descritto. PIN, immagini e template restano fuori dai log, da MQTT e dalla blockchain.

Nel registro si prevedono eventi come `ACCESS_GRANTED`, `ACCESS_DENIED` ed eventualmente `SIMULATED_UNLOCK_ENDED`. Il verde indica che il Pi ha autorizzato lo sblocco simulato. Il log documenta quella decisione e la fine della finestra, senza attribuire all'utente un passaggio fisico.

## Funzionamento offline

Se cade il Wi-Fi, il Pi continua a verificare badge e PIN e a comandare il LED finché la policy locale è valida. Conserva gli eventi firmati in una coda locale e li sincronizza quando torna la rete. Una revoca fatta sul backend durante la disconnessione arriva al Pi alla riconnessione. La scadenza della policy limita il tempo per cui il gateway può usare le informazioni già in suo possesso.

## Prove dimostrative

Le tre prove usano lo stesso operatore.

1. **In turno, credenziali corrette.** Il LED passa da rosso a verde per cinque secondi e compare `ACCESS_GRANTED`.
2. **Fuori turno, stesse credenziali.** Il LED resta rosso e compare `ACCESS_DENIED` con motivo «fuori turno». Si vede la differenza fra identità verificata e accesso autorizzato.
3. **In turno, Wi-Fi spento.** Il LED diventa verde e l'evento resta sul Pi. Quando si riattiva la rete, lo stesso evento arriva al backend e la sua firma viene verificata.

## Decisioni consolidate dalle lezioni del progetto precedente

Le motivazioni, le evidenze nel codice di riferimento e le prove da eseguire sono raccolte in [docs/lessons_learned.md](docs/lessons_learned.md).

- **Sessioni.** Il Pi gestisce una sessione breve per tentativo con ID, utente, fase e scadenza. Accetta ogni fattore solo nella fase prevista. Annullamento, timeout e decisione invalidano la sessione; risultati tardivi o di un'altra sessione vengono rifiutati. Un solo flusso alla volta possiede le periferiche del terminale.
- **Identità.** L'ID operatore è stabile e separato dall'UID del badge e dallo slot biometrico. La riassegnazione di uno slot non trasferisce vecchie credenziali al nuovo utente.
- **Amministrazione ed enrollment.** Le operazioni amministrative richiedono autorizzazione sul servizio che le esegue. L'enrollment ha stati espliciti e attiva la credenziale solo dopo la conferma delle associazioni richieste. Errori parziali devono poter essere recuperati o ripuliti.
- **Revoca.** Lo stato di accesso e la pulizia fisica dei template sono distinti. Una pulizia fallita resta tracciata e ripetibile. Il funzionamento offline rispetta la scadenza della policy locale e la finestra dichiarata di mancata conoscenza delle revoche.
- **Audit.** Gli eventi hanno un identificativo univoco, una rappresentazione deterministica e una firma. Backend e coda persistente gestiscono riavvii e ritrasmissioni senza duplicare l'evento. Registrare separatamente ricezione, verifica e anchoring confermato.
- **Fiducia.** Documentare protezione delle chiavi, accesso ai cablaggi e limiti del gateway compromesso. La firma attesta il gateway; il significato fisico dipende dai suoi input. Per l'anchoring dichiarare chi controlla la rete e quali eventi sono già coperti da un deposito verificato.

## Scelte tecnologiche aperte - riunione del gruppo

**Stato: da compilare con tutti e tre i componenti.** Riunione prevista per l'11 novembre 2026. Questa sezione guida le decisioni e non assegna automaticamente uno stack.

### Come usare questa sezione

1. Confermare hardware disponibile, tempo e richieste dei docenti, incluso l'eventuale obbligo di implementare una primitiva crittografica.
2. Scegliere piattaforma blockchain e linguaggio del contratto insieme.
3. Definire protocolli, gestione delle identità e dati firmati prima di selezionare le librerie.
4. Provare sensore e badge. Valutare la cifratura sull'Uno se la seriale è fuori dal perimetro fidato.
5. Scegliere backend, storage, interfaccia e strumenti di verifica in base alle integrazioni necessarie.

Per ogni scelta registrare motivazione, riferimento al corso, prova minima, responsabile e stato. Un'opzione rimane aperta finché manca la prova che ne conferma la fattibilità. Le versioni saranno fissate dopo la scelta e prima dell'implementazione integrata.

Le linee guida precedenti costituiscono la base attuale: MQTT con mTLS, firme ECDSA P-256 e Argon2id per il PIN. La riunione deve confermare queste scelte e completarne i dettagli; eventuali cambiamenti vanno motivati e riportati anche nelle sezioni precedenti e in AGENTS.md.

### Priorità per la prima demo

| Priorità | Cosa decidere o verificare |
| --- | --- |
| **Essenziale** | Inventario hardware, lettura del badge e confronto 1:1, stack minimo sul Pi e sul backend, firma degli eventi, mTLS MQTT, protezione del PIN, piattaforma del contratto e rete per eseguirlo. |
| **Da definire durante l'implementazione** | Formato dei messaggi, versioni delle librerie, QoS, frequenza dei lotti, parametri Argon2id e gestione dei certificati. |
| **Dipende dal perimetro fisico** | Cifratura autenticata della seriale Arduino-Pi. La decisione dipende da chi può leggere o modificare il traffico sul cavo. |
| **Adottato nella demo con limiti** | Challenge-response Crypto1 riuscita sui due supporti disponibili. Restano aperte gestione delle chiavi e necessità di hardware/protocollo con autenticazione moderna. Il risultato non dimostra resistenza alla clonazione. |

### Opzioni facoltative

| Opzione | Quando aggiunge valore |
| --- | --- |
| **Testnet pubblica** | Serve a provare il deployment su una rete esterna e a mostrare la transazione in un explorer pubblico. Per dimostrare registrazione e verifica dei lotti basta una rete di sviluppo locale. Nel repository dei colleghi non risultano blockchain, contratti o testnet. [Reti di sviluppo Ethereum](https://ethereum.org/developers/docs/development-networks/) |
| **Merkle tree** | Serve a verificare l'inclusione di un singolo evento senza recuperare tutto il lotto. Per verificare il lotto intero basta il suo hash. |
| **Funzioni avanzate della dashboard** | Filtri, gestione amministrativa e schermate aggiuntive possono seguire la prima integrazione. React è lo stack scelto per la dashboard. |
| **Docker** | Può semplificare l'avvio riproducibile dei servizi sul PC. |
| **Secure element** | Protegge la chiave privata dall'estrazione quando questo rischio rientra negli obiettivi della demo. |
| **JWT** | È un'opzione per le sessioni dell'interfaccia web se quella funzionalità viene sviluppata. |

### A. Blockchain e smart contract

Il gruppo ha scelto Solidity per il contratto EVM e Hardhat per compilazione, test e deploy. Per la demo è stata adottata una rete **Hyperledger Besu permissioned** locale (consenso QBFT, avviata via Docker nel backend), con il contratto `AuditAnchor` conforme al principio *dati off-chain, prove on-chain* (Lezione 10, slide 443–466, ed EDPB 02/2025). Dettagli completi in [blockchain/README.md](blockchain/README.md) e [docs/event-schema.md](docs/event-schema.md) (§8).

| Argomento | Domanda da risolvere | Percorsi da discutere | Decisione del gruppo |
| --- | --- | --- | --- |
| Piattaforma e linguaggio | Su quale piattaforma eseguiamo il contratto? | EVM con contratto Solidity (`0.8.34`) e OpenZeppelin `AccessControl` (`5.6.1`). | **Confermato e implementato: Solidity con Hardhat.** |
| Rete della demo | Dove eseguiamo il contratto? | Rete **Besu permissioned** locale (QBFT, permissioning account) avviata con Docker; rete simulata Hardhat per i test automatici. | **Implementato** ([blockchain/README.md](blockchain/README.md)). |
| Funzioni del contratto | Quali dati registra e chi può scriverli? | `AuditAnchor`: `anchorBatch` (commitment + finestra), `eraseBatch` (stato `Erased` per cancellazione GDPR), `notifyAccess` (finalità + ruolo tecnico), `setPurpose` e gestione ruoli (`PUBLISHER_ROLE` vs `DEFAULT_ADMIN_ROLE`). | **Implementato e testato** ([blockchain/contracts/AuditAnchor.sol](blockchain/contracts/AuditAnchor.sol)). |
| Formazione del lotto | Come colleghiamo eventi e hash depositato? | Finestre temporali fisse (`windowSeconds`), albero di Merkle con domain separation RFC 6962 (`0x00`/`0x01`) e `commitment = SHA-256(0x02 \|\| nonce \|\| radice \|\| conteggio \|\| windowId)` con `nonce` casuale conservato solo off-chain. | **Implementato e collaudato** in [backend/src/anchor/](backend/src/anchor/) e [docs/event-schema.md](docs/event-schema.md) (§8). |
| Integrazione e conferma | Come il backend sa che il deposito è riuscito? | Client ethers.js dal backend verso Besu, registrazione separata di ricezione, verifica e ancoraggio confermato, recupero dopo riavvio. | **Implementato e collaudato** in [backend/src/anchor/anchorer.js](backend/src/anchor/anchorer.js). |
| Sviluppo e test | Come compiliamo, testiamo e distribuiamo? | Hardhat 3 (`npx hardhat test`) su rete simulata + script `deploy-audit-anchor.ts` e `check-besu.ts` su Besu. | **Implementato e verificato** ([blockchain/README.md](blockchain/README.md)). |

Fonti tecniche: [linguaggi Ethereum](https://ethereum.org/developers/docs/smart-contracts/languages/), [reti di sviluppo Ethereum](https://ethereum.org/developers/docs/development-networks/), [chaincode Fabric](https://hyperledger-fabric.readthedocs.io/en/latest/chaincode_lifecycle.html).

### B. Crittografia e gestione delle chiavi

Compilare una scelta per ogni uso. La curva della firma dei log, quella usata da TLS e quella prevista dalla blockchain svolgono funzioni distinte. **Regola adottata:** usare esclusivamente primitive e librerie standard/auditate (*nessuna implementazione crittografica custom*), concentrando il lavoro progettuale sul protocollo, sulla canonicalizzazione, sulla separazione di dominio e sul ciclo di vita delle chiavi.

| Uso | Cosa occorre decidere | Base attuale e punti aperti | Decisione del gruppo |
| --- | --- | --- | --- |
| Firma degli eventi | Come rendiamo interoperabili Pi e backend? | **ECDSA P-256 (`ES256`)** con **SHA-256**, nonce deterministico **RFC 6979**, forma canonica **RFC 8785** (UTF-8), codifica **DER + base64**, contesto `ctx` e rotazione via `kid`. Librerie fissate: `cryptography` 50.0.2 + `rfc8785` 0.1.4 (Pi), `node:crypto` + `canonicalize` 5.1.0 (backend). | **Validato** in [tests/signature_interop/README.md](tests/signature_interop/README.md) e [backend/src/signature.js](backend/src/signature.js). |
| Pseudonimizzazione | Come evitiamo UID/nomi negli eventi? | `subject = hex(HMAC-SHA256(K_pseud, badge_uid))` con chiave segreta `K_pseud` (32 byte) sul gateway e presso il titolare. Impedisce l'enumerazione degli UID. | **Implementato** in [gateway/crypto_utils.py](gateway/crypto_utils.py) ([docs/event-schema.md](docs/event-schema.md) §3). |
| Seriale Arduino-Pi | Il cavo e i connettori sono nel perimetro fidato? | USB interna all'alloggiamento protetto. Validare messaggi, fase e ID di sessione. Se il bus fosse esposto, valutare cifratura autenticata lightweight (es. Ascon-128 / ChaCha20-Poly1305) verificando RAM/Flash sull'Uno. | **Demo: seriale in chiaro con PIN fittizi.** |
| MQTT con mTLS | Versione TLS, certificati, algoritmo delle chiavi, CA e rinnovo/revoca. | **TLS 1.3 con mTLS** (certificati ECDSA P-256 + `ECDHE`, `ca.key` isolata in `backend/infra/pki/` fuori dal container del broker, ACL per topic con `use_identity_as_username`). | **Implementato e collaudato** (`backend/docker-compose.mtls.yml`, `gateway/mqtt_client.py`). |
| PIN | Libreria, parametri di derivazione e politica dei tentativi. | **PIN a 6 cifre** con **Argon2id** (`19 MiB, t=2, p=1`, ~2,0 s su Pi Zero W), generazione casuale/blocco PIN banali in `provision.py`, backoff progressivo (3/6/9 errori) e **blocco definitivo al 10° errore consecutivo** (`provision.py unlock`, rif. FIPS 201-3 / NIST SP 800-73-4; deviazione documentata da NIST SP 800-63B-4). | **Implementato** in [gateway/crypto_utils.py](gateway/crypto_utils.py) e [gateway/db.py](gateway/db.py). |
| Hash degli eventi, Merkle e commitment | Funzione di hash, encoding, ordine e cancellabilità GDPR. | **SHA-256** su forma canonica per foglie (`0x00 \|\| canonical(busta)`), nodi Merkle (`0x01 \|\| L \|\| R`, RFC 6962) e commitment on-chain (`0x02 \|\| nonce \|\| radice \|\| conteggio \|\| windowId`) con *crypto-shredding* del `nonce`. | **Implementato e collaudato** in [backend/src/anchor/](backend/src/anchor/). |
| Firma delle policy | Come autentichiamo le policy inviate dal backend al Pi? | **ECDSA P-256 (`ES256`)** su JSON canonico RFC 8785, con versione crescente anti-rollback e `expires_at`. | **Implementato** in [backend/src/policy-signer.js](backend/src/policy-signer.js) e [gateway/controller.py](gateway/controller.py). |
| Firma della transazione blockchain | Chi firma il deposito? | L'account EVM del backend (`PUBLISHER_ROLE`) firma con **ECDSA su `secp256k1`**. Il backend verifica la firma P-256 del gateway prima di includere l'evento nel lotto. | **Configurato** per Besu / Hardhat. |
| Ciclo di vita delle chiavi | Come vengono generate, installate, protette, sostituite e revocate? | Distinguere chiave di firma gateway (`kid`), `K_pseud`, certificati TLS/CA, chiave firma policy e chiave publisher Besu. Dichiarare il limite dell'assenza di Secure Element/TPM/PUF sul Pi rispetto a copia fisica del disco. | Da completare lato Pi e CA mTLS. |

**Ruolo delle curve ellittiche (ECC).** Il progetto usa curve ellittiche in tre contesti distinti, ciascuno con lo standard appropriato:
1. **`P-256` (`prime256v1`)** per **ECDSA (`ES256`)** nella firma applicativa degli eventi (Pi → backend) e delle policy (backend → Pi).
2. **`ECDHE` + certificati `ECDSA`** dentro **TLS 1.3 con mTLS** per cifratura del traffico MQTT e autenticazione reciproca gateway ↔ broker (*Perfect Forward Secrecy*).
3. **`secp256k1`** per le transazioni EVM firmate dal backend verso `AuditAnchor` su Besu.

La cifratura vera e propria dei dati in transito avviene quindi sul livello **TLS 1.3 / mTLS**; le altre primitive garantiscono integrità, autenticità, non ripudio, resistenza al brute-force (`Argon2id`) e privacy/GDPR (`HMAC-SHA256`, Merkle + commitment con `nonce`).

**Prima prova di firma (completata).** L'interoperabilità Python (`cryptography` + `rfc8785`) → Node.js (`node:crypto` + `canonicalize`) è stata verificata con 6 casi di prova (eventi validi, manomessi, chiave errata, firma malformata) in [tests/signature_interop/README.md](tests/signature_interop/README.md). [API crittografiche Node.js](https://nodejs.org/api/crypto.html)

Per ciascun algoritmo scelto aggiungere riferimento ufficiale e libreria/versione verificata. La citazione di un algoritmo o una RFC non definisce da sola un protocollo completo.

### C. Hardware, comunicazione e applicazione

| Argomento                   | Domande per il gruppo                                            | Vincoli o alternative da valutare                                                                                                                                        | Decisione del gruppo                                                                                                                                                                                                                                                                                       |
| --------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inventario hardware | Quali modelli e quantità abbiamo? | Elegoo Uno R3, due Raspberry Pi Zero W, lettore SPI MFRC522, sensore ottico AS608, tastierino 3×4, display OLED I²C con rotella e tasto OK, LED RGB. | Inventario rilevato. Mappare pin e verificare livelli elettrici prima del cablaggio completo. |
| Badge | Quale autenticazione dimostriamo e quali garanzie dichiariamo? | UID e autenticazione di settore Crypto1 provati con gli sketch in `tests/rfid/test_rc522*`. Chiave di fabbrica pubblica; Crypto1 compromesso. | **Verificato il 18 novembre 2026** su entrambi i supporti: classificazione MIFARE 1KB e autenticazione del settore 1. Modelli esatti, cambio chiavi e collaudo del flusso completo restano aperti. |
| Biometria (proposta archiviata) | Quanti template associare a ogni operatore? | Partire da un template per operatore, acquisito seguendo la procedura del modulo. Provare 2 e poi fino a 5 solo se riducono i rifiuti legittimi in misura utile. Verificare sul modello reale capacità, confronto mirato agli slot dell’operatore, latenza e cancellazione. | Numero di slot da confermare con prove hardware. |
| Firmware | Come sviluppiamo per l'Uno? | C/C++ e librerie compatibili con l'hardware. | **Arduino IDE confermato.** |
| Servizio locale sul Pi | Quale linguaggio gestisce seriale, sessioni, policy e LED? | Python per seriale, GPIO, SQLite, verifica PIN, firma e MQTT. | **Python confermato.** Provare installazione delle librerie e prestazioni sul Pi Zero W. |
| Messaggi seriali | Come riconosciamo messaggi completi, malformati o fuori fase? | Messaggi testuali con campi separati da `\|` e fine riga `\n`. Limitare la lunghezza, validare tipo e campi, conservare gli zeri iniziali del PIN e verificare fase, ID sessione e timeout. La risposta del Pi indica il passo successivo o l’errore. | **Scelto per la demo.** |
| MQTT | Come consegniamo gli eventi dal Pi al backend? | Mosquitto sul PC, mTLS e ACL per topic. Il Pi pubblica gli eventi firmati con QoS 1. Node.js usa MQTT.js, verifica la firma e salva in MongoDB con ID evento univoco. Node conferma il salvataggio su un topic di conferma dedicato e il Pi segna l’evento come sincronizzato in SQLite. Se la conferma manca, il Pi ritrasmette lo stesso ID. | **Confermato: Mosquitto, mTLS, QoS 1 e deduplicazione.** Versione MQTT e configurazione dei topic da definire. |
| Backend                     | Quale stack riceve, verifica e rende consultabili gli eventi?    | Node.js riceve gli eventi via MQTT e verifica le firme. Express espone le API.                                                                                           | **Confermato: Node.js + Express.**                                                                                                                                                                                                                                                                         |
| Storage                     | Dove conserviamo operatori, policy, coda offline e audit?        | SQLite sul Pi conserva operatori, policy e coda offline. MongoDB sul PC conserva gli eventi verificati, con un identificativo univoco per deduplicare le ritrasmissioni. | **Confermato: SQLite sul Pi, MongoDB sul backend.**                                                                                                                                                                                                                                                        |
| Policy e offline            | Come rappresentiamo ruolo, turno, revoca e scadenza?             | Policy JSON firmata (`ES256`, versione crescente anti-rollback, `expires_at` fail-closed). **Da decidere:** durata definitiva della finestra offline (`expires_at`, oggi default 24 h) e strategia di rinnovo periodico automatico. | **Implementato; durata `expires_at` e rinnovo periodico da decidere.** |
| Dashboard e amministrazione | Quali pagine servono e come autentichiamo gli amministratori?    | React per la dashboard. Le API Express applicano i permessi. Schermate e autenticazione amministrativa da definire.                                                      | **React confermato.**                                                                                                                                                                                                                                                                                      |

#### Prime prove hardware

1. **Badge RC522 — prove eseguite con limiti.** Con tre partitori sulle uscite dell'Uno sono riusciti il test SPI, la lettura UID/tipo PICC e l'autenticazione Crypto1 sui due supporti disponibili. Sketch in `tests/rfid/test_rc522_spi`, `tests/rfid/test_rc522` e `tests/rfid/test_rc522_auth`; cablaggio in [docs/hardware/rc522_mini_breadboard.md](docs/hardware/rc522_mini_breadboard.md). Restano aperti identificazione esatta dei chip, misure elettriche, stabilità prolungata, gestione delle chiavi e integrazione. La libreria MFRC522 standard non implementa l'autenticazione AES/3DES dei DESFire. [Libreria MFRC522](https://github.com/miguelbalboa/rfid)
2. **Prova storica AS608, esclusa dal piano 2FA.** Registrare due template distinti dello stesso dito in due slot. Durante il tentativo acquisire il dito una volta, estrarre le caratteristiche in un buffer e caricare nell'altro, in sequenza, i template associati all'operatore. Provare il confronto dopo ogni caricamento, verificando che il campione sia riutilizzabile e che un dito diverso venga respinto. Se i comandi non sono supportati sul modulo, rivalutare il flusso prima di fissare il numero di slot.
3. **Terminale locale.** Integrare badge, PIN, una scansione e LED sul Pi con SQLite. In parallelo verificare Python → Node con la prova della firma. Collegare poi MQTT e il deposito del lotto.

**Evidenza hardware del 18 novembre 2026.** Con RC522 MINI e libreria MFRC522,
l'utente ha verificato sui due supporti disponibili («badge» e «card») la
lettura e l'autenticazione MIFARE Classic del settore 1: successo con chiave A
di fabbrica, timeout con chiave diversa, nuovo successo con chiave di fabbrica.
È confermata la compatibilità funzionale della challenge-response Crypto1
gestita dal lettore e dalla libreria, non una challenge applicativa propria.
La chiave di fabbrica è pubblica e Crypto1 è compromesso: questa prova non
conferma un fattore di possesso robusto, né identifica con certezza i chip
effettivi. Non è una decisione di adottare Crypto1 come protezione definitiva.
Dettagli e limiti in [tests/rfid/test_rc522_auth/README.md](tests/rfid/test_rc522_auth/README.md);
riferimenti: [NXP MF1S50YYX_V1, rev. 3.2](https://www.nxp.com/docs/en/data-sheet/MF1S50YYX_V1.pdf)
e [MFRC522, Security](https://github.com/miguelbalboa/rfid#security).

#### Stato della challenge e delle chiavi del badge

| Punto prima aperto | Evidenza o limite acquisito | Stato e lavoro residuo |
| --- | --- | --- |
| Lettura e famiglia del badge | I due supporti sono letti e risultano compatibili con MIFARE Classic 1K; `VersionReg` del lettore è `0x82`. | Funzionamento osservato; modello e provenienza dei chip non identificati con certezza. Nessun UID reale nella documentazione. |
| Challenge-response disponibile | `PCD_Authenticate` esegue l'autenticazione mutua Crypto1: successo con chiave A di fabbrica, timeout con chiave diversa, nuovo successo con chiave di fabbrica. | Verificata funzionalmente sul settore 1 di entrambi i supporti. Il timeout isolato non prova la causa del fallimento. |
| Robustezza crittografica | Crypto1 è un cifrario simmetrico a flusso con chiave di 48 bit. Attacchi pubblicati ne compromettono la sicurezza; non è sufficiente cambiare la chiave per risolverli. | Non dichiarare resistenza a clonazione, emulazione, replay o relay: tali prove non sono state eseguite. Il protocollo non è adottato come protezione definitiva. |
| Sostituzione della challenge | Il protocollo del badge attuale usa Crypto1; una nuova challenge applicativa o la sola modifica del nonce nello sketch non lo trasforma in autenticazione AES. `PCD_Authenticate` non offre la scelta di un nuovo algoritmo. | Non progettare una variante crittografica propria. Per autenticazione moderna servono badge, lettore e libreria compatibili, da selezionare e provare: nessun acquisto o stack approvato. |
| Cambio della chiave di fabbrica | Le chiavi A/B sono configurabili per settore nel sector trailer, se l'autenticazione e i permessi correnti lo consentono. I test attuali non modificano chiavi né dati. | Capacità documentata, **non ancora provata sui supporti reali**. È una possibile miglioria della configurazione, non una correzione di Crypto1. |
| Personalizzazione e gestione delle chiavi | Chiavi casuali distinte per badge/settore sono una proposta; servono memorizzazione locale esclusa da Git, distribuzione al verificatore, rotazione e recupero. | Da concordare. Definire Key A/Key B e permessi senza assumere che Key B sia sempre segreta o utilizzabile per autenticazione. |
| Scrittura del sector trailer | Contiene chiavi e bit di accesso; un formato di accesso errato può bloccare irreversibilmente il settore. Key A non è recuperabile tramite una normale lettura del trailer. | Prima di una futura modifica: verificare permessi e codifica ridondante, conservare le chiavi note, prevedere errori/interruzioni e verificare nuova chiave accettata e vecchia rifiutata. Recupero non sempre possibile. Nessuna scrittura eseguita con questo aggiornamento documentale. |
| Integrazione nel progetto | Il terminale invia BADGE_OK con ID sessione e UID solo dopo autenticazione di settore. | Da collaudare sul banco con il servizio Pi. Distinguere esito Crypto1, identificazione UID e autorizzazione locale per ruolo/turno/revoca. |

**Fonti primarie.** [NXP MF1S50YYX_V1, rev. 3.2, 23 maggio 2018](https://www.nxp.com/docs/en/data-sheet/MF1S50YYX_V1.pdf),
sezioni 8.2, 8.6.3, 8.7.1 e 8.7.2, per autenticazione, sector trailer e
permessi; [Radboud University, ricerche MIFARE Classic del 2008](https://www.sos.cs.ru.nl/applications/rfid/main.html)
per gli attacchi; [MFRC522, Security](https://github.com/miguelbalboa/rfid#security)
per limiti di Crypto1 e funzionalità della libreria. Le debolezze documentate
non sono attacchi riprodotti dal gruppo sui due supporti.

### D. Prove, avvio e organizzazione

| Argomento | Risultato da concordare | Decisione del gruppo |
| --- | --- | --- |
| Validazione | Strumenti di test per linguaggi scelti; prove su sessioni, permessi, replay, firme, revoca, riavvii, offline e contratto. Distinguere test simulati e hardware. | Da compilare |
| Avvio riproducibile | Versioni delle dipendenze, configurazione di esempio e comandi per ciascun dispositivo. Valutare script, servizi o container in base all'hardware. | Da compilare |
| Dati e privacy | Utenti fittizi, eventuali impronte reali, cancellazione e conservazione, contenuto dei log. | Da compilare |
| Responsabilità | Referente hardware/protocollo; referente identità/policy; referente backend/audit/blockchain. Revisione incrociata e integrazione condivisa. | Da compilare |

### Scheda da compilare per ogni scelta

- **Argomento e stato:** da discutere / da provare / confermato.
- **Scelta e versione:** da compilare.
- **Motivo e compromesso accettato:** da compilare.
- **Lezione, slide o esempio del corso:** da compilare.
- **Documentazione primaria:** da compilare.
- **Prova minima e risultato atteso:** da compilare.
- **Responsabile e revisore:** da compilare.
- **Esito della prova e limiti rimasti:** da compilare.

### Esito della riunione e stato di avanzamento

- **Decisioni confermate:** terminale a due fattori (badge RC522 + **PIN 6 cifre** + OLED) con firmware Arduino IDE ([firmware/terminal_2fa](firmware/terminal_2fa/README.md)); servizio locale in Python con SQLite sul Raspberry Pi al varco (Argon2id, backoff progressivo + blocco definitivo a 10 errori, policy firmata ES256); seriale USB interna in chiaro per la demo; backend MERN sul PC (MongoDB, Express, React e Node.js) con Mosquitto (TLS 1.3 mTLS, `ca.key` in `infra/pki/`, QoS 1), conferma applicativa `acked_up_to`, deduplicazione per `(gateway_id, seq)`, allarmi `PIN_FAILURE_BURST`, indagine motivata con notifica on-chain e blocchi di conservazione per indagini; firme `ECDSA P-256` su JSON canonico `RFC 8785` con `RFC 6979`; contratto Solidity `AuditAnchor` con Hardhat su rete **Hyperledger Besu permissioned** (QBFT) con commitment GDPR e prove Merkle.
- **Già implementato nel repository:** firmware 2FA dell'Uno (`firmware/terminal_2fa`), gateway Python completo su Pi Zero W (`gateway/`), mTLS TLS 1.3 su Mosquitto + distribuzione firmata policy, ingestion MQTT + verifica firma + MongoDB + batcher Merkle/anchoring + retention/legal hold + API Express (`backend/`), dashboard auditor React (`frontend/`), contratto `AuditAnchor` + rete Besu + test (`blockchain/`).
- **Lavoro residuo e decisioni aperte:** definire durata definitiva della policy offline (`expires_at`) e strategia di rinnovo periodico; ricaricare il firmware aggiornato a 6 cifre sull'Arduino Uno e ripetere la prova generale completa; eventuale personalizzazione delle chiavi MIFARE Classic o cifratura lightweight sulla seriale solo se richiesta dal modello di minaccia.
