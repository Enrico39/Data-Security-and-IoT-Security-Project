#!/usr/bin/env bash
# Controllo del contenuto del database con l'utente applicativo del backend.
#
# Stampa il numero di eventi salvati e il loro elenco (senza lo pseudonimo
# dell'operatore), gli indici, lo stato delle conferme, i lotti ancorati (senza
# il nonce), gli allarmi (senza lo pseudonimo) e verifica che l'utente applicativo NON possa leggere il database
# di amministrazione (minimo privilegio).
# Le credenziali sono lette da .env e passate al container senza comparire a schermo.
#
# Uso, dalla cartella backend/ con i servizi avviati: bash scripts/check-db.sh
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
docker exec -i -e MONGO_APP_DB -e MONGO_APP_USER -e MONGO_APP_PASSWORD ac-mongo sh -c '
  cat > /tmp/verifica.js &&
  mongosh --quiet "mongodb://127.0.0.1:27017/$MONGO_APP_DB" \
    -u "$MONGO_APP_USER" -p "$MONGO_APP_PASSWORD" --authenticationDatabase "$MONGO_APP_DB" \
    /tmp/verifica.js; status=$?; rm -f /tmp/verifica.js; exit $status' <<'EOF'
const d = db.getSiblingDB(process.env.MONGO_APP_DB);
print("eventi salvati:", d.events.countDocuments());
d.events.find().sort({ gateway_id: 1, seq: 1 }).forEach((e) =>
  print("  ", e.gateway_id, "seq", e.seq, e.envelope.event.type, "ricevuto", e.received_at.toISOString(),
    e.batch_id === null || e.batch_id === undefined ? "non ancorato" : `lotto ${e.batch_id}`));
print("indici:", d.events.getIndexes().map((i) => i.name).join(", "));
d.gateway_state.find({}, { _id: 0, gateway_id: 1, acked_up_to: 1 }).forEach((s) => print("stato:", JSON.stringify(s)));
const withEvents = d.batches.countDocuments({ event_count: { $gt: 0 } });
print("lotti:", d.batches.countDocuments(), `(con eventi: ${withEvents}, in sospeso: ${d.batches.countDocuments({ status: "pending" })}, cancellati: ${d.batches.countDocuments({ status: "erased" })})`);
d.batches.find({ event_count: { $gt: 0 } }, { _id: 0, nonce: 0 }).sort({ batch_id: -1 }).limit(5).forEach((b) =>
  print("  ", "lotto", b.batch_id, "finestra", b.window_id, "eventi", b.event_count, b.status, "blocco", b.block_number));
print("allarmi:", d.alerts.countDocuments(), `(aperti: ${d.alerts.countDocuments({ status: "open" })})`);
d.alerts.find({}, { _id: 0, subject: 0 }).sort({ updated_at: -1 }).limit(5).forEach((a) =>
  print("  ", a.type, "tentativi", a.count, "dal", a.first_ts, "al", a.last_ts,
    "gateway", [...new Set(a.events.map((e) => e.gateway_id))].join(","), a.status));
try {
  db.getSiblingDB("admin").getCollectionNames();
  print("accesso al database admin: CONSENTITO (problema!)");
} catch (err) {
  print("accesso al database admin: negato (corretto)");
}
EOF
