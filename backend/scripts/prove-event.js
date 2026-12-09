/**
 * @file Prova di inclusione di un evento e verifica contro il registro on-chain.
 *
 * Uso, dalla cartella backend, con MongoDB e Besu attivi:
 *
 *     npm run prove -- <gateway_id> <seq> [--tamper]
 *
 * Passi:
 *  1. costruisce dal database la prova di inclusione dell'evento;
 *  2. la verifica in modo indipendente (foglia → radice → commitment);
 *  3. legge il lotto dal contratto AuditAnchor e confronta i commitment;
 *  4. notifica al registro l'accesso, con finalità AUDIT_SICUREZZA e ruolo
 *     AUDITOR (consultare un evento è un accesso ai dati del lotto).
 *
 * Con --tamper ripete la verifica dopo aver alterato l'evento (tipo cambiato
 * in ACCESS_GRANTED o ACCESS_DENIED): la prova deve fallire.
 *
 * Il nonce e il contenuto dell'evento non vengono stampati.
 */

import { BesuAnchorRegistry } from '../src/anchor/registry.js';
import { buildEventProof, verifyEventProof } from '../src/anchor/proof.js';
import { loadConfig } from '../src/config.js';
import { MongoEventStore } from '../src/store/mongo-store.js';

const [gatewayId, seqText, flag] = process.argv.slice(2);
const seq = Number(seqText);
if (!gatewayId || !Number.isSafeInteger(seq) || seq < 1) {
  console.error('Uso: npm run prove -- <gateway_id> <seq> [--tamper]');
  process.exit(2);
}

const config = loadConfig(process.env);
if (!config.anchor) {
  console.error('Ancoraggio non configurato: manca ANCHOR_ADDRESS in .env');
  process.exit(2);
}

/** Numero di controlli falliti. */
let failures = 0;

/**
 * Stampa l'esito di un controllo.
 * @param {string} description
 * @param {boolean} ok
 */
function check(description, ok) {
  console.log(`${ok ? 'OK    ' : 'ERRORE'} ${description}`);
  if (!ok) failures += 1;
}

const { store, client } = await MongoEventStore.connect(config.mongo.uri, config.mongo.dbName);
try {
  const registry = new BesuAnchorRegistry(config.anchor);
  const windowMs = Number(await registry.windowSeconds()) * 1000;

  const proof = await buildEventProof(store, windowMs, gatewayId, seq);
  console.log(`Evento ${gatewayId}/${seq}: lotto ${proof.batchId}, finestra ${proof.windowId}, `
    + `posizione ${proof.leafIndex + 1} di ${proof.eventCount}, prova di ${proof.path.length} hash`);

  const local = verifyEventProof(proof);
  check('prova verificata: foglia → radice → commitment', local.ok);

  const onChain = await registry.getBatch(BigInt(proof.batchId));
  check('commitment uguale a quello registrato su Besu', onChain.commitment.toLowerCase() === local.commitment);
  check(`lotto ${onChain.status === 'active' ? 'attivo' : onChain.status} nel registro`, onChain.status === 'active');

  if (flag === '--tamper') {
    const altered = structuredClone(proof);
    altered.envelope.event.type = proof.envelope.event.type === 'ACCESS_GRANTED' ? 'ACCESS_DENIED' : 'ACCESS_GRANTED';
    const result = verifyEventProof(altered);
    check(`evento alterato (type → ${altered.envelope.event.type}) respinto dalla verifica`, !result.ok);
  }

  const receipt = await registry.notifyAccess(BigInt(proof.batchId), 'AUDIT_SICUREZZA', 'AUDITOR');
  check(`accesso notificato al registro (blocco ${receipt.blockNumber})`, true);
} catch (err) {
  check(err.message, false);
} finally {
  await client.close();
}

console.log(failures === 0 ? '\nVerifica superata.' : `\n${failures} controlli falliti.`);
process.exitCode = failures === 0 ? 0 : 1;
