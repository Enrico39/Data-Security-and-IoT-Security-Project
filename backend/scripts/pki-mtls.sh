#!/usr/bin/env bash
#
# Revoca dei certificati client mTLS e lista di revoca (CRL, RFC 5280) del broker.
#
# Uso (dalla cartella backend/, dopo scripts/setup-mtls.sh):
#   bash scripts/pki-mtls.sh crl            crea la CRL se manca, altrimenti la rigenera
#                                           con le revoche già registrate
#   bash scripts/pki-mtls.sh revoke <nome>  revoca il certificato client <nome> (es. gw-01),
#                                           rigenera la CRL e riavvia il broker se è attivo
#   bash scripts/pki-mtls.sh issue <nome>   emette un nuovo certificato client <nome> con la
#                                           CA esistente (per esempio dopo una revoca)
#   bash scripts/pki-mtls.sh list           elenca i certificati revocati
#
# Il broker (crlfile in infra/mosquitto/mosquitto-mtls.conf) rifiuta durante la
# negoziazione TLS i certificati elencati nella CRL. La CRL è firmata dalla
# chiave della CA, che resta in infra/pki/; nel container del broker si monta
# solo la CRL, che è pubblica. La CRL vale un anno, come i certificati:
# rigenerarla con "crl" prima della scadenza, altrimenti il broker rifiuta
# tutti i client.
#
# File, tutti esclusi da Git:
#   infra/pki/ca.cnf, index.txt, crlnumber   archivio delle revoche della CA
#   infra/pki/revocati/<nome>-<seriale>.crt   copia dei certificati revocati
#   infra/mosquitto/certs/crl.pem             CRL letta dal broker

set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CERTS_DIR="$BACKEND_DIR/infra/mosquitto/certs"
PKI_DIR="$BACKEND_DIR/infra/pki"
CA_KEY="$PKI_DIR/ca.key"
CA_CRT="$CERTS_DIR/ca.crt"
CNF="$PKI_DIR/ca.cnf"
CRL="$CERTS_DIR/crl.pem"
DAYS=365
CONTAINER=ac-mosquitto

umask 077

errore() {
  echo "Errore: $*" >&2
  exit 1
}

[ -f "$CA_KEY" ] && [ -f "$CA_CRT" ] || errore "manca la CA: eseguire prima bash scripts/setup-mtls.sh"

# Archivio minimo per "openssl ca": registra le revoche e numera le CRL.
prepara_archivio() {
  mkdir -p "$PKI_DIR/revocati"
  [ -f "$PKI_DIR/index.txt" ] || : > "$PKI_DIR/index.txt"
  [ -f "$PKI_DIR/crlnumber" ] || echo 01 > "$PKI_DIR/crlnumber"
  cat > "$CNF" <<EOF
[ ca ]
default_ca = ca_locale

[ ca_locale ]
database         = $PKI_DIR/index.txt
new_certs_dir    = $PKI_DIR/revocati
certificate      = $CA_CRT
private_key      = $CA_KEY
crlnumber        = $PKI_DIR/crlnumber
default_md       = sha256
default_crl_days = $DAYS
unique_subject   = no
policy           = policy_cn

[ policy_cn ]
commonName = supplied
EOF
}

genera_crl() {
  openssl ca -batch -config "$CNF" -gencrl -out "$CRL" 2>/dev/null
  chmod 644 "$CRL"
  echo "CRL aggiornata: $CRL ($(revocati | wc -l) certificati revocati, valida $DAYS giorni)"
}

# Righe dell'archivio con stato R (revocato).
revocati() {
  grep '^R' "$PKI_DIR/index.txt" || true
}

nome_valido() {
  [[ "$1" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || errore "nome non valido: '$1' (lettere minuscole, cifre e trattini)"
  [ "$1" != "ca" ] && [ "$1" != "server" ] || errore "'$1' non è un certificato client"
}

riavvia_broker() {
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER"; then
    echo "Riavvio il broker per caricare la nuova CRL (i client si ricollegano da soli)..."
    docker restart "$CONTAINER" >/dev/null
  else
    echo "Il broker non è attivo: userà la nuova CRL al prossimo avvio."
  fi
}

comando="${1:-}"
case "$comando" in
  crl)
    prepara_archivio
    genera_crl
    ;;

  revoke)
    nome="${2:-}"
    nome_valido "$nome"
    cert="$CERTS_DIR/$nome.crt"
    [ -f "$cert" ] || errore "manca $cert"
    prepara_archivio
    seriale="$(openssl x509 -in "$cert" -noout -serial | cut -d= -f2)"
    openssl ca -batch -config "$CNF" -revoke "$cert" -crl_reason keyCompromise 2>/dev/null
    # Il certificato revocato resta in archivio; la chiave locale si elimina.
    mv "$cert" "$PKI_DIR/revocati/$nome-$seriale.crt"
    rm -f "$CERTS_DIR/$nome.key"
    echo "Revocato $nome (seriale $seriale)."
    genera_crl
    riavvia_broker
    echo "Ricordarsi anche di togliere la chiave di firma del gateway da config/gateways.json"
    echo "e, per riammetterlo, di emettere un nuovo certificato: bash scripts/pki-mtls.sh issue $nome"
    ;;

  issue)
    nome="${2:-}"
    nome_valido "$nome"
    [ ! -f "$CERTS_DIR/$nome.crt" ] || errore "esiste già un certificato per $nome: revocarlo prima"
    key="$CERTS_DIR/$nome.key"
    openssl ecparam -name prime256v1 -genkey -noout -out "$key"
    chmod 600 "$key"
    ext="$(mktemp)"
    trap 'rm -f "$ext" "$CERTS_DIR/$nome.csr"' EXIT
    # Stesse estensioni dei certificati client di setup-mtls.sh.
    cat > "$ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=clientAuth
EOF
    openssl req -new -sha256 -key "$key" -subj "/CN=$nome" -out "$CERTS_DIR/$nome.csr"
    openssl x509 -req -sha256 -days "$DAYS" -in "$CERTS_DIR/$nome.csr" \
      -CA "$CA_CRT" -CAkey "$CA_KEY" -set_serial "0x$(openssl rand -hex 16)" \
      -extfile "$ext" -out "$CERTS_DIR/$nome.crt"
    chmod 644 "$CERTS_DIR/$nome.crt"
    echo "Emesso $CERTS_DIR/$nome.crt (CN=$nome, valido $DAYS giorni)."
    ;;

  list)
    prepara_archivio
    if [ -z "$(revocati)" ]; then
      echo "Nessun certificato revocato."
    else
      # Formato di index.txt: stato, scadenza, data di revoca, seriale, file, soggetto.
      # Le date sono nel formato AAMMGGhhmmssZ (UTC).
      revocati | awk -F'\t' '{ split($3, r, ","); d = r[1];
        printf "revocato il 20%s-%s-%s %s:%s UTC  seriale %s  %s\n",
          substr(d,1,2), substr(d,3,2), substr(d,5,2), substr(d,7,2), substr(d,9,2), $4, $6 }'
    fi
    ;;

  *)
    echo "Uso: bash scripts/pki-mtls.sh crl | revoke <nome> | issue <nome> | list" >&2
    exit 2
    ;;
esac
