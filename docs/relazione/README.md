# Relazione di progetto

Sorgenti LaTeX della relazione di gruppo. Il PDF non è nel repository: ognuno lo compila sul proprio PC.

## Struttura

| File | Contenuto | Chi lo scrive |
|---|---|---|
| `main.tex` | Impostazioni, frontespizio, elenco dei capitoli | tutti |
| `bibliografia.bib` | Fonti citate (norme, standard, RFC, NIST) | tutti |
| `capitoli/01-introduzione.tex`, `02-architettura.tex`, `11-conclusioni.tex` | Parti comuni, da rivedere insieme | tutti |
| `capitoli/03-terminale-gateway.tex` | Terminale Arduino e gateway Raspberry Pi | Enrico, Gabriel |
| `capitoli/04-broker.tex` … `10-verifiche.tex` | Broker, backend, blockchain, dashboard, amministrazione, protezione dei dati, verifiche | Raffaele |

## Compilare

Serve una distribuzione TeX (TeX Live o MiKTeX) con il pacchetto della lingua italiana. Dalla cartella `docs/relazione/`:

```bash
latexmk -pdf main.tex
```

In alternativa, senza `latexmk`:

```bash
pdflatex main.tex
bibtex main
pdflatex main.tex
pdflatex main.tex
```

Per cancellare i file intermedi: `latexmk -c`. File intermedi e PDF sono esclusi da Git (`.gitignore`).

## Regole di scrittura

- Descrivere solo le scelte finali e il loro perché, senza la storia dello sviluppo.
- I numeri (risultati dell'analisi del rischio, conteggi dei test) vengono dai file generati dagli script del repository, non scritti a mano.
- Nomi di file, comandi e identificatori con `\file{...}`; nelle didascalie usare `\texttt{...}`.
- Ogni fonte citata va aggiunta a `bibliografia.bib`.
