#!/usr/bin/env bash
# Avvio rapido dello stack lato PC:
#   1. Container Docker (Mosquitto + MongoDB + Hyperledger Besu, con mTLS automatico se attivo in .env)
#   2. Attesa della prontezza di Mosquitto, MongoDB e Besu JSON-RPC
#   3. Dashboard Auditor React/Vite (http://127.0.0.1:5173, disattivabile con --no-frontend)
#   4. Backend Node.js in primo piano (Ctrl+C ferma backend e dashboard)
#
# Uso:
#   ./start-backend.sh                # Avvia Docker + Dashboard + Backend
#   ./start-backend.sh --no-frontend  # Avvia solo Docker + Backend
#   ./start-backend.sh --stop         # Ferma i container Docker (mantiene i dati nei volumi)

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
ENV_FILE="$BACKEND_DIR/.env"

START_FRONTEND=1
ACTION="start"

for arg in "$@"; do
  case "$arg" in
    --no-frontend)
      START_FRONTEND=0
      ;;
    --stop)
      ACTION="stop"
      ;;
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Opzione non riconosciuta: $arg (usa --help)" >&2
      exit 2
      ;;
  esac
done

# 1. Controllo prerequisiti
if ! command -v docker >/dev/null 2>&1; then
  echo "Errore: Docker non trovato nel PATH." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Errore: il demone Docker non è attivo. Apri Docker Desktop e riprova." >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "Errore: manca $ENV_FILE. Segui prima 'Prima configurazione' in backend/README.md." >&2
  exit 1
fi

# Rileva se mTLS è attivo in backend/.env senza stampare segreti
USE_MTLS=0
if grep -qE '^MQTT_URL=mqtts://' "$ENV_FILE"; then
  USE_MTLS=1
fi

COMPOSE_FILES=(-f docker-compose.yml)
MQTT_PORT=1884
if [ "$USE_MTLS" -eq 1 ] && [ -f "$BACKEND_DIR/docker-compose.mtls.yml" ]; then
  COMPOSE_FILES+=(-f docker-compose.mtls.yml)
  MQTT_PORT=8883
fi

if [ "$ACTION" = "stop" ]; then
  echo "==> Arresto container Docker (i dati nei volumi vengono mantenuti)..."
  (cd "$BACKEND_DIR" && docker compose "${COMPOSE_FILES[@]}" stop)
  echo "Fatto."
  exit 0
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Errore: Node.js/npm non trovati nel PATH (richiesto Node >= 22)." >&2
  exit 1
fi

if [ ! -d "$BACKEND_DIR/node_modules" ]; then
  echo "Errore: dipendenze backend mancanti. Esegui: (cd backend && npm ci --ignore-scripts)" >&2
  exit 1
fi

# 2. Avvio container Docker
if [ "$USE_MTLS" -eq 1 ]; then
  echo "==> Avvio Docker (Mosquitto mTLS :8883, MongoDB :27018, Besu :8545)..."
else
  echo "==> Avvio Docker (Mosquitto :1884, MongoDB :27018, Besu :8545)..."
fi
(cd "$BACKEND_DIR" && docker compose "${COMPOSE_FILES[@]}" up -d)

# 3. Attesa servizi
wait_tcp() {
  local name="$1"
  local port="$2"
  local retries=30
  for _ in $(seq 1 "$retries"); do
    if node -e "const n=require('node:net');const s=n.createConnection({host:'127.0.0.1',port:$port},()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),1000);" >/dev/null 2>&1; then
      echo "    [OK] $name pronto su 127.0.0.1:$port"
      return 0
    fi
    sleep 1
  done
  echo "Errore: timeout in attesa di $name su 127.0.0.1:$port" >&2
  exit 1
}

wait_besu() {
  local retries=45
  for _ in $(seq 1 "$retries"); do
    if curl -s -X POST http://127.0.0.1:8545 \
      -H 'Content-Type: application/json' \
      --data '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' \
      | grep -q '"result"'; then
      echo "    [OK] Besu JSON-RPC pronto su http://127.0.0.1:8545"
      return 0
    fi
    sleep 1
  done
  echo "Errore: timeout in attesa di Besu su http://127.0.0.1:8545" >&2
  exit 1
}

echo "==> Attesa prontezza servizi..."
wait_tcp "Mosquitto" "$MQTT_PORT"
wait_tcp "MongoDB" 27018
wait_besu

# 4. Avvio opzionale della Dashboard Auditor (frontend)
FRONTEND_PID=""
cleanup() {
  if [ -n "$FRONTEND_PID" ] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    echo ""
    echo "==> Chiusura dashboard frontend..."
    kill "$FRONTEND_PID" 2>/dev/null || true
    wait "$FRONTEND_PID" 2>/dev/null || true
  fi
  echo "==> Backend fermato. Per fermare anche Docker esegui: ./start-backend.sh --stop"
}
trap cleanup EXIT INT TERM

if [ "$START_FRONTEND" -eq 1 ]; then
  if ! grep -qE '^API_AUDITOR_TOKEN=.+' "$ENV_FILE"; then
    echo "==> Avviso: API_AUDITOR_TOKEN non impostato in backend/.env, salto avvio dashboard."
  elif [ ! -d "$FRONTEND_DIR/node_modules" ]; then
    echo "==> Avviso: dipendenze frontend mancanti (cd frontend && npm ci --ignore-scripts), salto avvio dashboard."
  else
    echo "==> Avvio Dashboard Auditor in background (http://127.0.0.1:5173)..."
    (cd "$FRONTEND_DIR" && npm run dev -- --host 127.0.0.1 >/tmp/ac-frontend.log 2>&1) &
    FRONTEND_PID=$!
  fi
fi

# 5. Avvio Backend Node.js in primo piano
echo "==> Avvio Backend Node.js (API su http://127.0.0.1:3001) — premi Ctrl+C per fermare."
echo ""
cd "$BACKEND_DIR"
npm start
