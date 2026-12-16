# Registro on-chain dei lotti di eventi

Progetto Hardhat con il contratto Solidity `AuditAnchor`, un registro notarile minimale secondo il principio "dati off-chain, prove on-chain". Per ogni lotto di eventi di accesso verificati dal backend, sulla blockchain va solo un **commitment** da 32 byte. Il registro tiene traccia anche dello **stato di conservazione** del lotto e degli **accessi** agli eventi, con finalità dichiarata. Gli eventi restano nel database del backend.

Formazione dei lotti e calcolo del commitment sono descritti in [`docs/event-schema.md`](../docs/event-schema.md) (§8). Il contratto gira su una rete **Besu permissioned** locale, avviata con il `docker-compose.yml` del backend.

## Contenuto

```
blockchain/
├── contracts/AuditAnchor.sol         contratto del registro
├── contracts/AdminLogAnchor.sol      ancoraggio del registro degli amministratori (facoltativo)
├── test/AuditAnchor.ts               test automatici (Mocha + ethers), rete simulata
├── test/AdminLogAnchor.ts            test automatici di AdminLogAnchor
├── scripts/deploy-audit-anchor.ts    installazione del contratto sulla rete Besu
├── scripts/deploy-admin-log-anchor.ts installazione di AdminLogAnchor
├── scripts/check-besu.ts             collaudo del contratto e del permissioning su Besu
├── scripts/misura-gas.ts             gas delle funzioni dei due contratti, per la relazione
├── hardhat.config.ts                 configurazione di Hardhat e della rete Besu
├── package.json                      dipendenze
└── package-lock.json                 versioni e impronte di integrità installate
```

## Il contratto in breve

| Funzione | Chi può chiamarla | Cosa fa |
|---|---|---|
| `anchorBatch(batchId, commitment, windowId)` | `PUBLISHER_ROLE` (backend) | Registra il commitment del lotto di una finestra temporale chiusa ed emette `BatchAnchored` |
| `eraseBatch(batchId)` | `PUBLISHER_ROLE` | Dichiara cancellati gli eventi del lotto alla scadenza della conservazione ed emette `BatchErased` |
| `notifyAccess(batchId, purpose, actorRole)` | `PUBLISHER_ROLE` | Registra un accesso agli eventi del lotto con finalità e ruolo; emette `BatchAccessed` senza modificare lo stato |
| `setPurpose(purpose, allowed)` | `DEFAULT_ADMIN_ROLE` | Ammette o ritira una finalità di accesso |
| `getBatch(batchId)`, `findCommitment(commitment)` | chiunque abbia accesso alla rete | Lettura del registro |
| `grantRole` / `revokeRole` | `DEFAULT_ADMIN_ROLE` | Gestione dei ruoli, per esempio alla sostituzione della chiave del backend |

### AdminLogAnchor (facoltativo)

Contratto separato, che non tocca `AuditAnchor`. Ancora la testa del registro degli accessi degli amministratori di sistema (`backend/src/admin-log.js`): la catena di hash del registro rileva voci modificate, riordinate o tolte all'inizio e in mezzo, ma non la cancellazione delle ultime voci; l'ancoraggio chiude questo punto.

| Funzione | Chi può chiamarla | Cosa fa |
|---|---|---|
| `anchorHead(index, commitment)` | `PUBLISHER_ROLE` | Registra la testa del registro con indice consecutivo ed emette `HeadAnchored` |
| `headCount()`, `getHead(index)` | chiunque abbia accesso alla rete | Lettura |

Il commitment è `SHA-256(0x03 ‖ nonce ‖ numero della voce a 64 bit ‖ hash della voce)`, con un nonce casuale che resta sul server: on-chain non va nulla di ricollegabile agli accessi. Le teste non si modificano né si cancellano, e uno stesso commitment non si registra due volte.

### Protezione dei dati

Il progetto segue le linee guida EDPB 02/2025 su blockchain e GDPR:

