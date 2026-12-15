# Registro delle attività di trattamento

**Titolare:** Alfa Biotech S.r.l. (scenario fittizio, vedi [README](README.md))
**Versione:** bozza 0.2 — dicembre 2026
**Riferimento normativo:** art. 30, par. 1, GDPR

Il registro descrive i trattamenti di dati personali svolti dal varco a due fattori del laboratorio di livello di contenimento 3. È lo strumento da cui partono le altre analisi del pacchetto. Per questo, oltre ai contenuti minimi dell'art. 30, riporta per ogni trattamento la base giuridica, i sistemi coinvolti e lo stato di attuazione nel prototipo.

---

## Titolare e figure coinvolte

| Figura | Chi | Ruolo rispetto al varco |
|---|---|---|
| Titolare del trattamento | Alfa Biotech S.r.l., sede in Italia | Scenario fittizio. |
| Responsabile della protezione dei dati | DPO designato | Vedi sotto. |
| Responsabile della biosicurezza | Dipendente designato | Decide chi è addetto al laboratorio, assegna badge, ruoli e turni, revoca gli accessi (trattamento T3). |
| Medico competente | Professionista incaricato dal datore di lavoro | Tiene il registro degli esposti e degli eventi accidentali (art. 280 TUSL). Riceve dati del varco solo quando serve a ricostruire un'esposizione (trattamento T2). |
| Auditor interno della sicurezza | Dipendente o ufficio designato | Consulta il registro degli accessi per verifiche e indagini su incidenti (trattamento T2). |
| Amministratori di sistema | Dipendenti designati | Gestiscono server, database, broker e nodi Besu. Sono soggetti alle misure del provvedimento del Garante del 27 novembre 2008. |
| Responsabili del trattamento (art. 28) | Nessuno | Tutti i componenti sono gestiti dal titolare sui propri sistemi. |

### Responsabile della protezione dei dati

La designazione del DPO è obbligatoria, tra l'altro, quando le attività principali del titolare consistono in un monitoraggio regolare e sistematico degli interessati su larga scala, o in trattamenti su larga scala di categorie particolari di dati (art. 37, par. 1, lett. b e c, GDPR). Il varco riguarda un numero limitato di addetti e una sola porta: non è un trattamento su larga scala. Lo scenario prevede comunque un DPO, designato volontariamente, perché la società svolge ricerca biomedica, il varco richiede una DPIA (vedi [basi giuridiche](02-basi-giuridiche.md#5-valutazione-dimpatto)) e i dati del varco possono incrociarsi con la sorveglianza sanitaria degli addetti.

---

## Trattamenti

Il varco dà luogo a tre trattamenti distinti, perché hanno finalità, basi giuridiche e tempi di conservazione diversi.

| Codice | Trattamento | Base giuridica | Dove avviene |
|---|---|---|---|
| **T1** | Autorizzazione dell'accesso al laboratorio | Obbligo legale | Terminale e gateway presso la porta |
| **T2** | Registro di audit degli accessi | Legittimo interesse | Gateway, broker MQTT, backend, MongoDB, rete Besu |
| **T3** | Gestione degli addetti autorizzati e delle credenziali | Obbligo legale | Responsabile della biosicurezza e gateway |

### T1 — Autorizzazione dell'accesso al laboratorio

