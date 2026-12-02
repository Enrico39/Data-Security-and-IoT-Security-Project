#!/usr/bin/env bash
# Setup automatico e idempotente del gateway su Raspberry Pi Zero W (Debian/Raspberry Pi OS).
# Uso (dalla cartella gateway/):
#   bash setup_pi.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> 1/6 Controllo permessi seriale/GPIO..."
NEED_RELOGIN=0
for grp in dialout gpio; do
  if getent group "$grp" >/dev/null 2>&1 && ! id -nG "$USER" | grep -qw "$grp"; then
    sudo usermod -aG "$grp" "$USER"
    NEED_RELOGIN=1
    echo "    Aggiunto $USER al gruppo $grp (richiede nuovo login)."
  fi
done

echo "==> 2/6 Installazione pacchetti di sistema precompilati (apt)..."
sudo apt-get update -qq
sudo apt-get install -y \
  python3-serial \
  python3-cryptography \
  python3-argon2 \
  python3-paho-mqtt \
  python3-gpiozero \
  python3-venv

echo "==> 3/6 Creazione virtualenv locale (.venv) e installazione rfc8785..."
if [ ! -x ".venv/bin/python" ]; then
  python3 -m venv --system-site-packages .venv
fi
.venv/bin/pip install -q -r requirements.txt

echo "==> 4/6 Configurazione .env (permessi 0600)..."
if [ ! -f ".env" ]; then
  umask 077
  cp .env.example .env
  umask 022
  echo "    Creato .env da .env.example."
else
  chmod 600 .env
  echo "    .env gia presente, lasciato invariato."
fi

echo "==> 5/6 Inizializzazione chiavi locali, SQLite e policy demo..."
.venv/bin/python provision.py init

echo "==> 6/6 Verifica automatica (test senza hardware)..."
.venv/bin/python -m unittest discover -s tests -v

echo ""
echo "================================================================"
echo " Setup del gateway completato!"
echo "================================================================"

PORT="$(ls /dev/ttyACM* /dev/ttyUSB* 2>/dev/null | head -n 1 || true)"
if [ -n "$PORT" ]; then
  echo " Arduino rilevato su: $PORT"
  echo " (Se diverso da /dev/ttyACM0, aggiorna SERIAL_PORT in .env o usa SERIAL_PORT=$PORT)"
else
  echo " Nessun Arduino rilevato via USB al momento (collegalo alla porta USB dati del Pi)."
fi

if [ "$NEED_RELOGIN" -eq 1 ]; then
  echo ""
  echo " ATTENZIONE: esci e rientra in SSH (o riavvia) per attivare i nuovi gruppi dialout/gpio."
fi

echo ""
echo " Prossimi passi:"
echo "   1) Registra il badge di prova:"
echo "      .venv/bin/python provision.py add-operator --id op-01 --uid <UID_HEX> --pin 1234 --role technician"
echo "   2) Avvia il gateway:"
echo "      .venv/bin/python main.py"
echo "================================================================"
