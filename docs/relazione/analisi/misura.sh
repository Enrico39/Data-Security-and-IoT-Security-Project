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
#      (saltata se Docker non è attivo: restano i dati precedenti).
# Servono le dipendenze già installate in backend/ e blockchain/ (npm ci).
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

echo "1/6 Gas dei contratti"
(cd "$RADICE/blockchain" && npx hardhat run scripts/misura-gas.ts)

echo "2/6 Prova di inclusione"
(cd "$RADICE/backend" && node bench/misura-prove.js)

echo "3/6 Copie di sicurezza cifrate"
(cd "$RADICE/backend" && node bench/misura-copie.js)

echo "4/6 Simulazione della consegna degli eventi"
(cd "$RADICE/backend" && node bench/simula-consegna.js)

echo "5/6 Campagne d'attacco"
(cd "$RADICE/backend" && node bench/campagne-attacco.js)

if docker info >/dev/null 2>&1; then
  echo "6/6 Campagne d'attacco sul broker (Docker)"
  (cd "$RADICE/backend" && node bench/campagne-broker.js)
else
  echo "6/6 Saltata: Docker non è attivo (restano i dati precedenti di campagne-broker.csv)"
fi

echo "Dati aggiornati in docs/relazione/analisi/dati/. Ora: bash docs/relazione/analisi/genera.sh"
