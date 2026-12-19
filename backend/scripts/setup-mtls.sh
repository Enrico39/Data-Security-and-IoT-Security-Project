#!/usr/bin/env bash
#
# Genera la PKI locale ECDSA P-256 per MQTT con TLS 1.3 e mTLS.
#
# Uso (dalla cartella backend/):
#   bash scripts/setup-mtls.sh [IP_LAN_DEL_PC ...]
#
# Produce, in cartelle escluse da Git:
#
#   backend/infra/pki/ca.key       chiave privata della CA locale (ECDSA P-256).
#                                  Serve solo a firmare i certificati: non viene
#                                  mai montata in un container né copiata sul Pi.
#
#   backend/infra/mosquitto/certs/
#     ca.crt                       certificato della CA (pubblico)
#     server.crt / server.key      certificato del broker (SAN: localhost, 127.0.0.1 + IP LAN)
#     backend.crt / backend.key    certificato client del backend (CN=backend)
#     gw-01.crt / gw-01.key        certificato client del gateway gw-01 (CN=gw-01)
#     gw-02.crt / gw-02.key        certificato client del gateway gw-02 (CN=gw-02)
#     crl.pem                      lista di revoca della CA, vuota (scripts/pki-mtls.sh)
#
# Nel container del broker vengono montati solo ca.crt, server.crt,
# server.key e la CRL pubblica (docker-compose.mtls.yml): una compromissione del broker non
# espone né la chiave della CA né le chiavi dei client (separazione delle
# chiavi, NIST SP 800-57 parte 1).
#
# Tutte le chiavi private hanno permessi ristretti; server.key è intestata
# all'utente mosquitto nel container Docker per consentire la lettura sicura.

set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CERTS_DIR="$BACKEND_DIR/infra/mosquitto/certs"
PKI_DIR="$BACKEND_DIR/infra/pki"
CA_KEY="$PKI_DIR/ca.key"
DAYS=365

umask 077
mkdir -p "$CERTS_DIR" "$PKI_DIR"
chmod 700 "$PKI_DIR"

# Una chiave della CA lasciata da una versione precedente dello script nella
# cartella montata nel broker viene eliminata: la nuova CA la sostituisce.
rm -f "$CERTS_DIR/ca.key"

# Costruzione lista SAN per il certificato del broker.
SAN_ENTRIES=("DNS:localhost" "IP:127.0.0.1")
for arg in "$@"; do
  if [[ "$arg" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    SAN_ENTRIES+=("IP:$arg")
  else
    SAN_ENTRIES+=("DNS:$arg")
  fi
done
SAN_LIST="$(IFS=,; echo "${SAN_ENTRIES[*]}")"

gen_ec_key() {
  openssl ecparam -name prime256v1 -genkey -noout -out "$1"
  chmod 600 "$1"
}

echo "1/6 Genero CA locale ECDSA P-256..."
gen_ec_key "$CA_KEY"
openssl req -x509 -new -sha256 -days "$DAYS" \
  -key "$CA_KEY" \
  -subj "/CN=AccessControl-Local-CA/O=UniSA-IoT-DataSec" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out "$CERTS_DIR/ca.crt"
chmod 644 "$CERTS_DIR/ca.crt"

echo "2/6 Genero certificato server Mosquitto (SAN: $SAN_LIST)..."
gen_ec_key "$CERTS_DIR/server.key"
openssl req -new -sha256 \
  -key "$CERTS_DIR/server.key" \
  -subj "/CN=mosquitto" \
  -out "$CERTS_DIR/server.csr"

cat > "$CERTS_DIR/server.ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$SAN_LIST
EOF

openssl x509 -req -sha256 -days "$DAYS" \
  -in "$CERTS_DIR/server.csr" \
  -CA "$CERTS_DIR/ca.crt" -CAkey "$CA_KEY" -CAcreateserial \
  -extfile "$CERTS_DIR/server.ext" \
  -out "$CERTS_DIR/server.crt"
chmod 644 "$CERTS_DIR/server.crt"
rm -f "$CERTS_DIR/server.csr" "$CERTS_DIR/server.ext"

gen_client_cert() {
  local cn="$1"
  gen_ec_key "$CERTS_DIR/$cn.key"
  openssl req -new -sha256 \
    -key "$CERTS_DIR/$cn.key" \
    -subj "/CN=$cn" \
    -out "$CERTS_DIR/$cn.csr"

  cat > "$CERTS_DIR/$cn.ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=clientAuth
EOF

  openssl x509 -req -sha256 -days "$DAYS" \
    -in "$CERTS_DIR/$cn.csr" \
    -CA "$CERTS_DIR/ca.crt" -CAkey "$CA_KEY" -CAcreateserial \
    -extfile "$CERTS_DIR/$cn.ext" \
    -out "$CERTS_DIR/$cn.crt"
  chmod 644 "$CERTS_DIR/$cn.crt"
  rm -f "$CERTS_DIR/$cn.csr" "$CERTS_DIR/$cn.ext"
}

echo "3/6 Genero certificato client backend (CN=backend)..."
gen_client_cert "backend"

echo "4/6 Genero certificati client gateway (CN=gw-01, CN=gw-02)..."
gen_client_cert "gw-01"
gen_client_cert "gw-02"

echo "5/6 Creo la lista di revoca (CRL) vuota per la nuova CA..."
# Le revoche della CA precedente non valgono per la nuova.
rm -f "$PKI_DIR"/index.txt* "$PKI_DIR"/crlnumber* "$PKI_DIR/ca.cnf"
rm -rf "$PKI_DIR/revocati"
bash "$BACKEND_DIR/scripts/pki-mtls.sh" crl

echo "6/6 Imposto permessi di lettura per il container Mosquitto..."
docker run --rm --entrypoint sh \
  -v "$CERTS_DIR:/c" \
  eclipse-mosquitto:2.1.2-alpine -c '
    chown mosquitto:mosquitto /c/server.key /c/server.crt /c/ca.crt &&
    chmod 0600 /c/server.key &&
    chmod 0644 /c/server.crt /c/ca.crt'

rm -f "$CERTS_DIR/ca.srl"

echo "PKI mTLS pronta in $CERTS_DIR (SAN server: $SAN_LIST)."
echo "Avvia Mosquitto con mTLS:"
echo "  docker compose -f docker-compose.yml -f docker-compose.mtls.yml up -d"
