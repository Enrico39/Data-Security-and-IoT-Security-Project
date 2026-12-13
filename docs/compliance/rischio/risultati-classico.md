# Risultati dell'analisi del rischio classica

Generato da `rischio_classico.py` a partire da `classico-input.json`. Non modificare a mano: cambiare gli ingressi e rilanciare lo script.

- Livello di controllo dei trattamenti elettronici: **0.538**
- Livello di controllo dei trattamenti cartacei: **0.250**

| Trattamento | Tipologia | I | P | Rischio inerente | Controllo | Rischio residuo | Livello residuo |
|---|---|---|---|---|---|---|---|
| T1 — Autorizzazione dell'accesso al laboratorio | elettronico | 3 | 4 | 12 (Medio-Alto) | 0.538 | 5.54 | Basso (fascia Basso) |
| T2 — Registro di audit degli accessi | elettronico | 3 | 4 | 12 (Medio-Alto) | 0.538 | 5.54 | Basso (fascia Basso) |
| T3 — Gestione degli addetti autorizzati e delle credenziali | cartaceo/elettronico | 3 | 2 | 6 (Basso) | 0.250 | 4.50 | Basso (fascia Basso) |
