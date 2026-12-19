# Formato degli eventi e interfaccia gateway ↔ backend

**Stato:** bozza da approvare (v0.4, allineata alle decisioni della riunione dell'11 novembre 2026, al terminale a due fattori, badge e PIN, adottato il 26 novembre 2026, e alle linee guida EDPB 02/2025 su blockchain e GDPR)
**Ambito:** definisce l'unico punto di contatto fra la parte IoT (Arduino, Raspberry Pi 1) e la parte Data Security (backend, blockchain, DApp). Tutto ciò che sta prima della pubblicazione MQTT è responsabilità del gateway; tutto ciò che sta dopo è responsabilità del backend.

**Componenti coinvolti** (da `architecture_guidelines.md`):

| Lato | Piattaforma | Ruolo in questo documento |
|---|---|---|
| Gateway | Raspberry Pi Zero W, servizio in Python, SQLite locale | Firma e pubblica gli eventi, conserva la coda offline, riceve la policy |
| Broker | Mosquitto sul PC, mTLS, ACL per topic | Trasporto |
| Backend | Node.js + Express, MQTT.js, MongoDB | Verifica, deduplica, archivia, conferma, forma i lotti |
| Registro | Contratto Solidity su rete Besu permissioned (QBFT) | Ancoraggio dei lotti, stato di conservazione, registro degli accessi, versioni di policy |

---

## 1. Principi

1. **Minimizzazione.** Un evento non contiene mai: PIN, UID del badge in chiaro, nome dell'operatore.
2. **Pseudonimizzazione.** L'operatore è identificato da uno pseudonimo calcolato con una funzione a chiave (§3). Solo il titolare del trattamento, che possiede la chiave e l'anagrafica dei badge, può ricondurlo a una persona.
3. **Firma alla fonte.** Ogni evento è firmato dal gateway nel momento in cui prende la decisione; la firma resta verificabile anche dopo il salvataggio nel database.
4. **Idempotenza.** Il backend deve poter ricevere lo stesso evento più volte (ritrasmissioni, coda offline) senza duplicarlo.
5. **Nulla di personale on-chain.** Sulla blockchain non vanno dati personali, pseudonimi né chiavi crittografiche, nemmeno sotto forma di hash diretto: solo commitment con valore casuale segreto (§8), indici di finestre temporali e stati. La rete è permissioned (Besu), sotto il controllo del titolare.

---

## 2. Struttura dell'evento

L'evento viaggia come JSON UTF-8, in una busta che separa il contenuto dalla firma:

```json
{
  "event": {
    "ctx": "unisa-ac/event/v1",
    "v": 1,
    "gateway_id": "gw-01",
    "terminal_id": "term-01",
    "seq": 1042,
    "ts": "2026-11-10T20:41:07.512Z",
    "type": "ACCESS_DENIED",
    "subject": "b3f1c9e0a7d4...e21f",
    "factors": { "badge": "ok", "pin": "ok" },
    "reason": "OUT_OF_SHIFT",
    "policy_version": 7,
    "policy_hash": "9c2e...41ab",
    "online": true
  },
  "sig": {
    "alg": "ES256",
    "kid": "gw-01-2026-01",
    "value": "MEUCIQ...base64"
  }
}
```

### Campi di `event`

| Campo | Tipo | Obbligatorio | Descrizione |
|---|---|---|---|
| `ctx` | stringa | sì | Contesto di protocollo, fisso: `unisa-ac/event/v1`. Essendo dentro i dati firmati, impedisce che una firma del gateway prodotta per un altro tipo di messaggio (per esempio una conferma o un documento di policy) venga riusata come firma di un evento. |
| `v` | intero | sì | Versione di questo schema. Oggi `1`. |
| `gateway_id` | stringa | sì | Identificativo del Raspberry Pi che decide. Deve coincidere con il topic MQTT (§5) e con il CN del certificato mTLS. |
| `terminal_id` | stringa | sì | Terminale Arduino da cui proviene il tentativo. |
| `seq` | intero ≥ 1 | sì | Numero progressivo **per gateway**, strettamente crescente, **persistito in SQLite sul Pi** (non si azzera al riavvio). Il primo evento di un gateway ha `seq` = 1. Insieme a `gateway_id` identifica l'evento in modo univoco: l'ID evento è la coppia `(gateway_id, seq)`. |
| `ts` | stringa | sì | Istante della decisione, RFC 3339 in UTC con millisecondi. |
| `type` | enum | sì | Vedi §2.1. |
| `subject` | stringa esadecimale | sì per gli eventi di accesso | Pseudonimo dell'operatore (§3). Assente solo negli eventi di sistema. Se il badge non è registrato si usa lo pseudonimo calcolato sull'UID letto, così i tentativi ripetuti con un badge sconosciuto restano correlabili senza esporre l'UID. |
| `factors` | oggetto | sì per gli eventi di accesso | Esattamente due campi, `badge` e `pin`, ciascuno con esito `ok`, `fail` o `skipped` (non richiesto perché un fattore precedente è fallito o la sessione si è chiusa prima). |
| `reason` | enum | sì se `ACCESS_DENIED` | Vedi §2.2. |
| `policy_version` | intero | sì | Versione della policy applicata nella decisione. |
| `policy_hash` | stringa esadecimale | sì | SHA-256 del documento di policy applicato (§6). Permette all'auditor di verificare on-chain che la policy usata fosse quella registrata. |
| `online` | booleano | sì | `false` se la decisione è stata presa mentre il gateway era disconnesso dal broker. |

### 2.1 Tipi di evento

| `type` | Quando |
|---|---|
| `ACCESS_GRANTED` | Tutti i fattori verificati e policy soddisfatta: LED verde. |
| `ACCESS_DENIED` | Un fattore fallito o policy non soddisfatta: LED rosso. |
| `SIMULATED_UNLOCK_ENDED` | Fine della finestra di sblocco simulato (5 s). |
| `GATEWAY_STARTED` | Avvio del gateway (utile a rilevare riavvii anomali). |
| `POLICY_APPLIED` | Il gateway ha installato una nuova versione della policy. |

### 2.2 Motivi di diniego (`reason`)

`BADGE_UNKNOWN`, `BADGE_REVOKED`, `PIN_WRONG`, `PIN_LOCKED`, `OUT_OF_SHIFT`, `ROLE_NOT_ALLOWED`, `POLICY_EXPIRED`, `TIMEOUT`, `CANCELLED` (l'utente ha annullato con `*`).

`PIN_LOCKED` indica che l'operatore è nel periodo di blocco temporaneo o in blocco definitivo dopo troppi PIN errati consecutivi (sblocco amministrativo al 10° errore), secondo la [politica dei tentativi del gateway](../gateway/README.md#caratteristiche-di-sicurezza-implementate), persistita in SQLite. In questo caso il PIN non viene chiesto e `factors.pin` vale `skipped`.

### 2.3 Esiti dei fattori per caso

| Caso | `badge` | `pin` | `type` / `reason` |
|---|---|---|---|
| Badge e PIN corretti, policy soddisfatta | `ok` | `ok` | `ACCESS_GRANTED` |
| Badge e PIN corretti, fuori turno o ruolo non ammesso | `ok` | `ok` | `ACCESS_DENIED` / `OUT_OF_SHIFT`, `ROLE_NOT_ALLOWED` |
| Badge non registrato o revocato | `fail` | `skipped` | `ACCESS_DENIED` / `BADGE_UNKNOWN`, `BADGE_REVOKED` |
| Operatore in blocco tentativi | `ok` | `skipped` | `ACCESS_DENIED` / `PIN_LOCKED` |
| PIN errato | `ok` | `fail` | `ACCESS_DENIED` / `PIN_WRONG` |
| Annullamento o tempo scaduto prima della verifica del PIN | `ok` | `skipped` | `ACCESS_DENIED` / `CANCELLED`, `TIMEOUT` |
| Policy scaduta | `ok` | `skipped` | `ACCESS_DENIED` / `POLICY_EXPIRED` |

Il backend controlla la struttura di `factors`, non la coerenza fra fattori e motivo: la tabella descrive ciò che il gateway deve produrre.

### 2.4 Estensione futura: fattore biometrico

Il sensore d'impronta è stato escluso dal prototipo perché non funzionava in modo affidabile. Lo schema resta predisposto a reintrodurlo come terzo fattore. In quel caso:

1. `v` passa a `2` e `factors` acquista il campo `bio`, con gli stessi tre esiti;
2. si aggiunge il motivo `BIO_MISMATCH`;
3. il backend accetta entrambe le versioni durante la transizione, ciascuna con il proprio insieme di fattori;
4. l'evento continua a non contenere template né immagini dell'impronta, che restano nel sensore;
5. la valutazione privacy va rifatta: le impronte usate per identificare una persona sono dati biometrici, categoria particolare ai sensi dell'art. 9 GDPR, e richiedono una base giuridica specifica e una DPIA.

Finché il fattore non esiste, il backend rifiuta qualunque evento che contenga `bio`.

---

## 3. Pseudonimo dell'operatore

```
subject = hex( HMAC-SHA256( K_pseud, badge_uid ) )
```

- `K_pseud` è una chiave di 32 byte generata dal titolare, installata sul gateway in fase di provisioning e conservata dal backend. Non compare mai negli eventi né nei log.
- Senza `K_pseud`, lo pseudonimo non è invertibile né calcolabile a partire da un UID: questo distingue la pseudonimizzazione a chiave da un semplice hash dell'UID, che sarebbe ricalcolabile da chiunque conosca o enumeri gli UID.
- La corrispondenza pseudonimo → persona è tenuta solo nell'anagrafica del titolare, separata dal registro degli eventi.

---

## 4. Firma

- **Algoritmo:** ECDSA su curva P-256 con SHA-256 (`ES256`).
- **Dati firmati:** la forma canonica di `event` secondo **JSON Canonicalization Scheme ([RFC 8785](https://www.rfc-editor.org/rfc/rfc8785))**, codificata in UTF-8. Si firma il solo oggetto `event`, mai la busta.
- **Codifica della firma:** **DER** (sequenza ASN.1 di `r` e `s`, 70–72 byte), poi base64 standard. DER è il formato predefinito sia della libreria `cryptography` in Python sia del modulo `crypto` di Node.js, come previsto dalla prima prova di firma nelle linee guida.
- **`kid`:** identifica la chiave pubblica del gateway. Il backend mantiene l'elenco `kid → chiave pubblica`; una rotazione di chiave introduce un nuovo `kid` senza invalidare gli eventi già firmati.

La canonicalizzazione è necessaria perché due serializzazioni JSON dello stesso oggetto (ordine dei campi, spazi) produrrebbero firme diverse. Per restare dentro il sottoinsieme in cui RFC 8785 è banale da rispettare, gli eventi contengono solo stringhe, interi, booleani e oggetti: **nessun numero decimale**.

### 4.1 Librerie

| Lato | Canonicalizzazione | Firma / verifica |
|---|---|---|
| Pi (Python) | [`rfc8785`](https://pypi.org/project/rfc8785/) | `cryptography`: `private_key.sign(data, ec.ECDSA(hashes.SHA256()))` |
| Backend (Node.js) | [`canonicalize`](https://www.npmjs.com/package/canonicalize) | `crypto.verify('sha256', data, { key, dsaEncoding: 'der' }, signature)` |

Versioni fissate dopo la prova di interoperabilità in `tests/signature_interop/`: `cryptography` 50.0.2 e `rfc8785` 0.1.4 sul Pi, `canonicalize` 5.1.0 sul backend.

### 4.2 Vettori di prova

Il gruppo mantiene in `docs/test-vectors/` alcuni eventi di esempio con chiave pubblica, forma canonica attesa e firma, prodotti dal Pi. Il backend li usa nei test automatici. Devono comprendere almeno: un evento valido, lo stesso evento con un campo alterato (firma da rifiutare), una firma di un'altra chiave, una firma malformata.

---

## 5. Trasporto MQTT

| Topic | Chi pubblica | Chi sottoscrive | QoS | Retain |
|---|---|---|---|---|
| `ac/v1/{gateway_id}/events` | gateway | backend | 1 | no |
| `ac/v1/{gateway_id}/ack` | backend | gateway | 1 | sì |
| `ac/v1/{gateway_id}/policy` | backend | gateway | 1 | sì |

- **ACL del broker:** ogni gateway può pubblicare solo su `ac/v1/{proprio id}/events` e sottoscrivere solo i propri `ack` e `policy`. Il backend ha un account distinto.
- **Canale:** TLS 1.3 con autenticazione mutua; il CN del certificato del gateway coincide con `gateway_id`.

### 5.1 Conferma e coda offline

Il PUBACK di MQTT conferma solo che il **broker** ha ricevuto il messaggio, non che il backend lo abbia verificato e salvato. Per questo:

1. il gateway conserva ogni evento nella propria coda locale persistente fino a conferma;
2. dopo averlo verificato e salvato, il backend pubblica su `ack` il messaggio `{"acked_up_to": <seq>}`, cioè il numero progressivo più alto fino al quale ha ricevuto **tutti** gli eventi senza buchi;
3. il gateway cancella dalla coda gli eventi con `seq ≤ acked_up_to`;
4. alla riconnessione il gateway ritrasmette, in ordine di `seq`, tutto ciò che è ancora in coda.

---

## 6. Policy e revoche (backend → gateway)

La policy è un documento JSON firmato dal backend con una chiave dedicata (`ES256`, stessa codifica del §4) e pubblicato come messaggio retained su `ac/v1/{gateway_id}/policy`:

```json
{
  "policy": {
    "version": 7,
    "issued_at": "2026-11-10T08:00:00Z",
    "expires_at": "2026-11-11T08:00:00Z",
    "subjects": {
      "b3f1c9e0a7d4...e21f": { "role": "technician", "active": true }
    },
    "rules": [
      { "role": "technician", "terminal_id": "term-01",
        "shifts": [ { "days": [1,2,3,4,5], "from": "08:00", "to": "16:00" } ] }
    ]
  },
  "sig": { "alg": "ES256", "kid": "policy-2026-01", "value": "..." }
}
```

- **Revoca:** si imposta `active: false` (oppure si rimuove lo pseudonimo) e si emette una nuova versione. Ogni revoca incrementa `version`.
- **Scadenza:** oltre `expires_at` il gateway nega tutti gli accessi con `POLICY_EXPIRED`. È questo che limita per quanto tempo un gateway disconnesso può continuare ad applicare una policy vecchia, ignorando revoche avvenute nel frattempo.
- **Verifica sul gateway:** firma valida, `version` maggiore di quella installata, `expires_at` nel futuro. Altrimenti il documento viene scartato.
- **Tracciabilità:** quando installa una nuova versione, il gateway emette l'evento firmato `POLICY_APPLIED`, e ogni evento riporta `policy_version` e `policy_hash` della policy in vigore. Gli eventi finiscono nei lotti ancorati (§8), quindi la versione applicata a ogni accesso resta verificabile senza un contratto dedicato. Il gateway non parla con la blockchain e sulla catena non finisce la policy, che contiene pseudonimi.
- **Gestione e rinnovo:** la fonte della policy di un gateway è il file del backend `infra/policy/gateways/<gateway_id>.json`, modificato con `npm run policy` (README del backend). Il backend la pubblica all'avvio, entro 10 secondi da ogni modifica e ogni 6 ore, con validità di 72 ore: finché il gateway è collegato non scade, se resta isolato il varco si chiude al più tardi dopo 72 ore. `version` è l'istante di emissione in secondi, sempre maggiore delle versioni locali create da `provision.py`. Badge e PIN si registrano sul Pi e i nuovi pseudonimi si importano nel backend.
- **Pubblicazione manuale:** `npm run publish-policy -- <gateway_id> <policy.json>` resta per i gateway senza file nel backend.

---

## 7. Validazione lato backend

Per ogni evento ricevuto, nell'ordine:

1. **Schema:** campi obbligatori presenti e dei tipi previsti; `v` supportata.
2. **Mittente:** `gateway_id` nell'evento uguale a quello del topic.
3. **Firma:** `kid` noto e associato a quel `gateway_id`; firma valida sulla forma canonica.
4. **Duplicati:** se `(gateway_id, seq)` è già presente con lo stesso contenuto, si scarta senza errore e si riconferma l'ack; se è presente con contenuto **diverso**, è un'anomalia grave da segnalare. Se `seq` è già stato confermato ma l'evento non è più presente, perché cancellato alla scadenza della conservazione (§8.4), una nuova copia è un **replay**: si rifiuta e si riconferma l'ack.
5. **Buchi:** se `seq` salta dei valori, l'evento si accetta ma il buco viene segnalato finché non arrivano i mancanti.
6. **Tempo:** `ts` non può essere nel futuro oltre una tolleranza (es. 2 minuti). Gli eventi `online: false` possono essere vecchi.
7. **Policy:** `(policy_version, policy_hash)` deve corrispondere a una versione emessa. Controllo non ancora attivo (vedi i limiti noti in `backend/README.md`): i due campi restano comunque nell'evento firmato e ancorato, quindi la verifica si può fare a posteriori.

Gli eventi che superano i controlli vengono salvati integralmente (busta compresa) in MongoDB e accodati al lotto corrente. La collezione degli eventi ha un **indice univoco** su `(event.gateway_id, event.seq)`: un inserimento duplicato fallisce a livello di database, e il backend lo tratta come il caso 4 dei controlli. Per ogni evento il backend registra separatamente tre istanti: **ricezione**, **verifica** e **ancoraggio confermato** (transazione inclusa in un blocco). Finché l'ancoraggio non è confermato, l'evento è protetto solo dalla firma del gateway: questa finestra va dichiarata nella documentazione.

---

## 8. Lotti e ancoraggio on-chain

Il contratto è `AuditAnchor` (`blockchain/contracts/AuditAnchor.sol`), installato su una rete Besu permissioned con consenso QBFT. Lo schema segue il modello "dati off-chain, prove on-chain" delle linee guida EDPB 02/2025 su blockchain e GDPR.

### 8.1 Finestre temporali

- Il backend raggruppa gli eventi per **finestre di durata fissa** (`windowSeconds`, predefinita un'ora), numerate con `windowId = floor(t / windowSeconds)`.
- La finestra di un evento dipende dall'istante di **ricezione** nel backend, non da `ts`: un evento offline arrivato in ritardo entra nella finestra in cui arriva.
- Il backend registra un lotto per **ogni** finestra chiusa, anche senza eventi. In questo modo sulla catena non compare nemmeno se, in una certa ora, qualcuno è passato dal varco.
- Il contratto accetta solo finestre già chiuse e successive all'ultima registrata. Una finestra può mancare solo se il backend era spento.

### 8.2 Albero di Merkle e commitment

Con gli eventi del lotto, in ordine di `(gateway_id, seq)`, il backend costruisce un albero di Merkle con separazione di dominio come in RFC 6962:

- foglia: `SHA-256(0x00 || canonical(busta))`;
- nodo interno: `SHA-256(0x01 || sinistro || destro)`;
- albero vuoto: `SHA-256("")`.

Poi genera un **nonce** casuale di 32 byte, lo conserva solo nel proprio database (mai on-chain, mai nei log) e calcola:

```
commitment = SHA-256( 0x02 || nonce || radice || conteggio (uint32, big-endian) || windowId (uint64, big-endian) )
```

Sulla catena vanno solo `commitment` e `windowId`. Il byte `0x02` separa il commitment da foglie e nodi. Il conteggio degli eventi è dentro il commitment, quindi non compare in chiaro.

Senza il nonce il commitment non si può ricollegare agli eventi, nemmeno da chi ne possiede una copia. È il "commitment" (impronta con un valore segreto) indicato dalle stesse linee guida come tecnica per non scrivere dati personali sulla catena.

### 8.3 Verifica

- **Lotto intero:** chi dispone di eventi e nonce, cioè il titolare o l'auditor autorizzato, ricalcola radice e commitment e li confronta con `getBatch(batchId)`.
- **Singolo evento:** il backend fornisce la **prova di inclusione** (gli hash fratelli lungo il cammino) insieme a nonce, conteggio e finestra. Chi la riceve ricalcola il commitment senza vedere gli altri eventi del lotto. La sola prova di Merkle non fissa il numero di eventi del lotto: lo fissa il commitment, che lo contiene. Implementazione in `backend/src/anchor/proof.js`, dimostrazione con `npm run prove` (README del backend).

### 8.4 Conservazione e cancellazione

Allo scadere del periodo di conservazione (`RETENTION_SECONDS`: 12 mesi in esercizio, come motivato nel registro dei trattamenti; 5 minuti nella demo), il backend cancella gli eventi del lotto **e il nonce**, poi chiama `eraseBatch(batchId)`. L'ordine è vincolante: il registro non deve mai dichiarare cancellato un lotto i cui dati esistono ancora. Implementazione in `backend/src/anchor/retention.js`. Il commitment resta sulla catena come traccia tecnica, ormai priva di capacità identificativa. Il registro attesta da quale momento il lotto non è più trattabile.

Unica eccezione: i lotti coperti da un blocco di conservazione attivo, creato con motivazione dalla dashboard per un'indagine su un incidente, restano finché il blocco non è revocato (art. 17, par. 3, lett. e, GDPR).

### 8.5 Registro degli accessi

Quando un auditor consulta dalla dashboard i dati di un lotto, il backend chiama `notifyAccess(batchId, purpose, actorRole)` (`backend/src/api.js`):

- **indagine su un allarme:** è l'unico modo per vedere lo pseudonimo completo; si notifica ogni lotto che contiene eventi dell'allarme, **prima** di restituire i dati;
- **verifica della prova di inclusione** di un evento: si notifica il lotto dell'evento.

Gli elenchi della dashboard mostrano solo uno pseudonimo abbreviato (primi 8 e ultimi 4 caratteri) e non sono notificati: servono a orientarsi, non a ricondurre gli eventi a una persona.

- `purpose` deve essere fra le finalità ammesse dall'amministratore del contratto (`AUDIT_SICUREZZA` per le indagini, `DIRITTO_ACCESSO` per le risposte al diritto di accesso dell'interessato);
- `actorRole` è un ruolo (`AUDITOR`, `DPO`), mai l'identità della persona.

La motivazione scritta dall'auditor è testo libero e potrebbe contenere dati personali: resta fuori dalla catena, nel registro delle consultazioni del backend (collezione `consultations`), insieme ai lotti e ai blocchi della notifica.

Un accesso a un lotto già cancellato non viene rifiutato ma registrato con `afterErasure = true`, così l'anomalia resta visibile.

---

## 9. Decisioni e punti aperti

Decisi: servizio del gateway in Python, backend Node.js + Express con MongoDB, MQTT con mTLS e QoS 1, conferma applicativa e deduplicazione per ID, firma in DER.

1. **Chiavi sul Pi:** chiave di firma ECDSA e `K_pseud` su file con permessi `0600`, senza copie di sicurezza. Il limite è dichiarato nel modello delle minacce (M-04) e nella DPIA; il secure element (es. ATECC608) è un'evoluzione.
2. **Registrazione:** badge e PIN (verificatore Argon2id) si registrano solo sul Pi con `provision.py`; il backend conosce pseudonimi e ruoli, non UID e PIN.
3. **Parametri:** finestre di un'ora in esercizio e 60 secondi in demo (§8.1); conservazione di 12 mesi (§8.4); tolleranza di 2 minuti sull'orario degli eventi (§7); policy valida 72 ore e rinnovata dal backend ogni 6 ore (§6).
4. **Prestazioni sul Pi Zero W:** misurate sull'hardware reale, vedi `gateway/README.md`.

Restano aperti:

1. **Più terminali:** uno o più terminali per gateway nella demo?
2. **Challenge del badge fallita:** il terminale segnala `BADGE_FAIL` senza un UID affidabile, quindi non c'è uno pseudonimo da registrare. Serve un evento di sistema (per esempio `BADGE_REJECTED`, senza `subject`) per contare i tentativi con carte incompatibili o clonate male?
