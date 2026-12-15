# Basi giuridiche e valutazione del legittimo interesse

**Titolare:** Alfa Biotech S.r.l. (scenario fittizio, vedi [README](README.md))
**Versione:** bozza 0.2 — dicembre 2026
**Trattamenti:** T1, T2 e T3 del [registro](01-registro-trattamenti.md)

Questo documento spiega su quale base giuridica si fonda ciascun trattamento del varco, quali condizioni pone il diritto del lavoro italiano e perché, per il registro degli accessi, il legittimo interesse del titolare prevale sui diritti degli addetti, a condizione di rispettare le garanzie elencate.

---

## 1. Quadro di riferimento: il laboratorio di contenimento

Il varco protegge un laboratorio di livello di contenimento 3, dove si manipolano virus del gruppo 3. Per questi laboratori il diritto italiano prevede già obblighi precisi.

- **Contenimento.** L'art. 275 TUSL impone al datore di lavoro di adottare nei laboratori le misure di contenimento dell'Allegato XLVII. Per il livello 3 l'Allegato prevede, tra le misure obbligatorie, che l'accesso sia limitato soltanto agli operatori addetti.
- **Esposizioni.** Gli addetti ad attività con agenti dei gruppi 3 o 4 sono iscritti in un registro che riporta l'attività svolta, l'agente utilizzato e gli eventuali casi di esposizione individuale. Il registro è conservato 10 anni, o 40 per gli agenti che possono provocare infezioni persistenti o latenti (art. 280 TUSL).
- **Incidenti.** I lavoratori segnalano subito qualsiasi incidente relativo all'uso di agenti biologici, e il datore di lavoro deve gestirne le conseguenze (art. 277 TUSL).

Anche le linee guida internazionali di biosicurezza vanno nella stessa direzione: il manuale OMS di biosicurezza di laboratorio chiede di impedire la presenza di personale non autorizzato e di monitorare e registrare le attività del personale. Questo documento le usa come riferimento tecnico, non come norma.

## 2. Base giuridica di ogni trattamento

| Trattamento | Base giuridica | Fondamento |
|---|---|---|
| **T1** — Autorizzazione dell'accesso | **Obbligo legale** (art. 6, par. 1, lett. c) | Art. 275 e Allegato XLVII TUSL: l'accesso al laboratorio di livello 3 deve essere limitato agli operatori addetti. |
| **T3** — Addetti autorizzati e credenziali | **Obbligo legale** (art. 6, par. 1, lett. c) | Per limitare l'accesso agli addetti bisogna sapere chi sono e poterli autorizzare e revocare. |
| **T2** — Registro di audit degli accessi | **Legittimo interesse** (art. 6, par. 1, lett. f) | La legge impone di limitare l'accesso, non di registrarlo. La registrazione è il mezzo scelto dal titolare: valutazione al paragrafo 4. |

**Perché l'obbligo legale vale per T1 e T3.** L'art. 6, par. 3, GDPR richiede che l'obbligo sia stabilito dal diritto dell'Unione o dello Stato membro. Qui la fonte è il TUSL, che attua la direttiva europea sugli agenti biologici. Il varco è il modo in cui Alfa Biotech adempie l'obbligo di limitare l'accesso, e il trattamento resta limitato a quanto serve a quell'adempimento: chi è addetto, e la verifica che chi si presenta lo sia.

**Perché non l'obbligo legale anche per T2.** Nessuna norma prescrive un registro nominativo degli ingressi nel laboratorio. Il registro serve però ad adempiere meglio agli obblighi degli artt. 277 e 280: senza, ricostruire chi era presente durante un'esposizione dipenderebbe dalla memoria delle persone. Questo aumenta il peso dell'interesse del titolare nella valutazione del paragrafo 4, ma non trasforma la registrazione in un obbligo.

**Basi escluse per tutti i trattamenti.**
- **Consenso.** Nel rapporto di lavoro il consenso difficilmente è libero, per lo squilibrio fra le parti (art. 7, par. 4, e considerando 43 GDPR). Il Gruppo di lavoro Articolo 29, nel parere 2/2017, conclude che nella maggior parte dei casi non può e non deve essere la base giuridica. Qui, poi, chi lo negasse non potrebbe lavorare nel laboratorio.
- **Contratto.** Il contratto di lavoro richiede che l'addetto possa entrare, non che i suoi accessi siano registrati.

