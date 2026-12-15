/**
 * @file Registro AuditAnchor simulato e funzioni comuni ai test dei lotti.
 *
 * FakeRegistry applica le stesse regole del contratto (identificativi
 * consecutivi, finestre crescenti e chiuse, commitment unici, cancellazione
 * una sola volta) e permette di simulare guasti di rete e interruzioni del
 * processo. L'orologio è un oggetto { now } condiviso con i test.
 */

import { canonicalSha256 } from '../src/signature.js';
import { generateGatewayKeys, makeEvent, signEvent } from './helpers.js';

export const WINDOW_S = 60;
export const WINDOW_MS = WINDOW_S * 1000;
/** Inizio di una finestra: 9 dicembre 2026, 10:00:00 UTC. */
export const T0 = Date.UTC(2026, 11, 9, 10, 0, 0);
export const W0 = T0 / WINDOW_MS;

/** Registro in memoria con le regole di AuditAnchor. */
export class FakeRegistry {
  constructor(clock) {
    this.clock = clock;
    /** @type {Array<{commitment: string, windowId: bigint, status: string}>} */
    this.batches = [];
    this.accesses = [];
    this.erasures = 0;
    this.failNextSend = false;
    this.crashAfterNextSend = false;
    /** Finalità ammesse, come dopo setPurpose nel deploy. */
    this.allowedPurposes = new Set(['AUDIT_SICUREZZA', 'DIRITTO_ACCESSO']);
  }

  async isPurposeAllowed(purpose) {
    return this.allowedPurposes.has(purpose);
  }

  async windowSeconds() { return BigInt(WINDOW_S); }

  async nextBatchId() { return BigInt(this.batches.length); }

  async getBatch(batchId) {
    const b = this.batches[Number(batchId)];
    if (!b) throw new Error('BatchNotFound');
    return { ...b };
  }

  /** Simula un guasto o un'interruzione se richiesti, prima o dopo l'effetto. */
  #faults(apply) {
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error('rete Besu non raggiungibile');
    }
    apply();
    if (this.crashAfterNextSend) {
      // La transazione è confermata ma il processo si interrompe prima di saperlo.
      this.crashAfterNextSend = false;
      throw new Error('processo interrotto dopo l\'invio');
    }
  }

  async anchorBatch(batchId, commitment, windowId) {
    if (!this.failNextSend) {
      if (batchId !== BigInt(this.batches.length)) throw new Error('UnexpectedBatchId');
      const last = this.batches.at(-1);
      if (last && windowId <= last.windowId) throw new Error('WindowNotIncreasing');
      if ((windowId + 1n) * BigInt(WINDOW_MS) > BigInt(this.clock.now)) throw new Error('WindowNotClosed');
      if (this.batches.some((b) => b.commitment === commitment)) throw new Error('CommitmentAlreadyAnchored');
    }
    this.#faults(() => this.batches.push({ commitment, windowId, status: 'active' }));
    return { txHash: `0x${'ab'.repeat(32)}`, blockNumber: this.batches.length };
  }

  async eraseBatch(batchId) {
    const b = this.batches[Number(batchId)];
    if (!b) throw new Error('BatchNotFound');
    if (b.status === 'erased') throw new Error('BatchAlreadyErased');
    this.#faults(() => {
      b.status = 'erased';
      this.erasures += 1;
    });
    return { txHash: `0x${'ef'.repeat(32)}`, blockNumber: 1000 + this.erasures };
  }

  async notifyAccess(batchId, purpose, actorRole) {
    if (!this.allowedPurposes.has(purpose)) throw new Error(`PurposeNotAllowed(${purpose})`);
    this.accesses.push({ batchId, purpose, actorRole });
    return { txHash: `0x${'cd'.repeat(32)}`, blockNumber: 99 };
  }
}

const keys = generateGatewayKeys();

/**
 * Archivia un evento firmato come se fosse stato ricevuto all'istante dato.
 * @param {import('../src/store/memory-store.js').MemoryEventStore} store
 * @param {string} gatewayId
 * @param {number} seq
 * @param {number} receivedAtMs
 * @param {object} [fields] - Campi dell'evento da sostituire, per esempio subject.
 */
export async function receive(store, gatewayId, seq, receivedAtMs, fields = {}) {
  const event = makeEvent({ gateway_id: gatewayId, seq, ts: new Date(receivedAtMs).toISOString(), ...fields });
  const envelope = signEvent(event, keys.privateKey, `${gatewayId}-k1`);
  await store.insertEvent({
    gatewayId,
    seq,
    envelope,
    eventSha256: canonicalSha256(event),
    receivedAt: new Date(receivedAtMs),
  });
}
