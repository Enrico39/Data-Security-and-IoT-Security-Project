#!/usr/bin/env bash
# Genera le figure della relazione in docs/relazione/figure/.
#
# I grafici del rischio vengono dai file JSON di docs/compliance/rischio/;
# quelli delle misure dai CSV in analisi/dati/, scritti da misura.sh.
# Crea (la prima volta) un ambiente Python separato in analisi/.venv, escluso
# da Git, con le librerie di requirements.txt, poi esegue gli script dei grafici.
# Uso, da qualunque cartella:  bash docs/relazione/analisi/genera.sh
set -euo pipefail

QUI="$(cd "$(dirname "$0")" && pwd)"
VENV="$QUI/.venv"

# Data fissa nei metadati dei PDF: a parità di dati, i file restano identici
# e Git non li vede come modificati.
export SOURCE_DATE_EPOCH=0

if [ ! -x "$VENV/bin/python" ]; then
  echo "Creo l'ambiente Python in analisi/.venv ..."
  python3 -m venv "$VENV"
  "$VENV/bin/python" -m pip install --quiet --upgrade pip
fi
"$VENV/bin/python" -m pip install --quiet --only-binary=:all: -r "$QUI/requirements.txt"

echo "1/2 Grafici dell'analisi del rischio"
"$VENV/bin/python" "$QUI/grafici_rischio.py"

if [ -f "$QUI/dati/gas.csv" ]; then
  echo "2/2 Grafici e tabelle delle misure (dati di misura.sh)"
  (cd "$QUI" && "$VENV/bin/python" grafici_misure.py)
else
  echo "2/2 Saltato: mancano i dati delle misure. Eseguire prima: bash docs/relazione/analisi/misura.sh"
fi

echo "Figure aggiornate in docs/relazione/figure/."
