# Risultati dell'analisi del rischio classica

Generato da `rischio_classico.py` a partire da `classico-input.json`. Non modificare a mano: cambiare gli ingressi e rilanciare lo script.

| Livello di controllo | Prima del piano di trattamento | Con le misure attuate |
|---|---|---|
| Trattamenti elettronici | 0.538 | 0.654 |
| Trattamenti cartacei | 0.250 | 0.625 |

| Trattamento | Tipologia | I | P | Rischio inerente | Controllo prima | Residuo prima | Controllo dopo | Residuo dopo |
|---|---|---|---|---|---|---|---|---|
| T1 — Autorizzazione dell'accesso al laboratorio | elettronico | 3 | 4 | 12 (Medio-Alto) | 0.538 | 5.54 Basso (fascia Basso) | 0.654 | 4.15 Basso (fascia Basso) |
| T2 — Registro di audit degli accessi | elettronico | 3 | 4 | 12 (Medio-Alto) | 0.538 | 5.54 Basso (fascia Basso) | 0.654 | 4.15 Basso (fascia Basso) |
| T3 — Gestione degli addetti autorizzati e delle credenziali | cartaceo/elettronico | 3 | 2 | 6 (Basso) | 0.250 | 4.50 Basso (fascia Basso) | 0.625 | 2.25 Molto-Basso (fascia Trascurabile) |

## Controlli cambiati dal piano di trattamento

| Controllo | Prima | Dopo | Motivo |
|---|---|---|---|
| A.7 Sicurezza delle risorse umane | 0 | 0.5 | Informativa redatta (06-informativa.md); consegna e formazione sono misure organizzative dello scenario. |
| A.16 Gestione degli incidenti | 0.5 | 1 | Allarmi, indagini motivate e blocchi di conservazione collaudati, con procedura scritta di gestione degli incidenti e notifica delle violazioni (07-procedure.md). |
| A.18 Conformità | 0.5 | 1 | Registro, basi giuridiche, informativa, procedure e DPIA redatti; conservazione definita e attuata. |
| C.2 Periodico svolgimento delle attività di controllo | 0 | 0.5 | Riesame trimestrale dell'elenco degli addetti previsto dalla procedura 2.3; applicazione dello scenario. |
| C.3 Formale definizione dei controlli in policy/procedure | 0 | 1 | Gestione dell'elenco definita per iscritto: autorizzazione, revoca, riesame, cancellazione e custodia (07-procedure.md, procedura 2). |
