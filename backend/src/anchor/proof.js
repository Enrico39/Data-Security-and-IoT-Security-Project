/**
 * @file Prova di inclusione di un singolo evento in un lotto ancorato.
 *
 * La prova permette a un auditor autorizzato di controllare che un evento
 * faccia parte di un lotto registrato on-chain senza vedere gli altri eventi
 * del lotto: bastano la busta dell'evento, la sua posizione, gli hash
 * fratelli, il nonce, il numero di eventi e la finestra. Con questi dati si
 * ricalcolano radice e commitment e si confronta il commitment con il registro.
 *
 * La prova contiene il nonce del lotto, che rende il commitment ricollegabile:
 * va consegnata solo a chi è autorizzato a consultare gli eventi, e ogni
 * consultazione va notificata al registro (notifyAccess).
 */

import { batchCommitment, inclusionProof, leafHash, merkleRoot, rootFromInclusionProof } from './merkle.js';

/**
 * Prova di inclusione.
 * @typedef {object} EventProof
 * @property {object} envelope - Busta dell'evento.
 * @property {number} batchId
 * @property {number} windowId
 * @property {number} leafIndex - Posizione dell'evento nel lotto, da 0.
 * @property {number} eventCount - Numero di eventi del lotto.
 * @property {string[]} path - Hash fratelli esadecimali, dal basso verso l'alto.
 * @property {string} nonce - Nonce del lotto, esadecimale.
 * @property {string} commitment - Commitment atteso, con prefisso 0x.
 */

/**
 * Costruisce la prova di inclusione di un evento archiviato e ancorato.
 * @param {object} store - Archivio con findEvent, batchByWindow ed eventsReceivedBetween.
 * @param {number} windowMs - Durata delle finestre in millisecondi.
 * @param {string} gatewayId
 * @param {number} seq
 * @returns {Promise<EventProof>}
 * @throws {Error} Se l'evento non esiste, non è ancora ancorato o i dati del
 *         lotto nel database non sono coerenti.
 */
export async function buildEventProof(store, windowMs, gatewayId, seq) {
  const event = await store.findEvent(gatewayId, seq);
  if (!event) {
    throw new Error(`evento ${gatewayId}/${seq} non trovato (inesistente o cancellato alla scadenza della conservazione)`);
  }
  const windowId = Math.floor(event.receivedAt.getTime() / windowMs);
  const batch = await store.batchByWindow(windowId);
  if (!batch || batch.status !== 'anchored') throw new Error(`evento ${gatewayId}/${seq} non ancora ancorato`);

  const from = new Date(windowId * windowMs);
  const to = new Date((windowId + 1) * windowMs);
  const events = await store.eventsReceivedBetween(from, to);
  const leaves = events.map((e) => leafHash(e.envelope));
  const leafIndex = events.findIndex((e) => e.gatewayId === gatewayId && e.seq === seq);

  // Il database deve riprodurre esattamente il lotto registrato.
  if (leaves.length !== batch.eventCount || merkleRoot(leaves).toString('hex') !== batch.root) {
    throw new Error(`il contenuto della finestra ${windowId} non corrisponde al lotto ${batch.batchId}`);
  }

  return {
    envelope: event.envelope,
    batchId: batch.batchId,
    windowId,
    leafIndex,
    eventCount: batch.eventCount,
    path: inclusionProof(leaves, leafIndex).map((h) => h.toString('hex')),
    nonce: batch.nonce,
    commitment: batch.commitment,
  };
}

/**
 * Verifica una prova in modo indipendente dal database: ricalcola la radice
 * dalla busta e dagli hash fratelli, poi il commitment.
 * @param {EventProof} proof
 * @returns {{ ok: boolean, commitment: string }} Esito del confronto con il
 *          commitment della prova e commitment ricalcolato, da confrontare
 *          anche con quello registrato on-chain.
 */
export function verifyEventProof(proof) {
  const root = rootFromInclusionProof(
    leafHash(proof.envelope),
    proof.leafIndex,
    proof.eventCount,
    proof.path.map((h) => Buffer.from(h, 'hex')),
  );
  if (root === null) return { ok: false, commitment: '' };
  const commitment = `0x${batchCommitment(Buffer.from(proof.nonce, 'hex'), root, proof.eventCount, BigInt(proof.windowId)).toString('hex')}`;
  return { ok: commitment === proof.commitment, commitment };
}