**Nessuna categoria particolare di dati (art. 9).** Il varco non tratta dati biometrici né dati relativi alla salute. Il progetto usava inizialmente l'impronta digitale come terzo fattore, poi esclusa dal prototipo. In un laboratorio di contenimento la biometria sarebbe più difendibile che per un ufficio, ma richiederebbe comunque una base dell'art. 9, par. 2, e una nuova DPIA ([`docs/event-schema.md`](../event-schema.md), §2.4). Il collegamento fra accessi ed esposizioni, che riguarda la salute, avviene solo nel registro degli esposti, trattamento distinto del datore di lavoro tramite il medico competente.

## 3. Condizioni del diritto del lavoro italiano

L'art. 88 GDPR consente agli Stati membri di prevedere norme più specifiche per i trattamenti nel rapporto di lavoro. In Italia l'art. 114 del Codice rinvia all'art. 4 dello Statuto dei lavoratori, e il Garante sanziona come violazione dell'art. 114 il mancato rispetto delle sue garanzie. Il varco deve quindi rispettare due condizioni.

1. **Natura dello strumento (art. 4, comma 2).** La procedura dell'accordo sindacale o dell'autorizzazione dell'Ispettorato, prevista dal comma 1 per gli strumenti da cui deriva anche la possibilità di controllo a distanza, *non si applica* agli strumenti di registrazione degli accessi e delle presenze. Il varco registra gli accessi a un locale e rientra nell'esenzione, **purché resti tale**. Se i dati venissero usati per controllare l'attività lavorativa, per esempio per misurare quanto tempo un ricercatore passa in laboratorio, lo strumento ricadrebbe nel comma 1 e servirebbe l'accordo sindacale. Per questo il registro esclude esplicitamente queste finalità.
2. **Informazione e rispetto del Codice (art. 4, comma 3).** Le informazioni raccolte sono utilizzabili ai fini del rapporto di lavoro solo se il lavoratore ha ricevuto adeguata informazione sulle modalità d'uso dello strumento e di effettuazione dei controlli. Alfa Biotech consegna agli addetti un'informativa specifica sul varco (art. 13 GDPR) e la inserisce nella formazione sul rischio biologico prevista dall'art. 278 TUSL.

Il titolare adotta una scelta **più restrittiva** di quanto il comma 3 consentirebbe: anche con informativa completa, il registro si usa solo per biosicurezza, ricostruzione delle esposizioni e indagini su incidenti.

---

## 4. Valutazione del legittimo interesse per il registro degli accessi (LIA)

La valutazione riguarda il solo trattamento T2. Segue il test in tre fasi cumulative della Lezione 10 e delle Linee guida EDPB 1/2024 sul legittimo interesse, adottate in versione definitiva il 10 novembre 2026. Le fasi vanno superate tutte, e prima dell'inizio del trattamento.

### Fase 1 — Esiste un interesse legittimo?

| Criterio | Valutazione |
|---|---|
| **Interesse** | (a) Poter ricostruire chi è entrato nel laboratorio in caso di ammanco o manomissione di agenti biologici; (b) individuare rapidamente chi era presente durante un incidente o un'esposizione; (c) accorgersi di tentativi anomali, come un badge clonato usato con PIN casuali; (d) poter dimostrare che il registro è integro. |
| **Lecito** | Sì. Tutela la salute dei lavoratori e della collettività, e serve ad adempiere agli obblighi su incidenti ed esposizioni (artt. 277 e 280 TUSL). Anche la sicurezza dei sistemi e dei locali è un interesse riconosciuto dal GDPR (considerando 49). |
| **Chiaro** | Sì. È limitato a una sola porta, ai soli addetti e alle finalità elencate nel registro. |
| **Reale e attuale** | Sì. Il laboratorio contiene virus del gruppo 3: la sottrazione o il rilascio avrebbero conseguenze gravi per persone esterne all'azienda. |

**Esito: superata.** L'interesse ha un peso elevato, perché coincide in parte con interessi pubblici (salute) e con obblighi di legge del titolare.

### Fase 2 — Il trattamento è necessario?

Il trattamento è necessario se l'interesse non può essere perseguito in modo ragionevolmente efficace con mezzi meno invasivi. Questa fase coincide con la minimizzazione: meno dati, meno persone, meno tempo.

**Alternative considerate:**

