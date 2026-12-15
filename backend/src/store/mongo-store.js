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
 * - `alerts`: allarmi di sicurezza (src/alerts.js), con lo pseudonimo
 *   dell'operatore e i riferimenti agli eventi che li hanno generati. Si
 *   cancellano insieme agli eventi alla scadenza della conservazione.
 * - `consultations`: registro delle consultazioni fatte dalla dashboard
 *   dell'auditor (src/api.js): chi indaga, su cosa, con quale motivazione e
 *   in quale blocco è stata notificata la consultazione. Si cancella con lo
 *   stesso periodo di conservazione degli eventi.
 * - `holds`: blocchi di conservazione per indagini su incidenti. Finché un
 *   blocco è attivo, la cancellazione a scadenza salta i lotti e gli
 *   allarmi del suo intervallo (src/anchor/retention.js).
 */

import { MongoClient } from 'mongodb';

import { PIN_FAILURE_REASONS } from '../alerts.js';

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
    this.alerts = db.collection('alerts');
    this.consultations = db.collection('consultations');
    this.holds = db.collection('holds');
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
    // Ricerca dei tentativi di PIN falliti di uno pseudonimo: l'indice copre
    // solo i dinieghi, che sono una piccola parte degli eventi.
    await store.events.createIndex(
      { 'envelope.event.subject': 1, 'envelope.event.ts': 1 },
      { name: 'denied_subject_ts', partialFilterExpression: { 'envelope.event.type': 'ACCESS_DENIED' } },
    );
    await store.alerts.createIndex({ alert_id: 1 }, { unique: true, name: 'alert_id_unique' });
    await store.alerts.createIndex({ type: 1, subject: 1, last_ts: 1 }, { name: 'type_subject_last_ts' });
    await store.alerts.createIndex({ last_received_at: 1 }, { name: 'last_received_at' });
    await store.consultations.createIndex({ at: 1 }, { name: 'at' });
    await store.holds.createIndex({ hold_id: 1 }, { unique: true, name: 'hold_id_unique' });
    await store.holds.createIndex({ status: 1 }, { name: 'status' });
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
  /**
   * Tutti gli eventi conservati di uno pseudonimo, in ordine di istante, per
   * il diritto di accesso dell'interessato. Le richieste sono rare e la
   * collezione piccola: basta una scansione, senza un indice dedicato.
   * @param {string} subject
   */
  async eventsBySubject(subject) {
    const docs = await this.events
      .find({ 'envelope.event.subject': subject })
      .sort({ 'envelope.event.ts': 1, gateway_id: 1, seq: 1 })
      .toArray();
    return docs.map((d) => ({
      gatewayId: d.gateway_id, seq: d.seq, envelope: d.envelope, receivedAt: d.received_at, batchId: d.batch_id, anchoredAt: d.anchored_at,
    }));
  }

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
  async batchesDueForErasure(maxWindowId, limit, held = []) {
    const filter = { status: { $in: ['anchored', 'erasing'] }, window_id: { $lte: maxWindowId } };
    // I lotti coperti da un blocco di conservazione sono esclusi dalla query,
    // così non occupano i posti del limite e non fermano gli altri.
    if (held.length > 0) {
      filter.$nor = held.map((h) => ({ window_id: { $gte: h.fromWindow, $lte: h.toWindow } }));
    }
    const docs = await this.batches
      .find(filter)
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

  /**
   * Tentativi di PIN falliti dello pseudonimo con ts in [fromTs, toTs],
   * ordinati per ts. I ts hanno formato fisso (§2), quindi il confronto fra
   * stringhe equivale a quello fra istanti.
   * @param {string} subject
   * @param {string} fromTs
   * @param {string} toTs
   * @returns {Promise<import('../alerts.js').PinFailure[]>}
   */
  async pinFailures(subject, fromTs, toTs) {
    const docs = await this.events
      .find(
        {
          'envelope.event.type': 'ACCESS_DENIED',
          'envelope.event.subject': subject,
          'envelope.event.reason': { $in: PIN_FAILURE_REASONS },
          'envelope.event.ts': { $gte: fromTs, $lte: toTs },
        },
        { projection: { _id: 0, gateway_id: 1, seq: 1, 'envelope.event.ts': 1, received_at: 1 } },
      )
      .sort({ 'envelope.event.ts': 1 })
      .toArray();
    return docs.map((d) => ({ gatewayId: d.gateway_id, seq: d.seq, ts: d.envelope.event.ts, receivedAt: d.received_at }));
  }

  /**
   * Allarme aperto più recente dello stesso tipo e pseudonimo che si
   * sovrappone all'intervallo [fromTs, toTs], o null.
   * @returns {Promise<import('../alerts.js').AlertRecord|null>}
   */
  async findAlertNear(type, subject, fromTs, toTs) {
    const d = await this.alerts.findOne(
      { type, subject, status: 'open', last_ts: { $gte: fromTs }, first_ts: { $lte: toTs } },
      { sort: { updated_at: -1 } },
    );
    return d ? fromAlertDoc(d) : null;
  }

  /**
   * Crea o sostituisce un allarme.
   * @param {import('../alerts.js').AlertRecord} a
   */
  async saveAlert(a) {
    await this.alerts.replaceOne(
      { alert_id: a.alertId },
      {
        alert_id: a.alertId,
        type: a.type,
        subject: a.subject,
        status: a.status,
        first_ts: a.firstTs,
        last_ts: a.lastTs,
        events: a.events.map((e) => ({ gateway_id: e.gatewayId, seq: e.seq, ts: e.ts })),
        count: a.count,
        created_at: a.createdAt,
        updated_at: a.updatedAt,
        last_received_at: a.lastReceivedAt,
      },
      { upsert: true },
    );
  }

  /**
   * Cancella gli allarmi i cui eventi sono stati tutti ricevuti prima
   * dell'istante indicato.
   * @param {Date} cutoff
   * @returns {Promise<number>} Allarmi cancellati.
   */
  async deleteAlertsReceivedBefore(cutoff, heldRanges = []) {
    const filter = { last_received_at: { $lt: cutoff } };
    if (heldRanges.length > 0) {
      filter.$nor = heldRanges.map((r) => ({ last_received_at: { $gte: r.from, $lt: r.to } }));
    }
    const res = await this.alerts.deleteMany(filter);
    return res.deletedCount;
  }

  /**
   * Elenca gli eventi più recenti con filtri facoltativi.
   * @param {{ limit?: number, gatewayId?: string, type?: string }} [opts]
   */
  async listEvents({ limit = 50, gatewayId, type } = {}) {
    const filter = {};
    if (gatewayId) filter.gateway_id = gatewayId;
    if (type) filter['envelope.event.type'] = type;
    const docs = await this.events
      .find(filter, { projection: { _id: 0 } })
      .sort({ received_at: -1, seq: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => ({
      gatewayId: d.gateway_id,
      seq: d.seq,
      envelope: d.envelope,
      receivedAt: d.received_at,
      batchId: d.batch_id ?? null,
      anchoredAt: d.anchored_at ?? null,
    }));
  }

  /** Elenca lo stato di conferma di tutti i gateway noti. */
  async listGateways() {
    const docs = await this.state
      .find({}, { projection: { _id: 0 } })
      .sort({ gateway_id: 1 })
      .toArray();
    return docs.map((d) => ({
      gatewayId: d.gateway_id,
      ackedUpTo: d.acked_up_to,
      updatedAt: d.updated_at ?? null,
    }));
  }

  /**
   * Elenca i lotti più recenti senza mai includere il nonce.
   * @param {{ limit?: number, onlyWithEvents?: boolean }} [opts]
   */
  async listBatches({ limit = 50, onlyWithEvents = false } = {}) {
    const filter = onlyWithEvents ? { event_count: { $gt: 0 } } : {};
    const docs = await this.batches
      .find(filter, { projection: { _id: 0, nonce: 0 } })
      .sort({ batch_id: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => fromBatchDoc(d));
  }

  /**
   * Elenca gli allarmi più recenti filtrati per stato.
   * @param {{ status?: 'open'|'closed'|'all', limit?: number }} [opts]
   */
  async listAlerts({ status = 'all', limit = 50 } = {}) {
    const filter = status === 'all' ? {} : { status };
    const docs = await this.alerts
      .find(filter, { projection: { _id: 0 } })
      .sort({ updated_at: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => fromAlertDoc(d));
  }

  /**
   * Allarme con l'identificativo indicato, o null.
   * @param {string} alertId
   */
  async getAlert(alertId) {
    const d = await this.alerts.findOne({ alert_id: alertId }, { projection: { _id: 0 } });
    return d ? fromAlertDoc(d) : null;
  }

  /**
   * Chiude un allarme aperto con la motivazione indicata. Restituisce il
   * record aggiornato, o null se l'allarme non esiste o è già chiuso.
   * @param {string} alertId
   * @param {Date} closedAt
   * @param {string} closeNote - Motivazione della chiusura.
   */
  async closeAlert(alertId, closedAt, closeNote) {
    const doc = await this.alerts.findOneAndUpdate(
      { alert_id: alertId, status: 'open' },
      { $set: { status: 'closed', updated_at: closedAt, closed_at: closedAt, close_note: closeNote } },
      { returnDocument: 'after', projection: { _id: 0 } },
    );
    return doc ? fromAlertDoc(doc) : null;
  }

  /**
   * Crea un blocco di conservazione.
   * @param {object} h
   */
  async insertHold(h) {
    await this.holds.insertOne(toHoldDoc(h));
  }

  /** Blocco di conservazione con l'identificativo indicato, o null. */
  async getHold(holdId) {
    const d = await this.holds.findOne({ hold_id: holdId }, { projection: { _id: 0 } });
    return d ? fromHoldDoc(d) : null;
  }

  /**
   * Blocchi di conservazione, dal più recente.
   * @param {{ status?: 'active' | 'released' | 'all' }} [opts]
   */
  async listHolds({ status = 'all' } = {}) {
    const filter = status === 'all' ? {} : { status };
    const docs = await this.holds.find(filter, { projection: { _id: 0 } }).sort({ created_at: -1 }).toArray();
    return docs.map(fromHoldDoc);
  }

  /** Intervalli di finestre dei blocchi attivi. */
  async activeHolds() {
    const docs = await this.holds
      .find({ status: 'active' }, { projection: { _id: 0, from_window: 1, to_window: 1 } })
      .toArray();
    return docs.map((d) => ({ fromWindow: d.from_window, toWindow: d.to_window }));
  }

  /**
   * Revoca un blocco attivo; null se non esiste o è già revocato.
   * @param {string} holdId
   * @param {Date} releasedAt
   * @param {string} releaseNote
   */
  async releaseHold(holdId, releasedAt, releaseNote) {
    const d = await this.holds.findOneAndUpdate(
      { hold_id: holdId, status: 'active' },
      { $set: { status: 'released', released_at: releasedAt, release_note: releaseNote } },
      { returnDocument: 'after', projection: { _id: 0 } },
    );
    return d ? fromHoldDoc(d) : null;
  }

  /**
   * Aggiunge una voce al registro delle consultazioni.
   * @param {{ at: Date, action: string, purpose: string, role: string, actorId?: string|null, note?: string|null,
   *   alertId?: string|null, gatewayId?: string|null, seq?: number|null,
   *   batches: number[], accessBlocks: number[] }} e
   */
  async logConsultation(e) {
    await this.consultations.insertOne({
      at: e.at,
      action: e.action,
      purpose: e.purpose,
      role: e.role,
      actor_id: e.actorId ?? null,
      note: e.note ?? null,
      alert_id: e.alertId ?? null,
      hold_id: e.holdId ?? null,
      subject_hint: e.subjectHint ?? null,
      gateway_id: e.gatewayId ?? null,
      seq: e.seq ?? null,
      batches: e.batches,
      access_blocks: e.accessBlocks,
    });
  }

  /**
   * Voci più recenti del registro delle consultazioni.
   * @param {{ limit?: number }} [opts]
   */
  async listConsultations({ limit = 50 } = {}) {
    const docs = await this.consultations.find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(limit).toArray();
    return docs.map((d) => ({
      at: d.at,
      action: d.action,
      purpose: d.purpose,
      role: d.role,
      actorId: d.actor_id ?? null,
      note: d.note,
      alertId: d.alert_id,
      holdId: d.hold_id ?? null,
      subjectHint: d.subject_hint ?? null,
      gatewayId: d.gateway_id,
      seq: d.seq,
      batches: d.batches,
      accessBlocks: d.access_blocks,
    }));
  }

  /**
   * Cancella le voci del registro delle consultazioni anteriori all'istante.
   * @param {Date} cutoff
   * @returns {Promise<number>} Voci cancellate.
   */
  async deleteConsultationsBefore(cutoff) {
    const res = await this.consultations.deleteMany({ at: { $lt: cutoff } });
    return res.deletedCount;
  }

  /** Riepilogo numerico delle collezioni per la dashboard. */
  async getStats() {
    const [events, gateways, totalBatches, withEventsBatches, anchoredBatches, erasedBatches, totalAlerts, openAlerts] = await Promise.all([
      this.events.countDocuments(),
      this.state.countDocuments(),
      this.batches.countDocuments(),
      this.batches.countDocuments({ event_count: { $gt: 0 } }),
      this.batches.countDocuments({ status: 'anchored' }),
      this.batches.countDocuments({ status: 'erased' }),
      this.alerts.countDocuments(),
      this.alerts.countDocuments({ status: 'open' }),
    ]);
    return {
      events,
      gateways,
      batches: { total: totalBatches, withEvents: withEventsBatches, anchored: anchoredBatches, erased: erasedBatches },
      alerts: { total: totalAlerts, open: openAlerts },
    };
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

/**
 * Converte un documento della collezione `alerts` nel formato AlertRecord.
 * @param {object} d
 * @returns {import('../alerts.js').AlertRecord}
 */
function fromAlertDoc(d) {
  return {
    alertId: d.alert_id,
    type: d.type,
    subject: d.subject,
    status: d.status,
    firstTs: d.first_ts,
    lastTs: d.last_ts,
    events: d.events.map((e) => ({ gatewayId: e.gateway_id, seq: e.seq, ts: e.ts })),
    count: d.count,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    lastReceivedAt: d.last_received_at,
    closedAt: d.closed_at ?? null,
    closeNote: d.close_note ?? null,
  };
}

/**
 * Converte un blocco di conservazione nel documento MongoDB.
 * @param {object} h
 */
function toHoldDoc(h) {
  return {
    hold_id: h.holdId,
    status: h.status,
    note: h.note,
    alert_id: h.alertId ?? null,
    from_window: h.fromWindow,
    to_window: h.toWindow,
    created_at: h.createdAt,
    released_at: h.releasedAt ?? null,
    release_note: h.releaseNote ?? null,
  };
}

/**
 * Converte un documento della collezione `holds` nel formato del backend.
 * @param {object} d
 */
function fromHoldDoc(d) {
  return {
    holdId: d.hold_id,
    status: d.status,
    note: d.note,
    alertId: d.alert_id,
    fromWindow: d.from_window,
    toWindow: d.to_window,
    createdAt: d.created_at,
    releasedAt: d.released_at,
    releaseNote: d.release_note,
  };
}
