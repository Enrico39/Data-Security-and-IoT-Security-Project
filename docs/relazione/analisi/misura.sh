#!/usr/bin/env bash
# Esegue le misure della relazione e salva i dati in docs/relazione/analisi/dati/.
#
# Misure (niente Besu, MongoDB o Raspberry Pi; solo la 6 usa Docker):
#   1. gas delle funzioni dei contratti, sulla rete simulata di Hardhat;
#   2. prova di inclusione al crescere del lotto (moduli del backend);
#   3. dimensione e tempi delle copie di sicurezza cifrate (moduli del backend);
#   4. simulazione Monte Carlo della consegna degli eventi (modulo di ricezione del backend);
#   5. campagne d'attacco ripetute contro il codice del backend;
#   6. campagne d'attacco contro un broker Mosquitto di prova con mTLS, in Docker
#      (saltata se Docker non è attivo: restano i dati precedenti);
#   7. resistenza del PIN con il codice del gateway: blocchi alla porta e ricerca
#      offline con Argon2id e SHA-256 (ambiente Python in gateway/bench/.venv).
# Servono le dipendenze già installate in backend/ e blockchain/ (npm ci) e Python 3
# con il modulo venv.
# Uso, da qualunque cartella:  bash docs/relazione/analisi/misura.sh
set -euo pipefail

QUI="$(cd "$(dirname "$0")" && pwd)"
RADICE="$(cd "$QUI/../../.." && pwd)"
DATI="$QUI/dati"
mkdir -p "$DATI"

# Descrizione del computer su cui girano le misure: i tempi dipendono da questo.
node -e '
const os = require("os");
const cpu = os.cpus()[0].model.replace(/\s+/g, " ").trim();
const ram = Math.round(os.totalmem() / 2 ** 30);
console.log(`${cpu}, ${os.cpus().length} thread, ${ram} GB di RAM, Node.js ${process.version}`);
' > "$DATI/ambiente.txt"
echo "Computer: $(cat "$DATI/ambiente.txt")"

echo "1/7 Gas dei contratti"
(cd "$RADICE/blockchain" && npx hardhat run scripts/misura-gas.ts)

echo "2/7 Prova di inclusione"
(cd "$RADICE/backend" && node bench/misura-prove.js)

echo "3/7 Copie di sicurezza cifrate"
(cd "$RADICE/backend" && node bench/misura-copie.js)

echo "4/7 Simulazione della consegna degli eventi"
(cd "$RADICE/backend" && node bench/simula-consegna.js)

echo "5/7 Campagne d'attacco"
(cd "$RADICE/backend" && node bench/campagne-attacco.js)

if docker info >/dev/null 2>&1; then
  echo "6/7 Campagne d'attacco sul broker (Docker)"
  (cd "$RADICE/backend" && node bench/campagne-broker.js)
else
  echo "6/7 Saltata: Docker non è attivo (restano i dati precedenti di campagne-broker.csv)"
fi

echo "7/7 Resistenza del PIN (codice del gateway)"
VENV_PIN="$RADICE/gateway/bench/.venv"
if [ ! -x "$VENV_PIN/bin/python" ]; then
  python3 -m venv "$VENV_PIN"
  "$VENV_PIN/bin/python" -m pip install --quiet --upgrade pip
fi
"$VENV_PIN/bin/python" -m pip install --quiet --only-binary=:all: -r "$RADICE/gateway/bench/requirements.txt"
(cd "$RADICE/gateway" && "$VENV_PIN/bin/python" bench/misura_pin.py)

echo "Dati aggiornati in docs/relazione/analisi/dati/. Ora: bash docs/relazione/analisi/genera.sh"