| Alternativa | Perché non basta, o perché è più invasiva |
|---|---|
| Limitare l'accesso senza registrarlo | Adempie al TUSL, ma dopo un ammanco o un'esposizione non permette di sapere chi era presente. |
| Registro cartaceo firmato all'ingresso | Facile da compilare male o da alterare; non si accorge di un badge clonato. |
| Solo badge, registrato | Il badge del prototipo (MIFARE Classic, cifrario Crypto1) è clonabile ([`architecture_guidelines.md`](../../architecture_guidelines.md)): il registro attribuirebbe a un addetto un ingresso fatto da altri. |
| Badge e impronta digitale | Introduce dati biometrici (art. 9), con vincoli e rischi aggiuntivi non necessari se badge e PIN bastano. Escluso dal prototipo. |
| Videosorveglianza dell'ingresso | Più invasiva: riprende volti e comportamenti, non solo accessi. Può affiancare il varco come misura di biosicurezza, ma non lo sostituisce come registro. |

**La soluzione scelta riduce il trattamento al minimo utile:**

- **Due fattori, nessuno biometrico:** il PIN rende inutile da solo un badge clonato, quindi il registro attribuisce gli ingressi in modo affidabile.
- **Una sola porta:** si registra solo l'ingresso nel laboratorio, non i movimenti nella sede né le attività svolte all'interno.
- **Pseudonimizzazione:** negli eventi c'è solo uno pseudonimo; il collegamento con la persona è separato e si usa solo per indagini (trattamento T3).
- **Conservazione limitata:** 12 mesi, il tempo che serve a coprire il ciclo d'inventario e l'emersione delle esposizioni; poi cancellazione automatica.
- **Blockchain senza dati personali:** sulla catena vanno solo commitment non ricollegabili.

**Esito: superata.**

### Fase 3 — Bilanciamento

Si confrontano l'interesse del titolare con gli interessi, i diritti e le libertà degli addetti, tenendo conto delle loro ragionevoli aspettative e delle garanzie adottate.

**Fattori a favore degli addetti:**
- **Rapporto di subordinazione:** i dipendenti sono interessati in posizione di debolezza (WP248, criterio 7).
- **Possibile senso di sorveglianza:** il registro dice quando una persona è entrata nel laboratorio.
- **Rischio di uso distorto:** i dati potrebbero essere usati per controllare presenze o tempi di lavoro.
- **Contiguità con dati sanitari:** in caso di incidente, gli eventi servono a individuare gli esposti.

**Fattori a favore del titolare:**
- **Interesse di peso elevato**, legato alla salute pubblica e a obblighi di legge.
- **Dati poco sensibili:** nessuna categoria particolare, nessun contenuto dell'attività lavorativa, solo l'ingresso in un locale.
- **Aspettative ragionevoli molto alte:** chi lavora in un laboratorio di contenimento opera in un ambiente in cui accessi rigorosamente controllati, procedure di ingresso e registrazioni fanno parte della formazione obbligatoria sul rischio biologico.
- **Interesse degli stessi addetti:** se uno di loro si espone, il registro permette di individuare in fretta anche gli altri presenti.

**Garanzie che riducono l'impatto sugli addetti:**

| Rischio per gli addetti | Garanzia |
|---|---|
| Uso per controllo dell'attività o delle presenze | Finalità escluse nel registro e nell'informativa; uso consentito solo per biosicurezza, esposizioni e incidenti. |
| Consultazioni indiscriminate del registro | Accesso solo ad auditor, responsabile della biosicurezza e DPO, ciascuno con un token personale; il medico competente riceve da chi indaga solo gli eventi utili a un'esposizione. Negli elenchi solo pseudonimi abbreviati; lo pseudonimo completo richiede un'indagine motivata, registrata sulla catena con finalità e ruolo (`notifyAccess`) e, con la motivazione, nel registro delle consultazioni. |
| Identificazione non necessaria | Solo pseudonimi negli eventi; il collegamento con la persona si usa solo per indagini. |
| Inferenze sanitarie | Il motivo delle revoche non è registrato; il collegamento fra accessi ed esposizioni avviene solo nel registro degli esposti, sotto la responsabilità del medico competente. |
| Conservazione eccessiva | Cancellazione automatica a 12 mesi di eventi e nonce, dichiarata sulla catena. |
| Eventi falsi o alterati a carico di un addetto | Eventi firmati dal gateway, verificati e ancorati; prova di inclusione per il singolo evento. Un evento alterato non supera la verifica. |
| Mancanza di trasparenza | [Informativa](06-informativa.md) prima dell'attivazione, integrata nella formazione; diritto di accesso ai propri eventi (art. 15). |

