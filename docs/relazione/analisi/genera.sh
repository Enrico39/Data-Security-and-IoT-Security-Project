#!/usr/bin/env bash
# Genera le figure della relazione in docs/relazione/figure/.
#
# Crea (la prima volta) un ambiente Python separato in analisi/.venv, escluso
# da Git, con le librerie di requirements.txt, poi esegue gli script dei grafici.
# Uso, da qualunque cartella:  bash docs/relazione/analisi/genera.sh
set -euo pipefail

QUI="$(cd "$(dirname "$0")" && pwd)"
VENV="$QUI/.venv"

if [ ! -x "$VENV/bin/python" ]; then
  echo "Creo l'ambiente Python in analisi/.venv ..."
  python3 -m venv "$VENV"
  "$VENV/bin/python" -m pip install --quiet --upgrade pip
fi
"$VENV/bin/python" -m pip install --quiet --only-binary=:all: -r "$QUI/requirements.txt"

echo "1/1 Grafici dell'analisi del rischio"
"$VENV/bin/python" "$QUI/grafici_rischio.py"

echo "Figure aggiornate in docs/relazione/figure/."
