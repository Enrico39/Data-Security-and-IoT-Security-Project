# Procedure organizzative

**Titolare:** Alfa Biotech S.r.l. (scenario fittizio, vedi [README](README.md))
**Versione:** bozza 0.1 — dicembre 2026
**Riferimento normativo:** artt. 24, 32, 33 e 34 GDPR; provvedimento del Garante del 27 novembre 2008 sugli amministratori di sistema

Le misure tecniche del varco servono solo se qualcuno le usa nel modo giusto e al momento giusto. Queste procedure stabiliscono chi fa cosa, quando e con quale comando. Le figure sono quelle del [registro dei trattamenti](01-registro-trattamenti.md#titolare-e-figure-coinvolte). Ogni procedura è riesaminata almeno una volta l'anno dal DPO, e comunque dopo ogni incidente.

| # | Procedura | Responsabile | Controlli dell'analisi del rischio |
|---|---|---|---|
| 1 | Gestione degli incidenti e delle violazioni dei dati | Auditor della sicurezza, con il DPO | A.16 |
| 2 | Gestione degli addetti e delle credenziali, richieste di accesso | Responsabile della biosicurezza, con il DPO | A.7, A.9, C.1–C.4 |
| 3 | Gestione degli utenti della dashboard | Amministratore di sistema, su richiesta del DPO | A.9 |
| 4 | Amministratori di sistema | Datore di lavoro, con il DPO | A.6, A.9, A.12 |
| 5 | Copie di sicurezza e ripristino | Amministratore di sistema; chiave privata custodita dal DPO | A.12, A.17 |

---

## 1. Gestione degli incidenti e delle violazioni dei dati

Un **incidente** è qualsiasi evento che mette a rischio la biosicurezza del laboratorio o la sicurezza dei dati del varco. È anche una **violazione dei dati personali** (art. 4, n. 12, GDPR) quando comporta la distruzione, la perdita, la modifica, la divulgazione o l'accesso non autorizzati ai dati degli addetti: per esempio la copia del registro, la perdita del database senza copie, la divulgazione dell'elenco che collega pseudonimi e persone.

### 1.1 Rilevazione

L'auditor esamina ogni giorno lavorativo queste fonti:

| Fonte | Che cosa segnala |
|---|---|
| Scheda **Allarmi** della dashboard | PIN errati ripetuti con lo stesso badge (`PIN_FAILURE_BURST`): possibile badge clonato |
| `npm run admin-log -- --verify` (settimanale, a cura dell'amministratore) | Registro degli amministratori alterato o troncato, anche contro le teste ancorate su Besu |
| `npm run backup -- --test-restore` (mensile) | Backup non decifrabile o dati che non corrispondono ai commitment su Besu |
| `npm run prove` su un evento | Evento del registro alterato rispetto al lotto ancorato |
| Segnalazioni | Addetti (badge smarrito, PIN forse osservato, porta lasciata aperta), inventario degli agenti biologici (ammanchi), amministratori (guasti, accessi sospetti) |

Chiunque noti un possibile incidente lo segnala subito all'auditor e al responsabile della biosicurezza.

### 1.2 Contenimento

Entro un'ora dalla segnalazione, secondo il caso:

| Situazione | Azione | Come |
|---|---|---|
| Badge smarrito, clonato o PIN osservato | Revoca immediata dell'addetto e nuovo badge con nuovo PIN | `npm run policy -- revoke <gateway> <pseudonimo>` e `python3 provision.py revoke --uid <UID>` su ogni gateway; procedura 2 |
| Indagine da preservare | Blocco di conservazione sugli eventi del periodo | Dashboard, "Conserva per indagine" o scheda Conservazioni, con motivazione |
| Token della dashboard divulgato | Revoca dell'utente | `npm run api-user -- --revoke <id>`; procedura 3 |
| Server o `.env` compromessi | Sostituzione delle chiavi esposte: chiave della CA e certificati, password MQTT e MongoDB, chiave publisher di Besu (revoca del ruolo su `AuditAnchor` e `AdminLogAnchor`), token della dashboard | README del backend e di `blockchain/` |
| Gateway o microSD sottratti | Revoca del certificato mTLS del gateway e rimozione della sua chiave di firma dal registro del backend; rigenerazione di chiave di firma e `K_pseud`, nuovo certificato e nuova registrazione del gateway | `bash scripts/pki-mtls.sh revoke <gateway>` e `config/gateways.json` (README del backend); README del gateway |
| Perdita del database | Ripristino dall'ultimo backup | Procedura 5 |

### 1.3 Indagine

L'auditor apre un'**indagine motivata** dalla dashboard, che registra chi la apre e perché e la notifica su Besu prima di mostrare gli pseudonimi completi. Il collegamento fra pseudonimo e persona si chiede al responsabile della biosicurezza solo per gli eventi necessari. Se serve ricostruire un'esposizione, il medico competente riceve solo gli accessi utili e li riporta nel registro degli esposti, che è un trattamento distinto.

### 1.4 Valutazione e notifica di una violazione

Il DPO valuta, insieme all'auditor, se l'incidente è una violazione dei dati personali e quale rischio comporta per gli addetti:

| Esito della valutazione | Obbligo |
|---|---|
| Violazione **improbabile che presenti un rischio** per gli addetti | Solo annotazione nel registro delle violazioni (art. 33, par. 5) |
| Violazione che presenta un **rischio** | Notifica al Garante **entro 72 ore** dal momento in cui il titolare ne è venuto a conoscenza, con i motivi dell'eventuale ritardo (art. 33) |
| Violazione che presenta un **rischio elevato** | Anche comunicazione agli addetti coinvolti, senza ingiustificato ritardo (art. 34). Non serve se i dati erano resi incomprensibili, per esempio cifrati, o se misure successive hanno eliminato il rischio elevato (art. 34, par. 3) |

Nella valutazione pesano le misure del varco: negli eventi ci sono solo pseudonimi, le copie di sicurezza sono cifrate e sulla blockchain non ci sono dati personali. La copia del solo registro degli accessi, senza l'elenco degli addetti, espone pseudonimi non ricollegabili da chi non ha anche `K_pseud` o l'elenco.

**Registro delle violazioni.** Il DPO tiene un registro di tutte le violazioni, anche di quelle non notificate, con: data della scoperta, descrizione, dati e addetti coinvolti, conseguenze, misure adottate, valutazione del rischio e decisione sulla notifica con la sua motivazione.

### 1.5 Chiusura

L'auditor chiude l'allarme dalla dashboard con una motivazione e, a indagine conclusa, revoca il blocco di conservazione, sempre con motivazione: i dati tornano alla cancellazione ordinaria. Il DPO verifica se l'incidente richiede di aggiornare le misure, la [DPIA](05-dpia.md) o queste procedure.

---

## 2. Gestione degli addetti e delle credenziali

### 2.1 Autorizzazione di un nuovo addetto

1. Il responsabile del laboratorio chiede per iscritto l'autorizzazione, indicando ruolo e turni.
2. Il responsabile della biosicurezza verifica che l'addetto abbia completato la formazione sul rischio biologico (art. 278 TUSL) e gli consegna l'[informativa](06-informativa.md), facendosene firmare la ricevuta.
3. Registra l'addetto su ogni gateway con `python3 provision.py add-operator --id <id> --uid <UID> --role <ruolo>`, senza indicare il PIN: il PIN di 6 cifre è **generato a caso dal sistema** e mostrato una sola volta: il responsabile lo comunica all'addetto di persona, senza scriverlo né inviarlo per e-mail.
4. Consegna il badge e annota nell'elenco degli addetti la corrispondenza fra identificativo, nome, matricola, badge e **pseudonimo**. Lo pseudonimo completo si legge sul gateway, dalla cartella `gateway/`:
   ```bash
   python3 -c "import sqlite3; print(sqlite3.connect('data/gateway.db').execute('SELECT subject FROM operators WHERE operator_id = ?', ('op-01',)).fetchone()[0])"
   ```
   Annotarlo nell'elenco serve a due cose: rispondere alle richieste di accesso (2.6) e attribuire gli eventi già registrati anche se il gateway, che non ha copie di sicurezza delle sue chiavi, andasse perso.
5. Se la policy del gateway è gestita dal backend, importa la policy del Pi nel backend con `npm run policy -- import-from-pi <gateway> <utente>@<IP_PI>` (README del backend). Senza questo passo l'addetto perde l'accesso al primo rinnovo della policy.

### 2.2 Revoca

L'autorizzazione si revoca **il giorno stesso** in cui l'addetto cessa il servizio, cambia mansione o viene sospeso, e subito in caso di badge smarrito o compromesso:

1. `npm run policy -- revoke <gateway> <pseudonimo>` sul backend, per ogni gateway gestito: la nuova policy firmata parte entro 10 secondi e raggiunge anche i gateway che si ricollegano dopo; un gateway che restasse isolato chiude comunque il varco alla scadenza della policy, al più tardi dopo 72 ore.
2. `python3 provision.py revoke --uid <UID>` su ogni gateway raggiungibile: il badge non apre più la porta subito, anche senza rete.
3. Ritiro del badge, se possibile.
4. Annotazione della data di revoca nell'elenco. **Il motivo della revoca non si scrive nel sistema né nell'elenco**: una sospensione decisa dal medico competente non deve diventare un dato sanitario visibile ad altri.

Lo sblocco dopo 10 PIN errati (`python3 provision.py unlock --id <id>`) avviene solo dopo aver verificato con l'addetto che gli errori siano suoi e non di qualcuno che ha usato il suo badge.

### 2.3 Riesame periodico

Ogni **tre mesi** il responsabile della biosicurezza confronta l'elenco degli autorizzati sul gateway con l'organico del laboratorio, revoca le autorizzazioni non più necessarie e verifica ruoli e turni. L'esito, anche senza modifiche, è annotato con data e firma.

### 2.4 Cancellazione

**12 mesi dopo la revoca** si cancellano dal gateway le credenziali dell'addetto (pseudonimo e verificatore del PIN) e dall'elenco la corrispondenza con la persona. A quel punto sono scaduti anche gli ultimi eventi del registro che potevano dover essere attribuiti. Fanno eccezione le credenziali coinvolte in un blocco di conservazione attivo. Il gateway del prototipo non ha ancora un comando di cancellazione: è nel piano d'azione della [DPIA](05-dpia.md).

### 2.5 Custodia dell'elenco

L'elenco cartaceo, o il file che lo sostituisce, è custodito dal responsabile della biosicurezza in un armadio chiuso a chiave, o cifrato se elettronico, e non si porta fuori dall'ufficio. Ne esiste una sola copia di lavoro.

### 2.6 Richieste di accesso dell'interessato

1. L'addetto chiede i propri dati al DPO, anche a voce; il DPO annota data e richiesta.
2. Il responsabile della biosicurezza comunica al DPO lo pseudonimo dell'addetto, dall'elenco.
3. Il DPO, collegato alla dashboard con il proprio utente, estrae gli eventi dalla scheda "Consultazioni" (modulo "Diritto di accesso dell'interessato"), con una motivazione che richiama la richiesta. L'estrazione è notificata su Besu con finalità `DIRITTO_ACCESSO` e annotata nel registro delle consultazioni.
4. Il DPO consegna il file all'addetto entro un mese dalla richiesta (art. 12, par. 3), insieme alle informazioni dell'[informativa](06-informativa.md), e cancella il file dal proprio computer.

---

## 3. Gestione degli utenti della dashboard

1. **Creazione.** Il DPO chiede per iscritto all'amministratore di creare l'utente, indicando persona e ruolo (`AUDITOR`, `BIOSICUREZZA`, `DPO`). Il ruolo decide che cosa la persona può fare (tabella dei permessi nel README del backend): si sceglie il ruolo con meno permessi che basta al suo compito. L'amministratore esegue `npm run api-user -- --add <id> --name "<nome>" --role <ruolo>` e consegna il token alla persona di persona. Il comando annota la creazione nel registro degli amministratori.
2. **Uso.** Il token è personale come una password: non si condivide, non si scrive in chiaro e si conserva in un gestore di password.
3. **Revoca.** Alla cessazione dell'incarico, o se il token è stato divulgato, il DPO chiede la revoca, che l'amministratore esegue subito con `npm run api-user -- --revoke <id>`. Per un nuovo token si crea un nuovo utente.
4. **Riesame.** Ogni sei mesi il DPO confronta `npm run api-user -- --list` con gli incarichi in essere e con le voci `api-user` del registro degli amministratori.

Il medico competente non ha un utente: riceve gli accessi utili da chi indaga (procedura 1.3).

---

## 4. Amministratori di sistema

Le misure seguono il provvedimento del Garante del 27 novembre 2008.

1. **Designazione individuale.** Il datore di lavoro designa per iscritto ogni amministratore, dopo averne valutato esperienza, capacità e affidabilità, con l'elenco degli ambiti affidati. L'elenco aggiornato degli amministratori è a disposizione del DPO e, su richiesta, degli addetti.
2. **Credenziali.** La password dell'account `root` di MongoDB e i segreti del `.env` sono noti solo agli amministratori designati, conservati in un gestore di password e cambiati alla cessazione di uno di loro. Il file `.env` ha permessi `0600`.
3. **Registro degli accessi.** La raccolta gira in continuo (`./start-backend.sh` o cron ogni 15 minuti). Ogni settimana un amministratore lancia `npm run admin-log -- --verify` e conserva l'esito; se la verifica fallisce, apre un incidente (procedura 1). Il registro si conserva 12 mesi.
4. **Verifica dell'operato.** Almeno **una volta l'anno** il DPO, o un incaricato diverso dagli amministratori, verifica che l'operato degli amministratori sia conforme alle misure: esamina il registro degli accessi, le creazioni e revoche di utenti e la corrispondenza fra accessi e interventi richiesti.
5. **Separazione dei compiti.** Gli amministratori gestiscono i sistemi ma non consultano il registro degli accessi dalla dashboard e non hanno un utente della dashboard.

---

## 5. Copie di sicurezza e ripristino

1. **Chiavi.** La coppia di chiavi di backup si genera una sola volta (`npm run backup -- --keygen`). La chiave privata si consegna al DPO su un supporto rimovibile e si cancella dal server; il DPO la custodisce in un luogo chiuso, separato dal server.
2. **Backup.** Ogni giorno (`npm run backup`, pianificato con cron). Il backup è cifrato e i backup più vecchi di 30 giorni si cancellano da soli. Una copia si porta su un supporto separato dal server.
3. **Prova di ripristino.** Ogni **mese** il DPO, con l'amministratore, esegue `npm run backup -- --test-restore <file> --key <chiave>` e annota l'esito. Se la prova fallisce, si apre un incidente (procedura 1).
4. **Ripristino reale.** Solo in un database vuoto (`npm run backup -- --restore`), dopo aver annotato il motivo. Gli eventi scaduti dopo la data del backup vengono ricancellati dal backend al primo giro di conservazione.

---

## Fonti

- Regolamento (UE) 2016/679 (GDPR), art. 4, n. 12; artt. 24, 32, 33, 34.
- Garante per la protezione dei dati personali, provvedimento del 27 novembre 2008, *Misure e accorgimenti prescritti ai titolari dei trattamenti effettuati con strumenti elettronici relativamente alle attribuzioni delle funzioni di amministratore di sistema*, e successive modifiche del 25 giugno 2009.
- European Data Protection Board, *Guidelines 9/2022 on personal data breach notification under GDPR* (riferimento, non norma).
- D.Lgs. 9 aprile 2008, n. 81 (TUSL), art. 278.
