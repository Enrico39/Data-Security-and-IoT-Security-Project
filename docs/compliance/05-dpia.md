# Valutazione d'impatto sulla protezione dei dati (DPIA)

**Titolare:** Alfa Biotech S.r.l. (scenario fittizio, vedi [README](README.md))
**Versione:** bozza 0.1 — dicembre 2026
**Riferimento normativo:** artt. 35 e 36 GDPR; provvedimento del Garante n. 467 dell'11 ottobre 2018; linee guida WP248 rev. 01
**Metodo:** ciclo di gestione del rischio della Lezione 10 (identificazione, analisi, valutazione, trattamento, monitoraggio) con la struttura in quattro parti dello strumento PIA della CNIL (contesto, principi fondamentali, rischi, validazione), usato come riferimento e non come norma.

Questa valutazione riguarda i trattamenti T1, T2 e T3 del [registro](01-registro-trattamenti.md). Raccoglie i documenti del pacchetto e ne trae le conclusioni: dove un tema è già trattato altrove, qui si riporta l'esito e si rimanda al documento.

---

## 0. Perché serve una DPIA

La DPIA è obbligatoria, per tre motivi, analizzati nelle [basi giuridiche](02-basi-giuridiche.md#5-valutazione-dimpatto):

- l'elenco del Garante (provvedimento n. 467/2018, punto 5) include i trattamenti nel rapporto di lavoro con sistemi tecnologici da cui deriva la possibilità di un controllo a distanza dei dipendenti;
- il trattamento soddisfa tre criteri delle linee guida WP248: monitoraggio sistematico (3), interessati vulnerabili, cioè i dipendenti (7), uso innovativo di tecnologie, cioè blockchain e firma degli eventi su dispositivi IoT (8);
- gli eventi riguardano l'ingresso in un laboratorio di contenimento e possono servire a ricostruire esposizioni ad agenti biologici: dati contigui a quelli sanitari.

**Chi partecipa.** Il titolare redige la DPIA con il parere del DPO (art. 35, par. 2). Il responsabile della biosicurezza e l'auditor della sicurezza contribuiscono alla descrizione del contesto e delle misure. Il titolare raccoglie l'opinione degli addetti tramite il rappresentante dei lavoratori per la sicurezza (art. 35, par. 9), presentandogli la bozza e l'[informativa](06-informativa.md).

---

## 1. Contesto

### 1.1 Panoramica

| Voce | Contenuto | Documento |
|---|---|---|
| Trattamento | Varco a due fattori (badge e PIN) sull'unica porta di un laboratorio di livello di contenimento 3, con registro degli accessi firmato e ancorato su una blockchain permissioned | [README](README.md) |
| Finalità | T1: far entrare solo gli addetti autorizzati. T2: biosicurezza, ricostruzione delle esposizioni, rilevazione di anomalie, dimostrazione dell'integrità del registro. T3: gestione dell'elenco degli addetti e delle credenziali | [Registro](01-registro-trattamenti.md) |
| Interessati | Ricercatori e tecnici dipendenti addetti al laboratorio | [Registro](01-registro-trattamenti.md) |
| Basi giuridiche | T1 e T3: obbligo legale (art. 275 e Allegato XLVII TUSL). T2: legittimo interesse, con test di bilanciamento superato | [Basi giuridiche](02-basi-giuridiche.md) |
| Titolare e figure | Titolare, DPO, responsabile della biosicurezza, medico competente, auditor, amministratori di sistema; nessun responsabile esterno | [Registro](01-registro-trattamenti.md#titolare-e-figure-coinvolte) |

### 1.2 Dati, ciclo di vita e supporti

| Fase | Dati | Dove | Per quanto |
|---|---|---|---|
| Raccolta | UID del badge, PIN | Terminale e gateway presso la porta | Solo in memoria durante l'ingresso |
| Decisione | Pseudonimo HMAC, verificatore Argon2id del PIN, ruolo, turni, stato di blocco | Gateway (SQLite) | Per la durata dell'autorizzazione |
| Registrazione | Evento firmato: pseudonimo, esito, motivo, istante, varco | Coda del gateway, broker MQTT, backend, MongoDB | 12 mesi, poi cancellazione automatica di eventi e nonce |
| Prova d'integrità | Commitment dei lotti e delle teste del registro degli amministratori, finalità e ruolo delle consultazioni | Rete Besu del titolare, in Italia | Permanente, ma non ricollegabile dopo la cancellazione del nonce |
| Consultazione | Pseudonimo completo solo con indagine motivata | Dashboard, registro delle consultazioni | 12 mesi |
| Collegamento alla persona | Nome, matricola, badge | Elenco del responsabile della biosicurezza | Fino a 12 mesi dopo la revoca |
| Copie di sicurezza | Database e segreti del backend, cifrati | Server e supporto separato | 30 giorni |

I beni da proteggere (accesso al laboratorio, integrità del registro, riservatezza dei dati degli addetti, chiavi e segreti, disponibilità del varco) sono descritti nel [modello delle minacce](04-modello-minacce.md#1-beni-da-proteggere).

---

## 2. Principi fondamentali

Per ogni principio si indica l'esito, come nello strumento della CNIL: **accettabile** se le misure sono sufficienti, **migliorabile** se serve un'azione del piano (sezione 4.2).

### 2.1 Proporzionalità e necessità

| Principio | Misure | Esito |
|---|---|---|
| Finalità determinate, esplicite e legittime | Finalità elencate nel registro; escluse in modo esplicito la rilevazione delle presenze, la valutazione della prestazione e gli usi disciplinari non legati a un incidente | Accettabile |
| Base giuridica | Obbligo legale per T1 e T3; legittimo interesse per T2, con test in tre fasi | Accettabile |
| Minimizzazione | Solo pseudonimi negli eventi; niente nomi, UID, PIN, dati biometrici o sanitari; motivo delle revoche non registrato; pseudonimi abbreviati negli elenchi della dashboard | Accettabile |
| Esattezza | Eventi firmati dal gateway e verificati dal backend; duplicati e ripetizioni rifiutati; prova di inclusione per il singolo evento | Accettabile |
| Limitazione della conservazione | 12 mesi motivati dal ciclo d'inventario e dalla latenza delle infezioni; cancellazione automatica con crypto-shredding del nonce; eccezione documentata con blocchi di conservazione; backup al massimo 30 giorni | Migliorabile: le credenziali degli addetti revocati non si cancellano ancora in automatico dopo 12 mesi |

### 2.2 Diritti degli interessati

| Diritto | Misure | Esito |
|---|---|---|
| Informazione (artt. 12–13) | [Informativa](06-informativa.md) consegnata prima del rilascio del badge e illustrata nella formazione sul rischio biologico | Accettabile |
| Accesso (art. 15) | Richiesta al DPO, che estrae dalla dashboard tutti gli eventi conservati dell'addetto; operazione riservata al DPO, notificata su Besu con finalità `DIRITTO_ACCESSO` e annotata nel registro delle consultazioni ([procedura 2.6](07-procedure.md#26-richieste-di-accesso-dellinteressato)) | Accettabile |
| Rettifica (art. 16) | Ruolo e turni si correggono sul gateway; gli eventi firmati non si modificano, ma si annota una rettifica | Accettabile |
| Cancellazione e limitazione (artt. 17–18) | Cancellazione automatica a 12 mesi; blocchi di conservazione per le limitazioni durante un'indagine | Accettabile |
| Opposizione (art. 21) | Valutazione caso per caso per T2 (vedi [basi giuridiche](02-basi-giuridiche.md#diritto-di-opposizione)) | Accettabile |
| Portabilità (art. 20) | Non applicabile: nessun trattamento si basa su consenso o contratto | — |
| Responsabili del trattamento | Nessuno | — |
| Trasferimenti extra-UE | Nessuno; nodi Besu del titolare in Italia, senza dati personali sulla catena | Accettabile |

---

## 3. Rischi

### 3.1 Metodo

Lo strumento della CNIL considera tre eventi temuti per gli interessati: **accesso illegittimo** ai dati, **modifica indesiderata**, **scomparsa** dei dati. Per ognuno si valutano gravità e verosimiglianza su quattro livelli: Trascurabile, Limitata, Importante, Massima.

I giudizi si appoggiano alle analisi già svolte, che calcolano il rischio **prima e dopo** le misure del piano di trattamento (sezione 4.2):

- il [metodo classico](rischio/risultati-classico.md), per trattamento, sui controlli ISO/IEC 27001;
- il [metodo fuzzy](rischio/risultati-fuzzy.md), per minaccia, sulle 18 minacce del [modello delle minacce](04-modello-minacce.md).

I numeri sono generati dagli script della cartella [`rischio/`](rischio/README.md) e non sono riportati qui, per non doverli tenere allineati a mano. Dove i due metodi divergono, si adotta il giudizio più prudente fra metodo classico, metodo fuzzy e valutazione qualitativa del modello delle minacce, come indicato nel [limite del metodo fuzzy](rischio/README.md#limite-del-metodo-fuzzy-per-un-varco-fisico).

**Fonti di rischio** ([modello delle minacce](04-modello-minacce.md#2-attaccanti)): estranei davanti alla porta (A1), addetti malintenzionati (A2), ex addetti con autorizzazione revocata (A3), amministratori di sistema infedeli (A4), chi usa la dashboard in modo improprio (A5), attaccanti sulla rete locale (A6), oltre a guasti ed errori.

### 3.2 Accesso illegittimo ai dati

| Voce | Contenuto |
|---|---|
| Impatti sugli addetti | Si saprebbe quando una persona è entrata nel laboratorio e, dopo un incidente, chi può essere stato esposto: senso di sorveglianza, uso improprio per controllare presenze o comportamenti, inferenze sullo stato di salute |
| Minacce principali | M-04 furto della microSD del gateway (chiavi e `K_pseud`), M-10 consultazione impropria dalla dashboard, M-11 re-identificazione dalla blockchain, M-12 amministratore infedele, M-18 chiave publisher di Besu |
| Misure | Pseudonimizzazione HMAC; pseudonimi abbreviati e indagine motivata notificata su Besu; token personali con revoca immediata; registro degli amministratori ancorato su Besu; commitment con nonce e crypto-shredding; servizi solo in locale e mTLS; backup cifrati con chiave privata fuori dal server; [procedure 3 e 4](07-procedure.md) |
| Gravità | **Importante** prima e dopo: le misure non cambiano le conseguenze per un addetto se l'elenco che collega pseudonimi e persone fosse divulgato |
| Verosimiglianza | **Limitata** prima e dopo. Il piano rende le consultazioni improprie e gli abusi degli amministratori attribuibili e rilevabili (M-10, M-12), ma la minaccia dominante resta fisica: il furto della microSD del gateway (M-04), che il piano non tocca |

### 3.3 Modifica indesiderata dei dati

| Voce | Contenuto |
|---|---|
| Impatti sugli addetti | Un ingresso attribuito alla persona sbagliata: un addetto coinvolto in un'indagine per un ammanco, o escluso dalla ricostruzione di un'esposizione che lo riguarda |
| Minacce principali | M-06 gateway falso, M-07 alterazione degli eventi nel database, M-08 ripetizione di eventi, M-09 condivisione di badge e PIN fra colleghi, M-12 amministratore infedele, M-18 chiave publisher |
| Misure | Firma ECDSA degli eventi e verifica nel backend; rifiuto di duplicati e ripetizioni; ancoraggio dei lotti con prova di inclusione; mTLS e ACL sul broker; registro degli amministratori ancorato; informativa e formazione contro la condivisione delle credenziali |
| Gravità | **Importante** prima e dopo |
| Verosimiglianza | **Limitata** prima e dopo. Le alterazioni tecniche sono rilevate dalle firme e dall'ancoraggio; resta la condivisione volontaria di badge e PIN (M-09), che nessuna misura tecnica del varco può impedire |

### 3.4 Scomparsa dei dati

| Voce | Contenuto |
|---|---|
| Impatti sugli addetti | Senza il registro non si ricostruisce chi era presente durante un incidente: un addetto esposto potrebbe non essere individuato in tempo dal medico competente, o non poter dimostrare dove si trovava |
| Minacce principali | M-16 indisponibilità di rete o servizi, M-17 perdita del database, M-12 cancellazione da parte di un amministratore |
| Misure | Funzionamento offline del varco con coda persistente; ripresa automatica dell'ancoraggio; **backup cifrati giornalieri con prova mensile di ripristino verificata contro i commitment su Besu**; ripristino solo in un database vuoto; [procedura 5](07-procedure.md#5-copie-di-sicurezza-e-ripristino) |
| Gravità | **Importante** prima del piano, perché un registro perso non si recuperava. **Limitata** dopo: si perdono al più gli eventi successivi all'ultimo backup |
| Verosimiglianza | **Limitata** prima e dopo: guasti ed errori restano possibili, con un solo database e un solo nodo Besu |

### 3.5 Rischi per la biosicurezza

Le minacce che portano una persona non autorizzata dentro il laboratorio (M-01, M-02, M-03, M-13, M-14, M-15) non sono eventi temuti per i dati degli addetti, ma sono la ragione per cui il varco esiste. Sono valutate nel [modello delle minacce](04-modello-minacce.md) e nel metodo fuzzy; per la loro natura fisica, il metodo fuzzy le sottostima e si adotta il giudizio qualitativo del modello delle minacce. La più rilevante, l'ingresso al seguito di un addetto (M-15), richiede una misura fisica, come una bussola con rilevazione di una sola persona, che è fuori dal perimetro del prototipo.

---

## 4. Validazione

### 4.1 Mappa dei rischi

| Evento temuto | Gravità prima | Verosimiglianza prima | Gravità dopo | Verosimiglianza dopo |
|---|---|---|---|---|
| Accesso illegittimo | Importante | Limitata | Importante | Limitata |
| Modifica indesiderata | Importante | Limitata | Importante | Limitata |
| Scomparsa dei dati | Importante | Limitata | **Limitata** | Limitata |

Nessun rischio residuo ha gravità e verosimiglianza entrambe elevate (Importante o Massima). I rischi residui sono quindi **accettabili** con le misure attuate e con quelle del piano, e non serve la consultazione preventiva del Garante (art. 36).

Il piano agisce soprattutto sulla **rilevabilità** e sull'**attribuzione** degli abusi, oltre che sulla scomparsa dei dati. Nei metodi quantitativi questo si vede nelle minacce M-10, M-12 e M-17 del metodo fuzzy e nei controlli A.7, A.16, A.18, C.2 e C.3 del metodo classico ([risultati](rischio/README.md)). La mappa CNIL, che ragiona per evento, lo registra solo dove cambia la gravità.

### 4.2 Piano d'azione

**Misure del piano di trattamento, attuate:**

| Misura | Rischio trattato | Dove |
|---|---|---|
| Backup cifrati a chiave pubblica, prova di ripristino verificata contro Besu, conservazione 30 giorni | Scomparsa (M-17) | `backend/scripts/backup.js`; procedura 5 |
| Registro degli amministratori con raccolta automatica separata dal backend, cancellazione dopo 12 mesi, testa ancorata su Besu, creazioni e revoche degli utenti registrate | Accesso illegittimo e modifica (M-12) | `backend/scripts/admin-access-log.js`, `blockchain/contracts/AdminLogAnchor.sol`; procedura 4 |
| Utenti nominativi della dashboard con ruolo, revoca immediata e attribuzione di ogni consultazione | Accesso illegittimo (M-10) | `backend/src/api-users.js`; procedura 3 |
| Informativa agli addetti | Principio di trasparenza | [06-informativa.md](06-informativa.md) |
| Procedure di gestione degli incidenti e delle violazioni, degli addetti, degli utenti, degli amministratori e delle copie | Tutti gli eventi | [07-procedure.md](07-procedure.md) |
| Estrazione tracciata degli eventi di un addetto, riservata al DPO, per il diritto di accesso | Diritto di accesso (2.2) | `POST /api/subject-access`, scheda "Consultazioni"; procedura 2.6 |

**Misure ancora da attuare:**

| Misura | Rischio trattato | Responsabile | Priorità |
|---|---|---|---|
| Comando di cancellazione delle credenziali 12 mesi dopo la revoca | Conservazione (principio 2.1) | Sviluppo del gateway | Alta |
| Politica di sicurezza approvata formalmente | Controllo A.5 | Titolare | Media |
| Account nominativi per gli amministratori di MongoDB | Accesso illegittimo (M-12) | Amministratori di sistema | Media |
| Protezione delle chiavi sul gateway (cifratura della microSD o modulo sicuro) | Accesso illegittimo (M-04) | Sviluppo del gateway | Media |
| Chiave publisher di Besu in un modulo hardware; replica del database e più nodi Besu | Modifica e scomparsa (M-17, M-18) | Amministratori di sistema | Bassa nel prototipo |
| Badge DESFire con autenticazione AES; misura fisica contro l'ingresso al seguito | Biosicurezza (M-01, M-15) | Titolare | Fuori dal prototipo |

**Limite accettato.** Le chiavi del gateway (`K_pseud` e chiave di firma) non hanno copie di sicurezza, perché una copia sarebbe un altro punto da cui sottrarle. Se il gateway va perso, si rigenerano le chiavi e si registrano di nuovo gli addetti: i nuovi eventi avranno pseudonimi diversi. Gli eventi già registrati restano attribuibili, perché il responsabile della biosicurezza annota nell'elenco lo pseudonimo di ogni addetto ([procedura 2.1](07-procedure.md#21-autorizzazione-di-un-nuovo-addetto)).

### 4.3 Parere del DPO

*Scenario.* Il DPO ritiene che il trattamento sia necessario e proporzionato alla tutela della biosicurezza e della salute degli addetti, e che i rischi residui siano accettabili. Raccomanda di attuare entro la messa in esercizio la misura ad alta priorità (cancellazione delle credenziali) e di verificare nella prima revisione l'applicazione delle procedure.

### 4.4 Opinione degli interessati

*Scenario.* Il rappresentante dei lavoratori per la sicurezza ha ricevuto la bozza e l'informativa. Le sue osservazioni, con la risposta del titolare, si allegano a questo documento.

### 4.5 Monitoraggio e riesame

La DPIA si riesamina almeno una volta l'anno e in ogni caso quando cambia il trattamento (art. 35, par. 11): nuove finalità, nuovi varchi o tecnologie, cambi del periodo di conservazione, incidenti rilevanti. Il riesame rilancia gli script dell'analisi del rischio con i valori aggiornati.

---

## Fonti

- Regolamento (UE) 2016/679 (GDPR), artt. 5, 12–22, 25, 32–36.
- Garante per la protezione dei dati personali, provvedimento n. 467 dell'11 ottobre 2018, *Elenco delle tipologie di trattamenti soggetti al requisito di una valutazione d'impatto*.
- Gruppo di lavoro Articolo 29, *Linee guida in materia di valutazione d'impatto sulla protezione dei dati* (WP248 rev. 01).
- CNIL, *Privacy Impact Assessment (PIA) — Methodology* e strumento PIA (riferimento, non norma applicabile in Italia).
- Lezione 10 del corso di Sicurezza dei Dati, sezioni sul ciclo di gestione del rischio e sulla DPIA.
