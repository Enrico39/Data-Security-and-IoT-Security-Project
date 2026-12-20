# Modello delle minacce

**Titolare:** Alfa Biotech S.r.l. (scenario fittizio, vedi [README](README.md))
**Versione:** bozza 0.1 — dicembre 2026
**Base:** [misure dell'art. 32](03-misure-art32.md), architettura in [`architecture_guidelines.md`](../../architecture_guidelines.md)

Questo documento elenca chi può attaccare il varco, che cosa vuole ottenere e come, e quali misure del progetto lo contrastano. Le minacce sono classificate con STRIDE (Spoofing, Tampering, Repudiation, Information disclosure, Denial of service, Elevation of privilege). Per ognuna è indicato se colpisce i **dati degli addetti** (prospettiva GDPR), la **biosicurezza** del laboratorio, o entrambe.

Qui la valutazione del rischio residuo è solo qualitativa. I valori di impatto e probabilità e il calcolo del rischio, classico e fuzzy, stanno nell'analisi del rischio, che parte da questo elenco.

---

## 1. Beni da proteggere

| Codice | Bene | Perché conta |
|---|---|---|
| **B1** | Accesso al laboratorio di livello 3 | Un ingresso non autorizzato può portare alla sottrazione o al rilascio di agenti biologici del gruppo 3. |
| **B2** | Integrità del registro degli accessi | Serve a ricostruire esposizioni e incidenti (artt. 277 e 280 TUSL): un registro alterato porta a conclusioni sbagliate. |
| **B3** | Riservatezza dei dati degli addetti | Pseudonimi, orari di ingresso e corrispondenza con le persone sono dati personali. |
| **B4** | Chiavi e segreti | `K_pseud`, chiavi di firma dei gateway, chiave della CA mTLS, chiavi degli account Besu, token della dashboard. Chi le possiede può impersonare un componente del sistema. |
| **B5** | Disponibilità del varco | Un varco fermo blocca il lavoro del laboratorio, oppure induce a eludere il controllo. |

## 2. Attaccanti

| Codice | Attaccante | Capacità | Obiettivo tipico |
|---|---|---|---|
| **A1** | Estraneo | Accesso fisico all'area davanti alla porta; strumenti economici per leggere e clonare badge. | Entrare nel laboratorio. |
| **A2** | Addetto malintenzionato | Badge e PIN validi, conoscenza delle procedure. | Entrare fuori turno, coprire le proprie tracce, attribuire un ingresso a un collega. |
| **A3** | Ex addetto con autorizzazione revocata | Conosce il proprio PIN; può avere ancora il badge. | Rientrare dopo la revoca. |
| **A4** | Amministratore di sistema infedele | Accesso a server, database, broker e nodo Besu. | Alterare o cancellare il registro, leggere dati personali. |
| **A5** | Chi usa la dashboard in modo improprio | Accesso legittimo alla dashboard (auditor, DPO). | Consultare gli accessi di un collega per curiosità o per controllarlo. |
| **A6** | Attaccante sulla rete locale | Può intercettare e inviare traffico nella rete fra gateway e backend. | Iniettare eventi falsi, impersonare un gateway, bloccare il servizio. |

## 3. Minacce

Riferimenti alle misure: [03-misure-art32.md](03-misure-art32.md).

| Codice | Minaccia | Attaccante | STRIDE | Bene | Misure attuali | Rischio residuo e possibile evoluzione |
|---|---|---|---|---|---|---|
| **M-01** | **Clonazione del badge** MIFARE Classic (Crypto1, cifrario compromesso). | A1, A2 | S | B1 | Il badge da solo non basta: serve il PIN. Blocchi dopo 3/6/9 errori e definitivo al 10°; allarme `PIN_FAILURE_BURST`. | **Medio.** Il badge resta clonabile. Evoluzione: badge DESFire EV2/EV3 con autenticazione AES. |
| **M-02** | **Osservazione del PIN** mentre viene digitato, unita alla clonazione del badge. | A1, A2 | S | B1 | Cifre mascherate sul display; PIN di 6 cifre generato casualmente. | **Alto per la biosicurezza.** Con badge clonato e PIN visto, l'ingresso è legittimo per il sistema. Evoluzione: tastierino schermato; regola delle due persone per le operazioni più critiche (raccomandata dal manuale OMS). |
| **M-03** | **Tentativi a tappeto del PIN** sul tastierino. | A1 | S | B1 | Blocco definitivo al 10° errore consecutivo (FIPS 201-3); allarme dopo 3 errori in 10 minuti, anche su porte diverse. | **Basso.** Con 10 tentativi su un milione di combinazioni l'attacco online è inefficace. |
| **M-04** | **Furto o copia della microSD del gateway**: chiave di firma, `K_pseud` e hash dei PIN. | A1, A2 | S, I | B1, B3, B4 | Permessi `0600`; gateway nel perimetro fisico; Argon2id rallenta la ricerca dei PIN; alla scoperta, revoca del certificato mTLS (CRL) e della chiave di firma nel backend. | **Alto.** Con la copia si possono firmare eventi falsi, ricollegare pseudonimi e UID, e cercare offline i PIN di 6 cifre. Evoluzione: Secure Element (ATECC608) o PUF per le chiavi, cifratura del disco. |
| **M-05** | **Manomissione del collegamento seriale** fra Arduino e Raspberry Pi: lettura del PIN in chiaro, invio di UID e PIN arbitrari. | A1 | T, I | B1, B3 | Collegamento USB interno al perimetro fisico; `session_id` monouso e controllo della fase. | **Medio**, se il perimetro fisico viene violato. Evoluzione: cifratura autenticata leggera (Ascon) sulla seriale. |
| **M-06** | **Gateway falso** che si collega al broker e pubblica eventi. | A6 | S | B2 | mTLS con certificato firmato dalla CA; ACL per gateway; firma degli eventi con chiave registrata nel backend. | **Basso.** Servirebbero sia il certificato sia la chiave di firma di un gateway (vedi M-04). |
| **M-07** | **Alterazione o cancellazione di eventi** nel database. | A4 | T | B2 | Firma alla fonte; ancoraggio dei lotti su Besu; prova di inclusione (`npm run prove`). | **Basso.** Alterazioni e cancellazioni dei lotti ancorati sono rilevabili. Restano esposti solo gli eventi della finestra non ancora chiusa, comunque protetti dalla firma. |
| **M-08** | **Ripetizione di eventi** già inviati (replay). | A6, A4 | T | B2 | Deduplica su `(gateway_id, seq)`; rifiuto degli eventi già confermati e poi cancellati. | **Basso.** |
| **M-09** | **Ripudio**: un addetto nega un ingresso, oppure badge e PIN vengono condivisi fra colleghi. | A2 | R | B1, B2 | Due fattori; evento firmato alla fonte. | **Medio.** Il sistema attesta badge e PIN, non la persona. Evoluzione: fattore biometrico (richiede una nuova DPIA, art. 9 GDPR), telecamera alla porta. |
| **M-10** | **Consultazione impropria** degli accessi di un collega dalla dashboard. | A5 | I | B3 | Pseudonimi abbreviati negli elenchi; pseudonimo completo solo con indagine motivata, notificata su Besu e annotata nel registro delle consultazioni; token personali con ruolo, revocabili subito, e ogni consultazione attribuita alla persona ([procedura 3](07-procedure.md#3-gestione-degli-utenti-della-dashboard)); indagini sugli allarmi riservate all'auditor (permessi per ruolo). | **Basso.** La consultazione impropria resta possibile per chi ha il permesso di indagare, ma è attribuita a lui. Evoluzione: approvazione di una seconda persona prima di un'indagine. |
| **M-11** | **Re-identificazione dai dati sulla blockchain.** | chiunque legga la catena | I | B3 | Sulla catena solo commitment con nonce segreto, stato dei lotti e finalità delle consultazioni. Dopo la cancellazione del nonce, il commitment non è più ricollegabile. | **Basso.** |
| **M-12** | **Amministratore infedele** che cancella le proprie tracce, legge il database o modifica la configurazione. | A4 | T, I, E | B2, B3, B4 | Registro degli accessi degli amministratori con catena di hash, testa ancorata su Besu (`AdminLogAnchor`) e creazioni e revoche degli utenti della dashboard; verifica settimanale e verifica annuale dell'operato ([procedura 4](07-procedure.md#4-amministratori-di-sistema)); ancoraggio dei lotti; minimo privilegio dell'utente applicativo. | **Basso.** L'account amministrativo di MongoDB è unico e l'attribuzione alla persona è organizzativa; le voci dell'ultimo intervallo di raccolta non sono ancora ancorate. Evoluzione: account nominativi su MongoDB. |
| **M-13** | **Blocco intenzionale di un collega**: con un badge clonato si sbaglia il PIN 10 volte per bloccare definitivamente il badge di un addetto. | A1, A2 | D | B5 | Allarme `PIN_FAILURE_BURST` già al 3° errore; sblocco amministrativo (`provision.py unlock`). | **Medio.** Il blocco definitivo, utile contro M-03, apre questo abuso. Serve una procedura rapida di sblocco, con verifica del badge. |
| **M-14** | **Rientro dopo la revoca** mentre il gateway è offline e non ha ricevuto la nuova policy. | A3 | E | B1 | Revoca pubblicata dal backend entro 10 secondi e revoca locale sul Pi; policy firmata valida 72 ore e rinnovata ogni 6 ore finché il gateway è collegato, poi il varco si chiude (fail-closed). Ritiro fisico del badge alla revoca. | **Medio.** Serve un gateway isolato dalla rete prima della revoca e non raggiunto dalla revoca locale; la finestra è al più la validità della policy (72 ore). |
| **M-15** | **Ingresso al seguito** di un addetto autorizzato (tailgating). | A1, A2 | E | B1 | Nessuna misura tecnica del varco: il sistema autorizza un'apertura, non conta le persone. | **Alto per la biosicurezza.** Misura organizzativa: zona filtro con porte interbloccate e vigilanza. L'Allegato XLVII TUSL prevede l'accesso attraverso una camera di compensazione al livello di contenimento 4. |
| **M-16** | **Indisponibilità di rete, broker, backend o Besu.** | A6, guasti | D | B2, B5 | Decisione offline sul gateway; coda persistente e conferme; ancoraggio con ripresa dopo l'arresto. | **Basso** per il varco, **medio** per il registro: nodo Besu, broker e database sono unici. |
| **M-17** | **Perdita del database** per guasto o errore. | guasti, A4 | D | B2 | Backup cifrati giornalieri, conservati 30 giorni; prova mensile di ripristino, con verifica dei dati ripristinati contro i commitment su Besu; ripristino reale solo in un database vuoto ([procedura 5](07-procedure.md#5-copie-di-sicurezza-e-ripristino)). | **Basso.** Si perdono al più gli eventi ricevuti dopo l'ultimo backup. Evoluzione: replica del database. |
| **M-18** | **Compromissione della chiave dell'account publisher di Besu**: ancoraggio di lotti falsi o cancellazione anticipata di lotti. | A4 | T, E | B2, B4 | Chiave in `.env` con permessi `0600`; ruoli separati nei contratti; numerazione consecutiva dei lotti e controllo delle finestre; le teste del registro degli amministratori si aggiungono ma non si modificano né si tolgono. | **Medio.** La chiave è su file ed è usata anche per `AdminLogAnchor`. Evoluzione: chiave in un modulo hardware o in un gestore di segreti. |

## 4. Coerenza con la presentazione

La tabella "Modello di Minaccia, Limiti Dichiarati e Mitigazioni" della presentazione riprende M-01, M-05, M-04, M-03 (PIN di 6 cifre) e M-07 (finestra prima dell'ancoraggio). Le minacce più rilevanti per la biosicurezza che la presentazione non mostra ancora sono M-02 (PIN osservato), M-13 (blocco intenzionale di un collega) e M-15 (ingresso al seguito).

## 5. Uso nell'analisi del rischio

L'[analisi del rischio](rischio/README.md) usa questo elenco nel **metodo fuzzy**: ogni minaccia diventa una riga di `rischio/fuzzy-input.json`, con le metriche di sfruttabilità di CVSS v3.1 per la fattibilità e con gravità e controllabilità per l'impatto. Il **metodo classico** invece valuta i trattamenti T1, T2 e T3 del registro.

I valori sono scelti e motivati nei file di ingresso, e il calcolo è fatto dagli script, non a mano. I file descrivono il sistema **prima e dopo** le misure del piano di trattamento della [DPIA](05-dpia.md); la colonna "Misure attuali" di questo documento corrisponde al "dopo".

---

## Fonti

- Microsoft, *The STRIDE Threat Model*.
- D.Lgs. 9 aprile 2008, n. 81 (TUSL), artt. 275, 277, 280 e Allegato XLVII.
- Organizzazione mondiale della sanità, *Laboratory biosafety manual*, 4ª edizione, 2020, sezione 8.
- NIST FIPS 201-3; NIST SP 800-73-4.
- Garcia et al., *Dismantling MIFARE Classic*, ESORICS 2008 (debolezza di Crypto1).