| Voce (art. 30) | Contenuto |
|---|---|
| **Finalità** | Consentire l'ingresso nel laboratorio di contenimento solo agli addetti autorizzati, nel loro turno, verificando il possesso del badge e la conoscenza del PIN. |
| **Base giuridica** | Obbligo legale (art. 6, par. 1, lett. c, GDPR): per i laboratori che usano agenti biologici, l'art. 275 TUSL impone le misure di contenimento dell'Allegato XLVII, che per il livello 3 prevede che l'accesso sia limitato agli operatori addetti. Analisi in [02-basi-giuridiche.md](02-basi-giuridiche.md). |
| **Interessati** | Addetti al laboratorio; chiunque avvicini un badge al lettore. |
| **Categorie di dati** | UID del badge (letto e subito trasformato nello pseudonimo, non conservato); PIN (trasmesso dal terminale al gateway sulla seriale locale, verificato e non conservato in chiaro); ruolo e turni dell'addetto; stato di blocco dopo PIN errati. **Nessun dato biometrico, nessun dato relativo alla salute.** |
| **Destinatari** | Nessuno: la decisione avviene sul gateway. L'esito alimenta il trattamento T2. |
| **Trasferimenti extra-UE** | Nessuno. |
| **Conservazione** | I dati della singola sessione (UID, PIN digitato) esistono solo in memoria durante la sessione, che si chiude con la decisione o allo scadere del tempo di attesa del terminale. Lo stato di blocco dopo PIN errati resta finché scade il periodo di blocco temporaneo oppure, al raggiungimento della soglia di blocco definitivo (10 errori consecutivi), fino allo sblocco amministrativo. |
| **Sistemi** | Terminale Arduino Uno (`firmware/terminal_2fa/`), gateway Raspberry Pi (`gateway/`). |

### T2 — Registro di audit degli accessi

| Voce (art. 30) | Contenuto |
|---|---|
| **Finalità** | (a) **Biosicurezza:** ricostruire chi è entrato o ha tentato di entrare nel laboratorio, per indagare su ammanchi di agenti biologici, manomissioni o accessi sospetti. (b) **Ricostruzione delle esposizioni:** individuare chi era presente in caso di incidente o di infezione contratta in laboratorio, così che il medico competente possa aggiornare il registro degli esposti e degli eventi accidentali (artt. 277 e 280 TUSL). (c) **Rilevazione di anomalie:** per esempio PIN errati ripetuti con lo stesso badge, segno di un badge clonato. (d) **Accountability:** dimostrare che il registro non è stato alterato (art. 5, par. 2, GDPR). **Escluse** le finalità di valutazione della prestazione lavorativa, di rilevazione delle presenze e disciplinari non legate a un incidente di sicurezza. |
| **Base giuridica** | Legittimo interesse del titolare (art. 6, par. 1, lett. f). Il TUSL impone di limitare l'accesso, non di registrarlo: la registrazione è il mezzo scelto dal titolare per rendere la limitazione verificabile e per adempiere agli obblighi su esposizioni e incidenti. Analisi in [02-basi-giuridiche.md](02-basi-giuridiche.md). |
| **Interessati** | Gli stessi di T1. |
| **Categorie di dati** | Per ogni evento: **pseudonimo** dell'addetto (HMAC-SHA256 dell'UID del badge con chiave segreta del gateway), tipo di evento (accesso consentito o negato), motivo del diniego, esito dei due fattori, istante, identificativi del terminale e del gateway, versione della policy applicata, firma del gateway. Nessun nome, nessun UID in chiaro, nessun PIN ([`docs/event-schema.md`](../event-schema.md), principio di minimizzazione). **Allarmi** derivati dagli eventi per la finalità (c): pseudonimo, numero di tentativi falliti, intervallo e riferimenti agli eventi coinvolti. Lo pseudonimo resta un dato personale (art. 4, n. 5, e considerando 26 GDPR): il titolare può ricondurlo alla persona tramite T3. |
| **Dati relativi alla salute** | Il registro **non** contiene dati relativi alla salute: dice chi è entrato, non se è stato esposto o si è ammalato. Quando, dopo un incidente, il medico competente usa gli eventi per individuare gli esposti, il risultato confluisce nel registro degli esposti, che è un trattamento distinto del datore di lavoro, con proprie basi giuridiche (art. 9, par. 2, GDPR) e propria conservazione, fuori da questo registro. |
| **Destinatari interni** | Auditor interno della sicurezza, responsabile della biosicurezza e DPO, tramite la dashboard dell'auditor, ciascuno con un token personale: ogni consultazione registra chi l'ha fatta; medico competente, limitatamente agli eventi utili a ricostruire un'esposizione; amministratori di sistema, per la sola gestione tecnica. Gli elenchi della dashboard mostrano solo uno pseudonimo abbreviato. Lo pseudonimo completo si ottiene solo con un'indagine motivata su un allarme, notificata sul contratto `AuditAnchor` con finalità e ruolo (`notifyAccess`) prima che i dati vengano mostrati; la motivazione resta nel registro delle consultazioni del backend, fuori dalla catena. |
| **Destinatari esterni** | Autorità sanitarie, giudiziarie o di polizia, solo su richiesta legittima e per eventi specifici. |
| **Trasferimenti extra-UE** | Nessuno. I nodi della rete Besu sono gestiti dal titolare in Italia. Sulla catena non vanno dati personali, ma solo commitment non ricollegabili (vedi sotto). |
| **Conservazione** | **12 mesi** dalla ricezione dell'evento da parte del backend (`RETENTION_SECONDS=31536000`). Alla scadenza il backend cancella gli eventi del lotto **e il nonce** che rendeva il commitment ricollegabile, poi lo dichiara nel registro on-chain (`eraseBatch`). Gli allarmi si cancellano quando sono scaduti tutti gli eventi da cui derivano. Le copie temporanee si cancellano prima: nella coda del gateway, fino alla conferma del backend; nella persistenza del broker MQTT, fino alla consegna al backend. Motivazione del periodo in [Conservazione](#conservazione-degli-eventi-12-mesi). |
| **Dati on-chain** | Per ogni lotto orario: commitment (SHA-256 con nonce segreto), indice della finestra temporale, stato (attivo o cancellato). Per ogni consultazione: finalità e ruolo. Restano sulla catena anche dopo la cancellazione degli eventi ma, senza il nonce, non sono ricollegabili ad alcuna persona ([`docs/event-schema.md`](../event-schema.md), §8). |
| **Sistemi** | Gateway (coda SQLite), broker Mosquitto, backend Node.js, MongoDB (`events`, `batches`, `alerts`, `consultations`), rete Besu con contratto `AuditAnchor`. |