**Esito: superata, a condizione che le garanzie siano attuate.** Il titolare monitora le garanzie ancora "da attuare" indicate nel [registro](01-registro-trattamenti.md#stato-di-attuazione-nel-prototipo).

### Diritto di opposizione

Il diritto di opposizione (art. 21) riguarda solo i trattamenti basati sul legittimo interesse, quindi il registro T2, non l'autorizzazione dell'accesso (T1 e T3), che si fonda su un obbligo di legge. Un addetto può opporsi al registro per motivi legati alla sua situazione particolare. Il titolare può proseguire solo se dimostra motivi legittimi cogenti che prevalgono. In un laboratorio di contenimento un accesso non registrato renderebbe impossibile ricostruire esposizioni e incidenti per tutti i presenti: la risposta all'opposizione va valutata caso per caso, ma difficilmente può consistere nel disattivare la registrazione per un singolo addetto.

---

## 5. Valutazione d'impatto

Il varco richiede una DPIA (art. 35 GDPR):

- **Elenco del Garante.** Il provvedimento n. 467 dell'11 ottobre 2018 elenca le tipologie di trattamento da sottoporre a valutazione d'impatto. Al punto 5 include i trattamenti effettuati nel rapporto di lavoro mediante sistemi tecnologici da cui derivi la possibilità di un controllo a distanza dei dipendenti, richiamando i criteri 3, 7 e 8 delle linee guida WP248.
- **Criteri WP248** presenti nel varco:
  - **3**, monitoraggio sistematico: ogni accesso è registrato;
  - **7**, interessati vulnerabili: i dipendenti;
  - **8**, uso innovativo di tecnologie: blockchain e firma degli eventi su dispositivi IoT.

La [DPIA](05-dpia.md) usa i risultati dell'analisi del rischio e tiene distinti il rischio per i diritti degli addetti e il rischio per la biosicurezza, che motiva le misure.

---

## Fonti

- Regolamento (UE) 2016/679 (GDPR), artt. 6, 7, 9, 13, 15, 21, 35, 88; considerando 43 e 49.
- D.Lgs. 196/2003 (Codice), art. 114.
- D.Lgs. 9 aprile 2008, n. 81 (TUSL), Titolo X: art. 275 ([testo](https://brocardi.it/testo-unico-sicurezza-sul-lavoro/titolo-x/capo-ii/art275.html)), art. 277 ([testo](https://www.brocardi.it/testo-unico-sicurezza-sul-lavoro/titolo-x/capo-ii/art277.html)), art. 278, art. 280 ([testo](https://www.brocardi.it/testo-unico-sicurezza-sul-lavoro/titolo-x/capo-iii/art280.html)); Allegato XLVII come sostituito dal D.L. 149/2020 ([testo](https://www.insic.it/wp-content/uploads/attach/all_XLVII_tus.pdf)).
- Legge 20 maggio 1970, n. 300 (Statuto dei lavoratori), art. 4: [testo su Brocardi](https://www.brocardi.it/statuto-lavoratori/titolo-i/art4.html).
- Gruppo di lavoro Articolo 29, *Parere 2/2017 sul trattamento dei dati sul luogo di lavoro* (WP 249): [testo](https://gdpr-text.com/en/guidelines/dataprocessingatwork/).
- Gruppo di lavoro Articolo 29, *Linee guida in materia di valutazione d'impatto sulla protezione dei dati* (WP 248 rev. 01).
- EDPB, *Guidelines 1/2024 on processing of personal data based on Article 6(1)(f) GDPR*, versione 2.0: [testo](https://www.edpb.europa.eu/system/files/2026-11/edpb_guidelines_202401_legitimateinterest_v2_en.pdf).
- Garante per la protezione dei dati personali, provvedimento n. 467 dell'11 ottobre 2018, *Elenco delle tipologie di trattamenti soggetti al requisito di una valutazione d'impatto*: [testo](https://garanteprivacy.it/garante/doc.jsp?ID=9058979).
- Organizzazione mondiale della sanità, *Laboratory biosafety manual*, 4ª edizione, 2020, sezione 8 "Laboratory biosecurity" (riferimento tecnico): [pagina](https://www.who.int/publications/I/item/9789240011311).
- Lezione 10 del corso di Sicurezza dei Dati, sezioni sulle basi giuridiche, sulla LIA e sulla DPIA.