- **Nessun dato personale, pseudonimo o chiave crittografica on-chain.** Il registro contiene solo commitment, indice della finestra temporale e stato. Gli orari dei singoli eventi e il numero di eventi non compaiono in chiaro: il conteggio entra nel commitment.
- **Commitment non ricollegabile.** Il commitment include un valore casuale (nonce) conservato solo nel database del backend. Chi possiede una copia degli eventi ma non il nonce non può collegarli all'ancora on-chain.
- **Cancellazione.** Allo scadere della conservazione il backend elimina eventi e nonce, poi chiama `eraseBatch`. L'ancora resta come traccia tecnica senza capacità identificativa, e il registro attesta da quando il lotto non è più trattabile.
- **Limitazione della finalità e trasparenza.** Ogni consultazione degli eventi da parte di un auditor produce un evento on-chain con finalità e **ruolo** (mai l'identità della persona). Le finalità ammesse sono solo quelle dichiarate dall'amministratore, in coerenza con il registro dei trattamenti. Un accesso a un lotto già cancellato non viene nascosto: risulta con `afterErasure = true`.
- **Rete permissioned.** Besu con consenso QBFT e permissioning locale degli account: solo amministratore e publisher possono inviare transazioni. I nodi sono sotto il controllo del titolare, quindi non ci sono trasferimenti extra-UE dovuti alla replica dei blocchi.

### Sicurezza

- **Accesso riservato (Access Restriction).** Il backend scrive, l'amministratore gestisce ruoli e finalità ma non scrive lotti (separazione dei compiti). Ruoli gestiti da `AccessControl` di OpenZeppelin.
- **Lotti consecutivi e finestre crescenti.** Ogni lotto deve avere identificativo `nextBatchId` e una finestra successiva all'ultima e già chiusa: non si può saltare, ripetere o retrodatare un lotto.
- **Commitment unici e immutabili.** Un commitment si registra una sola volta e non si modifica. La cancellazione cambia solo lo stato e non si può annullare.
- **Controlli prima della scrittura (Guard Check).** Commitment, finalità e ruolo diversi da zero, finestra valida, lotto esistente.
- **Superficie ridotta.** Il contratto non riceve ether e non chiama altri contratti, quindi non è esposto a rientranza.

Limite da dichiarare: il registro garantisce l'integrità dei lotti **dopo** la registrazione. Gli eventi non ancora inclusi in un lotto registrato sono protetti solo dalla firma del gateway. Sulla rete di sviluppo il registro è controllato dal gruppo stesso.

## Comandi

Requisiti: Node.js 22 o successivo.

**Test sulla rete simulata di Hardhat:**

```bash
cd blockchain
npm ci
npm audit --omit=dev
npx hardhat test
```

Risultato atteso: `found 0 vulnerabilities` e `30 passing` (24 di `AuditAnchor`, 6 di `AdminLogAnchor`). La prima esecuzione dei test scarica il compilatore Solidity indicato in `hardhat.config.ts`.

**Installazione e collaudo su Besu**, con la rete avviata (README del backend, sezione "Prima configurazione"):

```bash
(set -a; . ../backend/.env; set +a; ANCHOR_WINDOW_SECONDS=60 npx hardhat run scripts/deploy-audit-anchor.ts --network besu)
```

`ANCHOR_WINDOW_SECONDS=60` fissa finestre da un minuto, adatte a sviluppo e demo; senza, la durata è di un'ora. Lo script stampa l'indirizzo del contratto, da aggiungere a `backend/.env` come `ANCHOR_ADDRESS=...`. Poi, **solo su un contratto appena installato e prima di avviare il backend** (vedi il README del backend):

```bash
(set -a; . ../backend/.env; set +a; npx hardhat run scripts/check-besu.ts --network besu)
```

Risultato atteso: quattro controlli `OK` e `Collaudo superato.` La sotto-shell fra parentesi carica URL e chiavi da `backend/.env` solo per quel comando, senza scriverle nella cronologia.

**Ancoraggio del registro degli amministratori (facoltativo):**

```bash
(set -a; . ../backend/.env; set +a; npx hardhat run scripts/deploy-admin-log-anchor.ts --network besu)
```

Lo script stampa la riga `ADMIN_LOG_ANCHOR_ADDRESS=...` da aggiungere a `backend/.env`. Da quel momento `npm run admin-log` ancora la testa del registro a ogni raccolta e `npm run admin-log -- --verify` la confronta con Besu. Senza questa riga tutto funziona come prima.

## Dipendenze e vulnerabilità note

Versioni di riferimento: Hardhat 3.22.0, Solidity 0.8.34, OpenZeppelin Contracts 5.6.1 (versione esatta).

Regola adottata, in linea con NIST SP 800-218 (SSDF), pratica RV.2:

- le dipendenze che entrano nel contratto distribuito devono avere **zero vulnerabilità note**: `npm audit --omit=dev` deve restituire `found 0 vulnerabilities`;
- le segnalazioni sugli strumenti di sviluppo sono ammesse solo se valutate e registrate nella tabella seguente;
- `npm audit` va ripetuto a ogni aggiornamento delle dipendenze; quando Hardhat adotta versioni corrette, si aggiorna e si rimuove la riga.

Valutazione del 18/11/2026: `npm audit` riporta 16 segnalazioni (13 alte, 3 moderate), tutte nelle dipendenze di sviluppo e riconducibili a tre avvisi.

| Pacchetto | Avviso | Gravità | Uso nel progetto | Valutazione |
|---|---|---|---|---|
| `zod` 3.25.76 | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5): esaurimento di memoria nella validazione di collezioni molto grandi | alta | Validazione di `hardhat.config.ts` da parte di Hardhat | Input scritto dal gruppo, solo sul PC di sviluppo. Effetto massimo: arresto dello strumento. La correzione richiede `zod` 4, non supportata da Hardhat 3: forzarla rischierebbe una validazione della configurazione silenziosamente errata. **Accettato.** |
| `glob` 13.x | [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4): attraversamento del filesystem dopo il timeout | moderata | Ricerca dei file di test da parte di Mocha | Pattern definiti dal gruppo, nessun input esterno. **Accettato.** |
| `minimatch` 10.x | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249): denial of service con pattern costruiti ad arte | moderata | Come sopra, tramite Mocha | Come sopra. **Accettato.** |

La correzione proposta da `npm audit fix --force` consiste nel tornare a Hardhat 2 e non è stata applicata.

Lo script di installazione di `esbuild` (dipendenza di sviluppo) non è autorizzato: compilazione e test funzionano senza.

## Configurazione

`hardhat.config.ts` deriva dal modello ufficiale. La rete `besu` legge URL e chiavi private con `configVariable`, cioè da variabili d'ambiente: **nessuna chiave è scritta nel file**. Il prezzo del gas è zero, come configurato nella genesis della rete privata. Non è configurata alcuna rete pubblica.

I file per assistenti IA generati da `hardhat --init` (`AGENTS.md`, `CLAUDE.md`, `.agents/`, `.claude/`) sono esclusi dal `.gitignore` di questa cartella: nel repository vale l'`AGENTS.md` del gruppo.