### T3 — Gestione degli addetti autorizzati e delle credenziali

| Voce (art. 30) | Contenuto |
|---|---|
| **Finalità** | Tenere l'elenco degli addetti autorizzati al laboratorio; assegnare a ciascuno badge, PIN, ruolo e turni; revocare le autorizzazioni; collegare, quando serve un'indagine, lo pseudonimo degli eventi alla persona. |
| **Base giuridica** | Obbligo legale (art. 6, par. 1, lett. c): limitare l'accesso "agli operatori addetti" (Allegato XLVII TUSL) richiede di sapere chi sono e di poterli autorizzare e revocare. |
| **Interessati** | Addetti al laboratorio. |
| **Categorie di dati** | **Nel gateway:** identificativo dell'addetto (per esempio `op-01`), pseudonimo, verificatore del PIN (hash Argon2id con sale; il PIN non è conservato), ruolo, turni, stato attivo o revocato. **Presso il responsabile della biosicurezza:** corrispondenza fra identificativo dell'addetto, nome, matricola e badge consegnato. **Il motivo di una revoca non è registrato nel sistema**: una sospensione decisa dal medico competente, per esempio, non deve trasparire come dato sanitario nella policy o negli eventi. |
| **Destinatari** | Responsabile della biosicurezza; auditor, DPO e medico competente solo per indagini su incidenti. |
| **Trasferimenti extra-UE** | Nessuno. |
| **Conservazione** | Per tutta la durata dell'autorizzazione. Alla revoca l'addetto viene disattivato subito nella policy, così il badge non apre più la porta. Credenziali (pseudonimo e verificatore del PIN) e corrispondenza con la persona si cancellano **12 mesi dopo la revoca**, quando scadono anche gli ultimi eventi del registro (T2) che potrebbero dover essere attribuiti. |
| **Sistemi** | Gateway (`gateway/provision.py`, tabelle `operators` e `policy_state`); archivio del responsabile della biosicurezza. |

