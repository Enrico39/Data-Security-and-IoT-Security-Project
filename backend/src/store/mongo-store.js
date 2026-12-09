/**
 * @file Archivio degli eventi su MongoDB.
 *
 * Collezioni:
 * - `events`: un documento per evento verificato, con la busta completa così
 *   come ricevuta (la firma resta verificabile in seguito) e gli istanti di
 *   ricezione e di ancoraggio. Un indice univoco su (gateway_id, seq) rende
 *   impossibili i duplicati anche in caso di elaborazioni concorrenti.
 * - `gateway_state`: per ogni gateway, il progressivo fino al quale non
 *   mancano eventi, cioè il valore confermato al gateway.
 * - `batches`: un documento per lotto (src/anchor/anchorer.js), con radice,
 *   commitment, stato dell'ancoraggio e nonce. Il nonce è il segreto che
 *   permette di collegare il commitment on-chain agli eventi: resta solo qui
 *   e si cancella, insieme agli eventi, alla scadenza della conservazione
 *   (src/anchor/retention.js).
 */

import { MongoClient } from 'mongodb';

/** Codice di errore di MongoDB per violazione di un indice univoco. */
const DUPLICATE_KEY = 11000;

/** @implements {import('./memory-store.js').EventStore} */
export class MongoEventStore {
  /**
   * @param {import('mongodb').Db} db - Database dell'applicazione.
   */
  constructor(db) {
    this.events = db.collection('events');
    this.state = db.collection('gateway_state');
    this.batches = db.collection('batches');
  }

  /**
   * Si connette a MongoDB, crea gli indici se mancano e restituisce l'archivio.
   *
   * @param {string} uri - URI di connessione con le credenziali dell'utente applicativo.
   * @param {string} dbName - Nome del database.
   * @returns {Promise<{ store: MongoEventStore, client: MongoClient }>}
   */
  static async connect(uri, dbName) {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    const store = new MongoEventStore(client.db(dbName));
    await store.events.createIndex(
      { gateway_id: 1, seq: 1 },
      { unique: true, name: 'gateway_seq_unique' },
    );
    await store.state.createIndex({ gateway_id: 1 }, { unique: true, name: 'gateway_unique' });
    await store.events.createIndex({ received_at: 1 }, { name: 'received_at' });
    await store.batches.createIndex({ batch_id: 1 }, { unique: true, name: 'batch_id_unique' });
    await store.batches.createIndex({ window_id: 1 }, { unique: true, name: 'window_id_unique' });
    return { store, client };
  }

  /**
   * Salva un evento. Se (gateway_id, seq) esiste già, confronta l'impronta
   * dell'evento: uguale → ritrasmissione, diversa → conflitto.
   *
   * @param {import('./memory-store.js').EventRecord} record
   * @returns {Promise<'accepted'|'duplicate'|'conflict'>}
   */
  async insertEvent(record) {
    try {
      await this.events.insertOne({
        gateway_id: record.gatewayId,
        seq: record.seq,
        envelope: record.envelope,
        event_sha256: record.eventSha256,
        received_at: record.receivedAt,
        // Valorizzati quando il lotto che contiene l'evento è registrato on-chain.
        batch_id: null,
        anchored_at: null,
      });
      return 'accepted';
    } catch (err) {
      if (err?.code !== DUPLICATE_KEY) throw err;
      const existing = await this.events.findOne(
        { gateway_id: record.gatewayId, seq: record.seq },
        { projection: { event_sha256: 1 } },
      );
      return existing?.event_sha256 === record.eventSha256 ? 'duplicate' : 'conflict';
    }
  }

  /**
   * Avanza e restituisce il progressivo fino al quale non mancano eventi.
   *
   * @param {string} gatewayId
   * @returns {Promise<number>}
   */
  async advanceContiguous(gatewayId) {
    const state = await this.state.findOne({ gateway_id: gatewayId });
    let upTo = state?.acked_up_to ?? 0;
    while (await this.events.countDocuments({ gateway_id: gatewayId, seq: upTo + 1 }, { limit: 1 })) {
      upTo += 1;
    }
    await this.state.updateOne(
      { gateway_id: gatewayId },
      { $set: { acked_up_to: upTo, updated_at: new Date() } },
      { upsert: true },
    );
    return upTo;
  }

  /**
   * Eventi ricevuti in [from, to), ordinati per (gateway_id, seq).
   * @param {Date} from
   * @param {Date} to
   * @returns {Promise<Array<{gatewayId: string, seq: number, envelope: object, receivedAt: Date}>>}
   */
  async eventsReceivedBetween(from, to) {
    const docs = await this.events
      .find({ received_at: { $gte: from, $lt: to } }, { projection: { _id: 0, gateway_id: 1, seq: 1, envelope: 1, received_at: 1 } })
      .sort({ gateway_id: 1, seq: 1 })
      .toArray();
    return docs.map((d) => ({ gatewayId: d.gateway_id, seq: d.seq, envelope: d.envelope, receivedAt: d.received_at }));
  }

