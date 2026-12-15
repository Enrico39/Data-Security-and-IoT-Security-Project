# Risultati dell'analisi del rischio fuzzy

Generato da `rischio_fuzzy.py` a partire da `fuzzy-input.json`. Non modificare a mano: cambiare gli ingressi e rilanciare lo script.

Le minacce sono ordinate per rischio prima del piano di trattamento. Le colonne "dopo" differiscono solo per le minacce su cui agiscono le misure del piano.

| Minaccia | Metriche CVSS | Fattibilità | Impatto prima | Rischio prima | Impatto dopo | Rischio dopo |
|---|---|---|---|---|---|---|
| M-16 — Indisponibilità di rete, broker, backend o Besu | V:A C:L P:N U:N | 2.835 | 1.5 | 7.40 Medio-Basso (fascia Basso) | 1.5 | 7.40 Medio-Basso (fascia Basso) |
| M-02 — Osservazione del PIN unita alla clonazione del badge | V:P C:H P:N U:N | 0.523 | 3.5 | 6.67 Medio-Basso (fascia Basso) | 3.5 | 6.67 Medio-Basso (fascia Basso) |
| M-04 — Furto o copia della microSD del gateway | V:P C:H P:L U:N | 0.381 | 3.5 | 6.67 Medio-Basso (fascia Basso) | 3.5 | 6.67 Medio-Basso (fascia Basso) |
| M-15 — Ingresso al seguito di un addetto autorizzato | V:P C:L P:N U:R | 0.667 | 3.5 | 6.67 Medio-Basso (fascia Basso) | 3.5 | 6.67 Medio-Basso (fascia Basso) |
| M-09 — Ripudio o condivisione di badge e PIN fra colleghi | V:P C:L P:L U:R | 0.487 | 3.0 | 5.33 Basso (fascia Basso) | 3.0 | 5.33 Basso (fascia Basso) |
| M-14 — Rientro dopo la revoca con gateway offline | V:P C:H P:L U:N | 0.381 | 3.0 | 5.33 Basso (fascia Basso) | 3.0 | 5.33 Basso (fascia Basso) |
| M-17 — Perdita del database | V:L C:L P:H U:N | 0.799 | 3.0 | 5.33 Basso (fascia Basso) | 1.5 | 1.33 Trascurabile (fascia Trascurabile) |
| M-03 — Tentativi a tappeto del PIN | V:P C:H P:N U:N | 0.523 | 2.5 | 4.00 Molto-Basso (fascia Trascurabile) | 2.5 | 4.00 Molto-Basso (fascia Trascurabile) |
| M-05 — Manomissione del collegamento seriale Arduino-Pi | V:P C:H P:L U:N | 0.381 | 2.5 | 4.00 Molto-Basso (fascia Trascurabile) | 2.5 | 4.00 Molto-Basso (fascia Trascurabile) |
| M-06 — Gateway falso collegato al broker | V:A C:H P:N U:N | 1.620 | 1.5 | 4.00 Molto-Basso (fascia Trascurabile) | 1.5 | 4.00 Molto-Basso (fascia Trascurabile) |
| M-12 — Amministratore infedele | V:L C:L P:H U:N | 0.799 | 2.5 | 4.00 Molto-Basso (fascia Trascurabile) | 2.0 | 2.67 Molto-Basso (fascia Trascurabile) |
| M-18 — Compromissione della chiave publisher di Besu | V:L C:H P:H U:N | 0.457 | 2.5 | 4.00 Molto-Basso (fascia Trascurabile) | 2.5 | 4.00 Molto-Basso (fascia Trascurabile) |
| M-11 — Re-identificazione dai dati sulla blockchain | V:A C:H P:L U:N | 1.182 | 1.5 | 3.39 Molto-Basso (fascia Trascurabile) | 1.5 | 3.39 Molto-Basso (fascia Trascurabile) |
| M-01 — Clonazione del badge MIFARE Classic | V:P C:L P:N U:N | 0.915 | 2.0 | 3.20 Molto-Basso (fascia Trascurabile) | 2.0 | 3.20 Molto-Basso (fascia Trascurabile) |
| M-13 — Blocco intenzionale del badge di un collega | V:P C:L P:N U:N | 0.915 | 2.0 | 3.20 Molto-Basso (fascia Trascurabile) | 2.0 | 3.20 Molto-Basso (fascia Trascurabile) |
| M-07 — Alterazione o cancellazione di eventi nel database | V:L C:L P:H U:N | 0.799 | 2.0 | 2.67 Molto-Basso (fascia Trascurabile) | 2.0 | 2.67 Molto-Basso (fascia Trascurabile) |
| M-10 — Consultazione impropria del registro dalla dashboard | V:L C:L P:H U:N | 0.799 | 2.0 | 2.67 Molto-Basso (fascia Trascurabile) | 1.5 | 1.33 Trascurabile (fascia Trascurabile) |
| M-08 — Ripetizione di eventi già inviati | V:A C:H P:L U:N | 1.182 | 1.0 | 2.10 Molto-Basso (fascia Trascurabile) | 1.0 | 2.10 Molto-Basso (fascia Trascurabile) |