---

## Conservazione degli eventi: 12 mesi

Il GDPR non fissa un periodo, ma impone di conservare i dati per il tempo necessario alla finalità (art. 5, par. 1, lett. e). Il titolare deve quindi motivare la scelta.

- **Inventario degli agenti.** Un ammanco di agenti biologici si scopre di solito al controllo d'inventario, che nello scenario è semestrale. Per indagare bisogna sapere chi è entrato dal controllo precedente: fino a sei mesi prima, più il tempo dell'indagine.
- **Infezioni contratte in laboratorio.** Un'esposizione non sempre viene notata subito: può emergere solo quando l'addetto si ammala, anche settimane dopo. Il registro deve permettere di risalire a chi era presente nel periodo utile.
- **Limite superiore.** Le esposizioni accertate passano nel registro degli esposti, conservato 10 anni, o 40 per gli agenti che possono dare infezioni persistenti o latenti (art. 280 TUSL). Il registro degli accessi non deve quindi coprire anche il lungo periodo: gli basta il tempo necessario a individuare gli eventi da trasferire.
- **Confronto.** Per locali ordinari la CNIL francese indica di cancellare i dati di accesso dopo 3 mesi. Il periodo più lungo scelto qui è motivato dal rischio biologico e dal ciclo d'inventario.
- **Eccezione.** Se un incidente è in corso di indagine, gli eventi che lo riguardano possono essere conservati oltre i 12 mesi, per il tempo necessario all'accertamento o alla difesa di un diritto (art. 17, par. 3, lett. e). La decisione va documentata caso per caso: l'auditor crea dalla dashboard un **blocco di conservazione** per un allarme o per un periodo (per esempio fra due inventari), con una motivazione obbligatoria. Finché il blocco è attivo, la cancellazione a scadenza salta i lotti e gli allarmi di quell'intervallo; alla revoca, anch'essa motivata, vengono cancellati al giro successivo. Creazione e revoca sono annotate nel registro delle consultazioni.

Il valore è un parametro del backend (`RETENTION_SECONDS`), quindi una revisione del periodo non richiede modifiche al codice. Nelle dimostrazioni si usano pochi minuti, per mostrare la cancellazione dal vivo.

---

## Misure di sicurezza (sintesi)

Le misure tecniche e organizzative saranno descritte in dettaglio nel documento sulle misure dell'art. 32. In sintesi:

