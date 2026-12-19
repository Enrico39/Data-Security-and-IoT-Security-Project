#!/usr/bin/env bash
# Avvio rapido dello stack lato PC:
#   1. Container Docker (Mosquitto + MongoDB + Hyperledger Besu, con mTLS automatico se attivo in .env)
#   2. Attesa della prontezza di Mosquitto, MongoDB e Besu JSON-RPC
#   3. Raccolta del registro accessi amministratori ogni 15 minuti (disattivabile con --no-admin-log)
#   4. Dashboard Auditor React/Vite (http://127.0.0.1:5173, disattivabile con --no-frontend)
#   5. Backend Node.js in primo piano (Ctrl+C ferma backend, dashboard e raccolta)
#
# Uso:
#   ./start-backend.sh                 # Avvia Docker + registro admin + Dashboard + Backend
#   ./start-backend.sh --no-frontend   # Senza dashboard
#   ./start-backend.sh --no-admin-log  # Senza raccolta del registro admin
#   ./start-backend.sh --stop          # Ferma i container Docker (mantiene i dati nei volumi)

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
ENV_FILE="$BACKEND_DIR/.env"

START_FRONTEND=1
START_ADMIN_LOG=1
ACTION="start"

for arg in "$@"; do
  case "$arg" in
    --no-frontend)
      START_FRONTEND=0
      ;;
    --no-admin-log)
      START_ADMIN_LOG=0
      ;;
    --stop)
      ACTION="stop"
      ;;
    -h|--help)
      sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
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

# Con mTLS il broker richiede la lista di revoca: sulle installazioni create
# prima della sua introduzione la si genera una volta dalla CA locale.
if [ "$USE_MTLS" -eq 1 ] && [ ! -f "$BACKEND_DIR/infra/mosquitto/certs/crl.pem" ]; then
  echo "==> Manca la lista di revoca dei certificati: la creo (scripts/pki-mtls.sh crl)..."
  (cd "$BACKEND_DIR" && bash scripts/pki-mtls.sh crl)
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

# 4. Processi in background: raccolta del registro admin e dashboard
ADMIN_LOG_PID=""
FRONTEND_PID=""
cleanup() {
  if [ -n "$ADMIN_LOG_PID" ] && kill -0 "$ADMIN_LOG_PID" 2>/dev/null; then
    echo ""
    echo "==> Chiusura raccolta registro admin..."
    kill "$ADMIN_LOG_PID" 2>/dev/null || true
    wait "$ADMIN_LOG_PID" 2>/dev/null || true
  fi
  if [ -n "$FRONTEND_PID" ] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    echo ""
    echo "==> Chiusura dashboard frontend..."
    kill "$FRONTEND_PID" 2>/dev/null || true
    wait "$FRONTEND_PID" 2>/dev/null || true
  fi
  echo "==> Backend fermato. Per fermare anche Docker esegui: ./start-backend.sh --stop"
}
trap cleanup EXIT INT TERM

# Registro degli accessi degli amministratori: processo separato dal backend,
# perché leggere log ed eventi di Docker equivale a pieni poteri sulla macchina.
if [ "$START_ADMIN_LOG" -eq 1 ]; then
  echo "==> Avvio raccolta registro accessi admin ogni 15 minuti (log: /tmp/ac-admin-log.log)..."
  (cd "$BACKEND_DIR" && exec node --env-file=.env scripts/admin-access-log.js --watch 15 >/tmp/ac-admin-log.log 2>&1) &
  ADMIN_LOG_PID=$!
fi

# La dashboard serve se esistono utenti nominativi o il token unico.
if [ "$START_FRONTEND" -eq 1 ]; then
  if [ ! -f "$BACKEND_DIR/infra/api-users.json" ] && ! grep -qE '^API_AUDITOR_TOKEN=.+' "$ENV_FILE"; then
    echo "==> Avviso: nessun utente della dashboard (npm run api-user) e API_AUDITOR_TOKEN assente, salto avvio dashboard."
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
