# Pacchetto conformità

Questa cartella raccoglie la documentazione di protezione dei dati del varco a due fattori (badge e PIN), redatta come la redigerebbe il titolare di un trattamento reale. Segue la struttura della Lezione 10 del corso di Sicurezza dei Dati: registro delle attività di trattamento, basi giuridiche e valutazione del legittimo interesse, misure di sicurezza, modello delle minacce, analisi del rischio (classica e fuzzy), valutazione d'impatto (DPIA), informativa e procedure.

## Scenario

Il progetto è un prototipo da laboratorio. Per applicare la normativa a un caso concreto, i documenti assumono lo scenario **fittizio** descritto qui sotto, coerente con l'obiettivo del progetto: proteggere l'accesso a un laboratorio che manipola virus.

| Elemento | Scenario |
|---|---|
| Titolare | **Alfa Biotech S.r.l.**, società privata italiana di ricerca biomedica (fittizia). |
| Area protetta | Un **laboratorio di livello di contenimento 3** (D.Lgs. 81/2008, Allegato XLVII) in cui si manipolano virus classificati nel gruppo 3 (Allegato XLVI). Il varco controlla l'unica porta d'accesso alla zona filtro del laboratorio. |
| Interessati | I **ricercatori e tecnici dipendenti addetti** al laboratorio, autorizzati per ruolo e turno. Il personale di manutenzione e pulizia entra solo accompagnato e con una procedura separata, fuori da questi documenti. |
| Procedure di laboratorio rilevanti | Inventario semestrale degli agenti biologici; registro degli esposti e degli eventi accidentali tenuto dal datore di lavoro tramite il medico competente (art. 280 D.Lgs. 81/2008). |
| Sistema | Terminale (Arduino Uno) e gateway (Raspberry Pi) presso la porta; broker MQTT, backend e database su un server interno; rete blockchain Besu permissioned con nodi gestiti dal titolare, in Italia. |
| Figure | Datore di lavoro; **responsabile della biosicurezza** (autorizza e revoca gli accessi); **medico competente**; auditor interno della sicurezza; Responsabile della protezione dei dati (DPO); amministratori di sistema. |

Nomi, procedure e figure organizzative sono inventati. Le scelte tecniche descritte sono invece quelle effettivamente implementate nel repository, con i riferimenti ai file.

## Documenti

| # | Documento | Contenuto | Stato |
|---|---|---|---|
| 1 | [Registro delle attività di trattamento](01-registro-trattamenti.md) | I trattamenti del varco secondo l'art. 30 GDPR: finalità, dati, destinatari, conservazione, misure. | Bozza |
| 2 | [Basi giuridiche e valutazione del legittimo interesse](02-basi-giuridiche.md) | Base giuridica di ogni trattamento, obblighi del D.Lgs. 81/2008, condizioni dello Statuto dei lavoratori, test in tre fasi (LIA). | Bozza |
| 3 | [Misure tecniche e organizzative (art. 32)](03-misure-art32.md) | Misure per pseudonimizzazione e cifratura, riservatezza, integrità, disponibilità, ripristino e verifica, con lo stato di attuazione e il riepilogo per dominio ISO/IEC 27001. | Bozza |
| 4 | [Modello delle minacce](04-modello-minacce.md) | Beni da proteggere, attaccanti e 18 minacce classificate con STRIDE, con misure attuali e rischio residuo qualitativo. | Bozza |
| — | [Analisi del rischio classica e fuzzy](rischio/README.md) | Metodo classico per trattamento e metodo fuzzy (Mamdani) per minaccia, prima e dopo il piano di trattamento, con script Python che calcolano i risultati dai giudizi in ingresso. | Bozza |
| 5 | [Valutazione d'impatto (DPIA)](05-dpia.md) | Contesto, principi fondamentali, rischi per gli addetti (accesso illegittimo, modifica, scomparsa), mappa dei rischi prima e dopo, piano d'azione. | Bozza |
| 6 | [Informativa agli addetti](06-informativa.md) | Informativa dell'art. 13 GDPR e dell'art. 4, comma 3, dello Statuto dei lavoratori, da consegnare prima del rilascio del badge. | Bozza |
| 7 | [Procedure organizzative](07-procedure.md) | Incidenti e violazioni dei dati, addetti e credenziali, utenti della dashboard, amministratori di sistema, copie di sicurezza. | Bozza |

I numeri dell'analisi del rischio sono calcolati dagli script della cartella `rischio/`, a partire da valori di ingresso dichiarati, così che chiunque possa ripetere il calcolo.

## Due tipi di rischio

In un laboratorio di contenimento convivono due prospettive, che i documenti tengono distinte:

- il **rischio per i diritti e le libertà dei lavoratori** i cui accessi vengono registrati, oggetto del GDPR e della DPIA;
- il **rischio per la biosicurezza**: accesso non autorizzato, sottrazione o rilascio di agenti biologici, con conseguenze per la salute pubblica. È la ragione per cui il varco esiste, e motiva sia la necessità del trattamento sia il livello delle misure di sicurezza.

## Convenzioni

- "GDPR" indica il Regolamento (UE) 2016/679; "Codice" il D.Lgs. 196/2003 come modificato dal D.Lgs. 101/2018; "Statuto dei lavoratori" la L. 300/1970; "TUSL" il D.Lgs. 81/2008 (Testo unico sulla salute e sicurezza sul lavoro).
- Ogni documento termina con le fonti consultate. Le linee guida di autorità estere o internazionali (CNIL, OMS) sono usate come riferimento, non come norma applicabile in Italia, e sono indicate come tali.
- Questi documenti sono materiale didattico e non costituiscono consulenza legale.