  /** @returns {Promise<Date|null>} Ricezione dell'evento non ancorato più vecchio. */
  async earliestUnanchoredReceivedAt() {
    const doc = await this.events.findOne(
      { anchored_at: null },
      { sort: { received_at: 1 }, projection: { received_at: 1 } },
    );
    return doc?.received_at ?? null;
  }

  /** @returns {Promise<import('../anchor/anchorer.js').BatchRecord|null>} */
  async lastBatch() {
    const doc = await this.batches.findOne({}, { sort: { batch_id: -1 } });
    return doc ? fromBatchDoc(doc) : null;
  }

  /** @param {import('../anchor/anchorer.js').BatchRecord} batch */
  async insertBatch(batch) {
    await this.batches.insertOne({
      batch_id: batch.batchId,
      window_id: batch.windowId,
      nonce: batch.nonce,
      root: batch.root,
      event_count: batch.eventCount,
      commitment: batch.commitment,
      status: batch.status,
      created_at: batch.createdAt,
      tx_hash: null,
      block_number: null,
      anchored_at: null,
    });
  }

  /**
   * Segna un lotto come ancorato e collega a esso gli eventi della finestra.
   * @returns {Promise<number>} Eventi collegati.
   */
  async markBatchAnchored(batchId, { txHash, blockNumber, anchoredAt }, from, to) {
    await this.batches.updateOne(
      { batch_id: batchId },
      { $set: { status: 'anchored', tx_hash: txHash, block_number: blockNumber, anchored_at: anchoredAt } },
    );
    const res = await this.events.updateMany(
      { received_at: { $gte: from, $lt: to }, batch_id: null },
      { $set: { batch_id: batchId, anchored_at: anchoredAt } },
    );
    return res.modifiedCount;
  }

  /** Ultimo progressivo confermato al gateway (0 se nessuno). */
  async ackedUpTo(gatewayId) {
    const state = await this.state.findOne({ gateway_id: gatewayId }, { projection: { acked_up_to: 1 } });
    return state?.acked_up_to ?? 0;
  }

  /** Evento archiviato, o null. */
  async findEvent(gatewayId, seq) {
    const d = await this.events.findOne({ gateway_id: gatewayId, seq });
    return d ? { gatewayId: d.gateway_id, seq: d.seq, envelope: d.envelope, receivedAt: d.received_at, batchId: d.batch_id, anchoredAt: d.anchored_at } : null;
  }

  /** Lotto della finestra indicata, o null. */
  async batchByWindow(windowId) {
    const doc = await this.batches.findOne({ window_id: windowId });
    return doc ? fromBatchDoc(doc) : null;
  }

  /**
   * Lotti ancorati o in cancellazione con finestra non successiva a maxWindowId.
   * @param {number} maxWindowId
   * @param {number} limit
   * @returns {Promise<import('../anchor/anchorer.js').BatchRecord[]>}
   */
  async batchesDueForErasure(maxWindowId, limit) {
    const docs = await this.batches
      .find({ status: { $in: ['anchored', 'erasing'] }, window_id: { $lte: maxWindowId } })
      .sort({ batch_id: 1 })
      .limit(limit)
      .toArray();
    return docs.map(fromBatchDoc);
  }

  /**
   * Cancella gli eventi del lotto e i suoi dati ricollegabili (nonce, radice,
   * numero di eventi); il lotto passa a `erasing`. Si può ripetere senza
   * effetti se il processo si interrompe a metà.
   * @returns {Promise<number>} Eventi cancellati.
   */
  async eraseBatchData(batchId, from, to) {
    const res = await this.events.deleteMany({ batch_id: batchId, received_at: { $gte: from, $lt: to } });
    await this.batches.updateOne(
      { batch_id: batchId },
      { $set: { status: 'erasing', data_erased_at: new Date() }, $unset: { nonce: '', root: '', event_count: '' } },
    );
    return res.deletedCount;
  }

  /** Segna il lotto come dichiarato cancellato nel registro. */
  async markBatchErased(batchId, { txHash, blockNumber, erasedAt }) {
    await this.batches.updateOne(
      { batch_id: batchId },
      { $set: { status: 'erased', erase_tx_hash: txHash, erase_block_number: blockNumber, erased_at: erasedAt } },
    );
  }

  /** Numero di eventi non ancorati ricevuti prima dell'istante indicato. */
  async countUnanchoredReceivedBefore(cutoff) {
    return this.events.countDocuments({ batch_id: null, received_at: { $lt: cutoff } });
  }
}

/**
 * Converte un documento della collezione `batches` nel formato BatchRecord.
 * @param {object} d
 * @returns {import('../anchor/anchorer.js').BatchRecord}
 */
function fromBatchDoc(d) {
  // nonce, radice e numero di eventi mancano dopo la cancellazione a scadenza.
  return {
    batchId: d.batch_id,
    windowId: d.window_id,
    nonce: d.nonce ?? null,
    root: d.root ?? null,
    eventCount: d.event_count ?? null,
    commitment: d.commitment,
    status: d.status,
    createdAt: d.created_at,
    txHash: d.tx_hash,
    blockNumber: d.block_number,
    anchoredAt: d.anchored_at,
    erasedAt: d.erased_at ?? null,
  };
}
