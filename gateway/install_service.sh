#!/usr/bin/env bash
# Installa e abilita il servizio systemd ac-gateway sul Raspberry Pi Zero W,
# in modo che main.py parta automaticamente al boot (anche senza Wi-Fi/SSH).
#
# Uso (dalla cartella gateway/):
#   bash install_service.sh
#   bash install_service.sh --uninstall

set -euo pipefail

SERVICE_NAME="ac-gateway.service"
TARGET_PATH="/etc/systemd/system/$SERVICE_NAME"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE_PATH="$SCRIPT_DIR/ac-gateway.service.template"

if [ "${1:-}" = "--uninstall" ]; then
  echo "==> Rimozione di $SERVICE_NAME..."
  sudo systemctl disable --now "$SERVICE_NAME" 2>/dev/null || true
  sudo rm -f "$TARGET_PATH"
  sudo systemctl daemon-reload
  echo "Servizio rimosso."
  exit 0
fi

if [ "$(id -u)" -eq 0 ]; then
  echo "Errore: esegui questo script come utente normale del Pi (non con sudo direttamente)." >&2
  exit 1
fi

if [ ! -f "$TEMPLATE_PATH" ]; then
  echo "Errore: manca $TEMPLATE_PATH" >&2
  exit 1
fi

if [ ! -x "$SCRIPT_DIR/.venv/bin/python" ]; then
  echo "Errore: manca $SCRIPT_DIR/.venv/bin/python. Esegui prima: bash setup_pi.sh" >&2
  exit 1
fi

echo "==> Generazione e installazione di $TARGET_PATH (utente: $USER, dir: $SCRIPT_DIR)..."
sed \
  -e "s|__USER__|$USER|g" \
  -e "s|__GATEWAY_DIR__|$SCRIPT_DIR|g" \
  "$TEMPLATE_PATH" | sudo tee "$TARGET_PATH" >/dev/null

sudo chmod 644 "$TARGET_PATH"
sudo systemctl daemon-reload
sudo systemctl enable --now "$SERVICE_NAME"

echo ""
echo "================================================================"
echo " Servizio $SERVICE_NAME installato e avviato!"
echo "================================================================"
echo " Comandi utili:"
echo "   Stato:    sudo systemctl status $SERVICE_NAME"
echo "   Log live: journalctl -u $SERVICE_NAME -f"
echo "   Riavvio:  sudo systemctl restart $SERVICE_NAME"
echo "   Stop:     sudo systemctl stop $SERVICE_NAME"
echo "   Rimuovi:  bash install_service.sh --uninstall"
echo "================================================================"
