# Informativa agli addetti sul varco del laboratorio

**Titolare:** Alfa Biotech S.r.l. (scenario fittizio, vedi [README](README.md))
**Versione:** bozza 0.1 — dicembre 2026
**Riferimento normativo:** art. 13 GDPR; art. 4, comma 3, Statuto dei lavoratori

Questo testo è l'informativa che il titolare consegna a ogni addetto **prima** che riceva badge e PIN, e che illustra nella formazione sul rischio biologico prevista dall'art. 278 TUSL. È scritta per gli addetti, non per i tecnici: i dettagli tecnici e giuridici stanno nel [registro dei trattamenti](01-registro-trattamenti.md), nelle [basi giuridiche](02-basi-giuridiche.md) e nelle [misure di sicurezza](03-misure-art32.md).

---

## Informativa sul trattamento dei dati personali per l'accesso al laboratorio di contenimento

Gentile collega,

l'unica porta del laboratorio di livello di contenimento 3 è controllata da un varco a due fattori: per entrare servono il **badge** personale e un **PIN** di 6 cifre. Ti spieghiamo quali dati tratta il varco, perché, chi li vede e quali sono i tuoi diritti.

### 1. Chi tratta i dati

- **Titolare del trattamento:** Alfa Biotech S.r.l., sede in Italia. Contatto: ufficio del personale.
- **Responsabile della protezione dei dati (DPO):** puoi scrivergli per qualsiasi domanda su questa informativa o sui tuoi dati, all'indirizzo dpo@alfabiotech.example (indirizzo fittizio).

### 2. Quali dati e perché

Il varco dà luogo a tre trattamenti.

| Trattamento | Perché | Quali dati | Base giuridica |
|---|---|---|---|
| **Autorizzazione dell'accesso** | Far entrare solo gli addetti autorizzati, nel loro turno, come impone la legge per i laboratori di livello 3 | Badge letto e subito trasformato in uno pseudonimo; PIN verificato e mai conservato in chiaro; ruolo e turni; stato di blocco dopo PIN errati | Obbligo di legge: art. 275 e Allegato XLVII del D.Lgs. 81/2008 (art. 6, par. 1, lett. c, GDPR) |
| **Registro degli accessi** | Biosicurezza (indagare su ammanchi di agenti biologici, manomissioni, accessi sospetti); ricostruire chi era presente dopo un incidente o un'infezione, così che il medico competente possa aggiornare il registro degli esposti; rilevare anomalie, come PIN errati ripetuti; dimostrare che il registro non è stato alterato | Per ogni ingresso o tentativo: pseudonimo, esito, motivo di un eventuale diniego, istante, varco usato. **Nessun nome, nessun numero del badge, nessun PIN** | Legittimo interesse del titolare alla biosicurezza e alla tutela della salute di tutti gli addetti (art. 6, par. 1, lett. f, GDPR). La valutazione del bilanciamento è disponibile presso il DPO |
| **Gestione degli addetti e delle credenziali** | Sapere chi è autorizzato, consegnare e revocare badge e PIN, collegare lo pseudonimo alla persona quando serve un'indagine | Nome, matricola, badge consegnato, ruolo, turni, stato attivo o revocato. **Il motivo di una revoca non viene registrato nel sistema** | Obbligo di legge, come sopra |

Il varco **non** tratta dati biometrici né dati relativi alla salute.

### 3. Per cosa i dati non vengono usati

Il registro degli accessi **non** è usato per controllare presenze, orari o rendimento, né per procedimenti disciplinari, salvo che riguardino un incidente di sicurezza. Il titolare si impegna a questo limite anche se la legge consentirebbe usi più ampi una volta data l'informativa (art. 4, comma 3, Statuto dei lavoratori).

### 4. Come funziona il varco

- **Decisione automatica, con un responsabile a cui rivolgerti.** Il varco decide da solo se aprire, confrontando badge, PIN e turno con l'elenco degli autorizzati. Dopo 3 PIN errati il badge si blocca per qualche minuto, con attese crescenti; dopo 10 errori consecutivi si blocca finché il responsabile della biosicurezza non lo sblocca. Se il varco non ti fa entrare e pensi che sia un errore, rivolgiti al responsabile della biosicurezza, che verifica e può intervenire.
- **Funziona anche se la rete è guasta.** Gli eventi restano nel varco e vengono inviati al ritorno della rete.
- **Allarmi.** Tre PIN errati in dieci minuti con lo stesso badge generano un allarme per l'auditor della sicurezza: è il segnale tipico di un badge clonato. Se ti capita di sbagliare il PIN più volte, avvisa il responsabile della biosicurezza.

### 5. Chi vede i dati

