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
| `figure/*.tex` | Disegni in TikZ (architettura, albero di Merkle), compilati insieme al testo | Raffaele |
| `figure/*.pdf` | Grafici generati dagli script di `analisi/`: non si modificano a mano | generati |
| `analisi/` | Script delle misure (`misura.sh`) e dei grafici (`genera.sh`, `grafici_rischio.py`, `grafici_misure.py`), librerie con versioni fissate (`requirements.txt`) | Raffaele |
| `analisi/dati/` | Risultati delle misure in CSV, scritti da `misura.sh`: non si modificano a mano | generati |

## Misure e figure

Le misure (gas dei contratti, prova di inclusione, copie cifrate, simulazione della consegna degli eventi) e le campagne d'attacco non richiedono Besu, MongoDB né il Raspberry Pi, ma servono le dipendenze installate in `backend/` e `blockchain/` (`npm ci`). Le misure sul PIN usano il codice del gateway: `misura.sh` crea la prima volta un ambiente Python in `gateway/bench/.venv` (escluso da Git) con le librerie di `gateway/bench/requirements.txt`. Solo la campagna sul broker richiede Docker attivo: avvia un Mosquitto di prova con la configurazione del progetto su `127.0.0.1:18883` (o sulla porta in `CAMPAGNA_MTLS_PORTA`), con una PKI temporanea, e alla fine cancella container e chiavi senza toccare i servizi del progetto; se Docker è spento viene saltata. Dalla radice del repository:

```bash
bash docs/relazione/analisi/misura.sh
```

Lo script salva i risultati in `analisi/dati/` e la descrizione del computer in `analisi/dati/ambiente.txt`: i tempi dipendono dal computer, i conteggi e le simulazioni no.

I grafici e le tabelle generate si ricavano dai dati del repository: quelli del rischio da `docs/compliance/rischio/*.json`, quelli delle misure da `analisi/dati/`. Dopo aver cambiato i dati, dalla radice del repository:

```bash
bash docs/relazione/analisi/genera.sh
```

La prima volta lo script crea un ambiente Python separato in `analisi/.venv` (escluso da Git) e vi installa le librerie di `requirements.txt`. Servono Python 3.9 o successivo e il modulo `venv` (su Ubuntu: `sudo apt install python3-venv`). I PDF e i file `.tex` generati in `figure/` (`tabella-gas.tex`, `tabella-campagne.tex`, `tabella-campagne-broker.tex`, `tabella-pin.tex`, `ambiente.tex`) vanno nel repository, così la relazione si compila anche senza rigenerarli.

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
- Si citano solo letteratura, norme e standard: nessun riferimento a lezioni, slide o laboratori del corso.