## Minacce su cui agisce il piano di trattamento

- **M-10** (controllabilita 2 → 1): Token personali: ogni consultazione è attribuita alla persona e il token si revoca subito, senza toccare gli altri utenti (07-procedure.md, procedura 3).
- **M-12** (controllabilita 2 → 1): Testa del registro degli amministratori ancorata su Besu, creazioni e revoche degli utenti registrate, verifica settimanale e verifica annuale dell'operato: anche la cancellazione delle ultime voci viene rilevata (07-procedure.md, procedura 4).
- **M-17** (gravita 3 → 2, controllabilita 3 → 1): Backup cifrati giornalieri con prova mensile di ripristino verificata contro Besu: si perdono al più gli eventi successivi all'ultimo backup, e il ripristino segue una procedura collaudata (07-procedure.md, procedura 5).

## Regole attivate (prima del piano di trattamento)

- **M-01**: Limitato e Molto bassa → Molto basso (0.84); Limitato e Bassa → Basso (0.16)
- **M-02**: Significativo e Molto bassa → Basso (0.50); Massimo e Molto bassa → Medio (0.50)
- **M-03**: Limitato e Molto bassa → Molto basso (0.50); Significativo e Molto bassa → Basso (0.50)
- **M-04**: Significativo e Molto bassa → Basso (0.50); Massimo e Molto bassa → Medio (0.50)
- **M-05**: Limitato e Molto bassa → Molto basso (0.50); Significativo e Molto bassa → Basso (0.50)
- **M-06**: Trascurabile e Bassa → Molto basso (0.50); Limitato e Bassa → Basso (0.50)
- **M-07**: Limitato e Molto bassa → Molto basso (1.00)
- **M-08**: Trascurabile e Molto bassa → Trascurabile (0.17); Trascurabile e Bassa → Molto basso (0.83)
- **M-09**: Significativo e Molto bassa → Basso (1.00)
- **M-10**: Limitato e Molto bassa → Molto basso (1.00)
- **M-11**: Trascurabile e Molto bassa → Trascurabile (0.17); Trascurabile e Bassa → Molto basso (0.50); Limitato e Molto bassa → Molto basso (0.17); Limitato e Bassa → Basso (0.50)
- **M-12**: Limitato e Molto bassa → Molto basso (0.50); Significativo e Molto bassa → Basso (0.50)
- **M-13**: Limitato e Molto bassa → Molto basso (0.84); Limitato e Bassa → Basso (0.16)
- **M-14**: Significativo e Molto bassa → Basso (1.00)
- **M-15**: Significativo e Molto bassa → Basso (0.50); Massimo e Molto bassa → Medio (0.50)
- **M-16**: Trascurabile e Media → Basso (0.50); Trascurabile e Alta → Medio (0.21); Limitato e Media → Medio (0.50); Limitato e Alta → Medio-alto (0.21)
- **M-17**: Significativo e Molto bassa → Basso (1.00)
- **M-18**: Limitato e Molto bassa → Molto basso (0.50); Significativo e Molto bassa → Basso (0.50)

## Regole attivate con le misure attuate (solo minacce cambiate)

- **M-10**: Trascurabile e Molto bassa → Trascurabile (0.50); Limitato e Molto bassa → Molto basso (0.50)
- **M-12**: Limitato e Molto bassa → Molto basso (1.00)
- **M-17**: Trascurabile e Molto bassa → Trascurabile (0.50); Limitato e Molto bassa → Molto basso (0.50)