- **Pseudonimizzazione e minimizzazione:** negli eventi c'è solo lo pseudonimo HMAC; niente nomi, UID in chiaro, PIN o motivi delle revoche.
- **Autenticazione e integrità:** ogni evento è firmato dal gateway (ECDSA P-256) e verificato dal backend. Duplicati, alterazioni e replay di eventi già cancellati vengono rifiutati.
- **Inalterabilità dimostrabile:** i lotti di eventi sono ancorati su una blockchain permissioned con commitment non ricollegabili; ogni evento ha una prova di inclusione verificabile.
- **Controllo degli accessi ai sistemi:** broker MQTT con utenti e ACL per gateway; database con utente applicativo a privilegio minimo; servizi esposti solo in locale; rete Besu con permissioning degli account.
- **Amministratori di sistema:** designazione individuale e registrazione dei loro accessi ai sistemi, conservata per almeno sei mesi, come prescritto dal provvedimento del Garante del 27 novembre 2008. Il prototipo registra gli accessi a MongoDB degli utenti diversi da quello applicativo, gli accessi falliti e i comandi `docker exec` nei container, in un registro con catena di hash verificabile (`npm run admin-log`), insieme a creazioni e revoche degli utenti della dashboard. La testa del registro è ancorata su Besu come commitment con nonce segreto, senza dati ricollegabili agli accessi, così si rileva anche la cancellazione delle ultime voci. La designazione individuale è una misura organizzativa dello scenario.
- **Limitazione della conservazione:** cancellazione automatica a 12 mesi, con dichiarazione on-chain.
- **Trasparenza verso i lavoratori:** informativa specifica sul varco prima dell'attivazione (art. 13 GDPR e art. 4, comma 3, Statuto dei lavoratori), integrata nella formazione sul rischio biologico prevista dall'art. 278 TUSL: [testo dell'informativa](06-informativa.md).

---

## Stato di attuazione nel prototipo

| Elemento | Stato |
|---|---|
| Pseudonimizzazione, firma, verifica, ancoraggio, prova di inclusione, cancellazione a scadenza | Implementati e collaudati (`gateway/`, `backend/`, `blockchain/`) |
| Dashboard dell'auditor con pseudonimi abbreviati, indagine motivata notificata on-chain (`notifyAccess`) e registro delle consultazioni | Implementata (`backend/src/api.js`, `frontend/`) |
| Rilevazione di PIN errati ripetuti | Implementata nel backend (`backend/src/alerts.js`); gli allarmi si chiudono dalla dashboard con una motivazione |
| Cancellazione delle credenziali 12 mesi dopo la revoca | Da implementare: oggi la revoca disattiva l'addetto ma non lo cancella |
| Conservazione oltre i 12 mesi per incidenti (blocchi di conservazione) | Implementata (`backend/src/anchor/retention.js`, `backend/src/api.js`, scheda "Conservazioni" della dashboard) |
| Registro degli accessi degli amministratori di sistema | Implementato (`backend/src/admin-log.js`, `npm run admin-log`); raccolta periodica (`--watch` o cron), conservazione 12 mesi con cancellazione automatica, testa ancorata su Besu; registra l'account, non la persona |
| Procedure organizzative (incidenti e violazioni, addetti e credenziali, utenti della dashboard, amministratori, copie di sicurezza) | Redatte ([07-procedure.md](07-procedure.md)) |
| Informativa ai lavoratori | Redatta ([06-informativa.md](06-informativa.md)) |

---

## Fonti

- Regolamento (UE) 2016/679 (GDPR), artt. 4, 5, 6, 9, 13, 17, 28, 30, 32, 37.
- D.Lgs. 9 aprile 2008, n. 81 (TUSL), Titolo X: art. 275 ([testo](https://brocardi.it/testo-unico-sicurezza-sul-lavoro/titolo-x/capo-ii/art275.html)), art. 277, art. 278, art. 280 ([testo](https://www.brocardi.it/testo-unico-sicurezza-sul-lavoro/titolo-x/capo-iii/art280.html)), Allegato XLVII come sostituito dal D.L. 149/2020 ([testo](https://www.insic.it/wp-content/uploads/attach/all_XLVII_tus.pdf)).
- Legge 20 maggio 1970, n. 300 (Statuto dei lavoratori), art. 4: [testo su Brocardi](https://www.brocardi.it/statuto-lavoratori/titolo-i/art4.html).
- Garante per la protezione dei dati personali, *Misure e accorgimenti prescritti ai titolari dei trattamenti effettuati con strumenti elettronici relativamente alle attribuzioni delle funzioni di amministratore di sistema*, 27 novembre 2008, doc. web n. 1577499: [testo](https://www.garanteprivacy.it/web/guest/home/docweb/-/docweb-display/docweb/1577499).
- CNIL, *L'accès aux locaux et le contrôle des horaires sur le lieu de travail* (riferimento comparativo): [pagina](https://cnil.fr/fr/acces-locaux-controle-des-horaires-au-travail).
- Lezione 10 del corso di Sicurezza dei Dati, sezioni "Registro delle Attività di Trattamento" e "Risk Assessment".
