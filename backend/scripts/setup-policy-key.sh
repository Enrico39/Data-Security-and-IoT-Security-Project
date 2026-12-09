#!/usr/bin/env bash
#
# Genera la coppia di chiavi ECDSA P-256 dedicata alla firma delle policy
# (docs/event-schema.md §6) in backend/infra/policy/ (esclusa da Git).
#
# Uso (dalla cartella backend/):
#   bash scripts/setup-policy-key.sh

set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "$0")/.." && pwd)"
POLICY_DIR="$BACKEND_DIR/infra/policy"

umask 077
mkdir -p "$POLICY_DIR"

if [[ -f "$POLICY_DIR/policy.key" ]]; then
  echo "Chiave policy già presente in $POLICY_DIR/policy.key"
  exit 0
fi

openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$POLICY_DIR/policy.key"
chmod 600 "$POLICY_DIR/policy.key"
openssl pkey -in "$POLICY_DIR/policy.key" -pubout -out "$POLICY_DIR/policy_public.pem"
chmod 644 "$POLICY_DIR/policy_public.pem"

echo "Chiave di firma policy pronta:"
echo "  privata (solo backend): $POLICY_DIR/policy.key"
echo "  pubblica (da copiare sui gateway): $POLICY_DIR/policy_public.pem"
