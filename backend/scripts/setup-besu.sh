#!/usr/bin/env bash
#
# Prepara la rete Besu permissioned locale usata per l'ancoraggio dei lotti.
#
# Da eseguire una sola volta, dalla cartella backend, dopo aver creato .env:
#
#     bash scripts/setup-besu.sh
#
# Cosa fa:
#  1. genera due chiavi private Ethereum casuali: amministratore del contratto
#     e publisher (l'account del backend che registra i lotti);
#  2. ricava i relativi indirizzi con Besu;
#  3. genera con Besu il file genesis della rete QBFT a un validatore e la
#     chiave del nodo validatore;
#  4. scrive la lista degli account ammessi a inviare transazioni
#     (permissioning locale): solo amministratore e publisher;
#  5. aggiunge a .env l'URL della rete e le due chiavi private.
#
# File prodotti, tutti esclusi da Git e con permessi ristretti:
#   infra/besu/genesis.json            genesis della rete (indirizzi pubblici)
#   infra/besu/node.key                chiave privata del nodo validatore
#   infra/besu/permissions_config.toml account ammessi
#   .env                               BESU_RPC_URL e chiavi degli account
#
# Sullo schermo compaiono solo indirizzi pubblici, mai chiavi private.
#
# Besu viene eseguito dall'immagine Docker ufficiale, con l'utente corrente
# perché i file prodotti restino di sua proprietà. Per i test si può indicare
# un altro comando con la variabile BESU_CMD (per esempio un'installazione
# locale di Besu che legge i file da $WORK_DIR).

set -euo pipefail

# Versione fissata: va aggiornata insieme a docker-compose.yml.
BESU_IMAGE="${BESU_IMAGE:-hyperledger/besu:26.11.3}"
# Identificativo della catena privata, diverso da quelli delle reti pubbliche.
CHAIN_ID=20262

BACKEND_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BESU_DIR="$BACKEND_DIR/infra/besu"
ENV_FILE="$BACKEND_DIR/.env"
WORK_DIR="$BESU_DIR/work"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Manca $ENV_FILE: crearlo prima da .env.example." >&2
  exit 1
fi
if [[ -e "$BESU_DIR/genesis.json" ]] || grep -q '^BESU_' "$ENV_FILE"; then
  echo "La rete Besu risulta già configurata (genesis.json o variabili BESU_ in .env)." >&2
  echo "Per ricrearla da zero vedere la sezione Besu del README del backend." >&2
  exit 1
fi

# Tutti i file creati da qui in poi sono leggibili solo dal proprietario.
umask 077
rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT

if [[ -n "${BESU_CMD:-}" ]]; then
  BESU=($BESU_CMD)
  IN_CONTAINER="$WORK_DIR"
else
  BESU=(docker run --rm --user "$(id -u):$(id -g)" -v "$WORK_DIR:/work" -w /work "$BESU_IMAGE")
  IN_CONTAINER=/work
fi

# Genera una chiave privata secp256k1 casuale da 32 byte, in esadecimale.
# (La probabilità che superi l'ordine della curva è circa 2^-128.)
new_key() { openssl rand -hex 32; }

# Ricava l'indirizzo Ethereum da un file di chiave privata nella cartella di lavoro.
address_of() {
  "${BESU[@]}" public-key export-address --node-private-key-file="$IN_CONTAINER/$1" 2>/dev/null \
    | grep -oE '0x[0-9a-fA-F]{40}' | tail -n 1
}

new_key > "$WORK_DIR/admin.key"
new_key > "$WORK_DIR/publisher.key"
ADMIN_ADDRESS="$(address_of admin.key)"
PUBLISHER_ADDRESS="$(address_of publisher.key)"
if [[ -z "$ADMIN_ADDRESS" || -z "$PUBLISHER_ADDRESS" ]]; then
  echo "Impossibile ricavare gli indirizzi con Besu." >&2
  exit 1
fi

# Configurazione della rete: QBFT, blocchi ogni 2 s, gas a costo zero, fork
# attivi fino a Osaka (il bersaglio predefinito di solc 0.8.34). I due account
# non hanno saldo: con prezzo del gas zero non serve.
cat > "$WORK_DIR/qbftConfigFile.json" <<EOF
{
  "genesis": {
    "config": {
      "chainId": $CHAIN_ID,
      "berlinBlock": 0,
      "londonBlock": 0,
      "shanghaiTime": 0,
      "cancunTime": 0,
      "pragueTime": 0,
      "osakaTime": 0,
      "zeroBaseFee": true,
      "qbft": { "blockperiodseconds": 2, "epochlength": 30000, "requesttimeoutseconds": 4 }
    },
    "nonce": "0x0",
    "timestamp": "0x0",
    "gasLimit": "0x1fffffffffffff",
    "difficulty": "0x1",
    "mixHash": "0x63746963616c2062797a616e74696e65206661756c7420746f6c6572616e6365",
    "coinbase": "0x0000000000000000000000000000000000000000",
    "alloc": {
      "${ADMIN_ADDRESS#0x}": { "balance": "0x0" },
      "${PUBLISHER_ADDRESS#0x}": { "balance": "0x0" }
    }
  },
  "blockchain": { "nodes": { "generate": true, "count": 1 } }
}
EOF

"${BESU[@]}" operator generate-blockchain-config \
  --config-file="$IN_CONTAINER/qbftConfigFile.json" \
  --to="$IN_CONTAINER/network" \
  --private-key-file-name=key > /dev/null 2>&1

NODE_KEY="$(find "$WORK_DIR/network/keys" -name key -type f | head -n 1)"
if [[ ! -f "$WORK_DIR/network/genesis.json" || -z "$NODE_KEY" ]]; then
  echo "Besu non ha generato genesis e chiave del nodo." >&2
  exit 1
fi
VALIDATOR_ADDRESS="$(basename "$(dirname "$NODE_KEY")")"

install -m 0600 "$WORK_DIR/network/genesis.json" "$BESU_DIR/genesis.json"
install -m 0600 "$NODE_KEY" "$BESU_DIR/node.key"
cat > "$BESU_DIR/permissions_config.toml" <<EOF
# Account ammessi a inviare transazioni: amministratore e publisher del backend.
accounts-allowlist=["$ADMIN_ADDRESS", "$PUBLISHER_ADDRESS"]
EOF
chmod 0600 "$BESU_DIR/permissions_config.toml"

{
  echo ""
  echo "# Rete Besu locale, generata da scripts/setup-besu.sh."
  echo "BESU_RPC_URL=http://127.0.0.1:8545"
  echo "BESU_ADMIN_PRIVATE_KEY=0x$(cat "$WORK_DIR/admin.key")"
  echo "BESU_PUBLISHER_PRIVATE_KEY=0x$(cat "$WORK_DIR/publisher.key")"
} >> "$ENV_FILE"

echo "Rete Besu configurata (chainId $CHAIN_ID)."
echo "  validatore:     $VALIDATOR_ADDRESS"
echo "  amministratore: $ADMIN_ADDRESS"
echo "  publisher:      $PUBLISHER_ADDRESS"
echo "Chiavi private salvate in .env; genesis, chiave del nodo e permessi in infra/besu/."