- **Responsabile della biosicurezza:** l'elenco degli addetti e le credenziali.
- **Auditor interno della sicurezza, responsabile della biosicurezza e DPO:** il registro degli accessi, ciascuno con credenziali personali. Negli elenchi vedono solo uno pseudonimo abbreviato. Per vedere lo pseudonimo completo devono aprire un'**indagine motivata**: chi l'ha aperta, quando e perché resta registrato, e la consultazione viene annotata anche su una blockchain, con finalità e ruolo.
- **Medico competente:** riceve da chi indaga solo gli accessi utili a ricostruire un'esposizione; non consulta il registro direttamente.
- **Amministratori di sistema:** gestiscono i server, senza consultare il registro. I loro accessi ai sistemi sono a loro volta registrati, come prescrive il Garante.
- **Autorità sanitarie, giudiziarie o di polizia:** solo su richiesta legittima e per fatti specifici.

Nessun fornitore esterno tratta i dati per conto del titolare e **nessun dato viene trasferito fuori dall'Unione europea**.

### 6. La blockchain

Per dimostrare che il registro non è stato alterato, il sistema registra su una blockchain privata, gestita dal titolare in Italia, solo delle **impronte crittografiche** dei gruppi di eventi, calcolate con un valore segreto. Sulla blockchain **non ci sono dati personali**: né nomi, né pseudonimi, né orari dei tuoi ingressi. Alla scadenza della conservazione il valore segreto viene cancellato, e da quel momento l'impronta non è più collegabile a nulla.

### 7. Per quanto tempo

| Dati | Conservazione |
|---|---|
| Badge e PIN digitati | Solo per il tempo dell'ingresso, in memoria |
| Registro degli accessi | **12 mesi**, poi cancellazione automatica. In caso di indagine su un incidente, gli eventi che la riguardano possono essere conservati oltre, per il tempo necessario, con una decisione motivata e registrata |
| Credenziali e collegamento con la tua persona | Per tutta la durata dell'autorizzazione, poi **12 mesi dopo la revoca**, quando scadono anche gli ultimi accessi che potrebbero doverti essere attribuiti |
| Copie di sicurezza cifrate | Al massimo 30 giorni |

### 8. Sei obbligato a fornire i dati?

Sì, per entrare nel laboratorio: senza badge e PIN il varco non si apre, perché la legge impone di limitare l'accesso agli addetti autorizzati. Non devi fornire altri dati oltre a quelli indicati.

### 9. I tuoi diritti

Puoi chiedere in qualsiasi momento, scrivendo al DPO:

- **accesso** ai tuoi dati, compreso l'elenco dei tuoi ingressi registrati (art. 15 GDPR);
- **rettifica** di dati inesatti, per esempio un turno sbagliato (art. 16);
- **cancellazione**, nei casi previsti, ad esempio per dati conservati oltre i termini (art. 17);
- **limitazione** del trattamento, per esempio mentre si verifica l'esattezza di un dato (art. 18);
- **opposizione** al registro degli accessi per motivi legati alla tua situazione particolare (art. 21). Il titolare può proseguire solo se dimostra motivi legittimi cogenti, come la biosicurezza del laboratorio. L'opposizione non riguarda l'autorizzazione dell'accesso, che è un obbligo di legge.

Il diritto alla portabilità non si applica: i trattamenti non si basano sul consenso o su un contratto.

Rispondiamo entro un mese. Se ritieni che il trattamento violi il GDPR, puoi proporre **reclamo al Garante per la protezione dei dati personali** (www.garanteprivacy.it) o ricorrere all'autorità giudiziaria.

### 10. Sicurezza e incidenti

I dati sono protetti con misure tecniche e organizzative descritte nel documento sulle misure dell'art. 32: pseudonimi al posto dei nomi, firme digitali sugli eventi, comunicazioni cifrate, copie di sicurezza cifrate, accessi personali e registrati. Se si verificasse una violazione dei dati che presenta un rischio elevato per te, ti informeremo senza ingiustificato ritardo (art. 34 GDPR), come previsto dalla [procedura di gestione degli incidenti](07-procedure.md#1-gestione-degli-incidenti-e-delle-violazioni-dei-dati).

Ricevuta il ____________ Firma dell'addetto ____________

---

## Fonti

- Regolamento (UE) 2016/679 (GDPR), artt. 6, 12–18, 21, 34.
- Legge 20 maggio 1970, n. 300 (Statuto dei lavoratori), art. 4, comma 3.
- D.Lgs. 9 aprile 2008, n. 81 (TUSL), artt. 275, 278, 280 e Allegato XLVII.
- Garante per la protezione dei dati personali, provvedimento del 27 novembre 2008 sugli amministratori di sistema.
