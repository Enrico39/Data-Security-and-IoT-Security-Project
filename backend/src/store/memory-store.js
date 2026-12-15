/**
 * @file Archivio degli eventi in memoria, usato nei test automatici.
 *
 * Implementa la stessa interfaccia di MongoEventStore, così la logica di
 * ingest.js si prova senza database. Non va usato in esecuzione: i dati si
 * perdono alla chiusura del processo.
 */

import { PIN_FAILURE_REASONS } from '../alerts.js';

/**
 * Evento da archiviare.
 * @typedef {object} EventRecord
 * @property {string} gatewayId - Gateway che ha prodotto l'evento.
 * @property {number} seq - Numero progressivo dell'evento per quel gateway.
 * @property {object} envelope - Busta completa ricevuta (evento e firma).
 * @property {string} eventSha256 - SHA-256 della forma canonica dell'evento.
 * @property {Date} receivedAt - Istante di ricezione e verifica.
 */

/**
 * Interfaccia comune degli archivi.
 * @typedef {object} EventStore
 * @property {(record: EventRecord) => Promise<'accepted'|'duplicate'|'conflict'>} insertEvent
 *   Salva un evento; se (gatewayId, seq) esiste già, confronta il contenuto.
 * @property {(gatewayId: string) => Promise<number>} advanceContiguous
 *   Restituisce il massimo n tale che gli eventi 1..n del gateway siano tutti
 *   presenti (0 se manca il primo).
 * @property {(gatewayId: string) => Promise<number>} ackedUpTo
 *   Ultimo progressivo confermato al gateway, senza ricalcolarlo (0 se nessuno).
 * @property {(gatewayId: string, seq: number) => Promise<object|null>} findEvent
 *   Evento archiviato, o null.
 *
 * Gli archivi implementano anche le funzioni per i lotti descritte in
 * src/anchor/anchorer.js (BatchStore), quelle per la cancellazione a scadenza
 * (src/anchor/retention.js), quelle per le prove di inclusione (findEvent,
 * batchByWindow) e quelle per gli allarmi (src/alerts.js: pinFailures,
 * findAlertNear, saveAlert, deleteAlertsReceivedBefore).
 */

/** @implements {EventStore} */
export class MemoryEventStore {
  constructor() {
    /** @type {Map<string, EventRecord>} */
    this.events = new Map();
    /** @type {Map<string, number>} */
    this.contiguous = new Map();
    /** @type {Map<number, import('../anchor/anchorer.js').BatchRecord>} */
    this.batches = new Map();
    /** @type {Map<string, import('../alerts.js').AlertRecord>} */
    this.alerts = new Map();
    /** @type {object[]} Registro delle consultazioni (src/api.js). */
    this.consultations = [];
    /** @type {Map<string, object>} Blocchi di conservazione per indagini. */
    this.holds = new Map();
  }

  /**
   * @param {EventRecord} record
   * @returns {Promise<'accepted'|'duplicate'|'conflict'>}
   */
  async insertEvent(record) {
    const id = `${record.gatewayId}:${record.seq}`;
    const existing = this.events.get(id);
    if (existing) return existing.eventSha256 === record.eventSha256 ? 'duplicate' : 'conflict';
    this.events.set(id, { ...structuredClone(record), batchId: null, anchoredAt: null });
    return 'accepted';
  }

  /**
   * @param {string} gatewayId
   * @returns {Promise<number>}
   */
  async advanceContiguous(gatewayId) {
    let upTo = this.contiguous.get(gatewayId) ?? 0;
    while (this.events.has(`${gatewayId}:${upTo + 1}`)) upTo += 1;
    this.contiguous.set(gatewayId, upTo);
    return upTo;
  }

  /**
   * Eventi ricevuti in [from, to), ordinati per (gatewayId, seq).
   * @param {Date} from
   * @param {Date} to
   */
  async eventsReceivedBetween(from, to) {
    return [...this.events.values()]
      .filter((e) => e.receivedAt >= from && e.receivedAt < to)
      .sort((a, b) => (a.gatewayId < b.gatewayId ? -1 : a.gatewayId > b.gatewayId ? 1 : a.seq - b.seq))
      .map((e) => structuredClone(e));
  }

  /** @returns {Promise<Date|null>} Ricezione dell'evento non ancorato più vecchio. */
  async earliestUnanchoredReceivedAt() {
    let earliest = null;
    for (const e of this.events.values()) {
      if (e.anchoredAt === null && (earliest === null || e.receivedAt < earliest)) earliest = e.receivedAt;
    }
    return earliest;
  }

  /** @returns {Promise<import('../anchor/anchorer.js').BatchRecord|null>} */
  async lastBatch() {
    if (this.batches.size === 0) return null;
    return structuredClone(this.batches.get(Math.max(...this.batches.keys())));
  }

  /** @param {import('../anchor/anchorer.js').BatchRecord} batch */
  async insertBatch(batch) {
    if (this.batches.has(batch.batchId)) throw new Error(`lotto ${batch.batchId} già presente`);
    if ([...this.batches.values()].some((b) => b.windowId === batch.windowId)) {
      throw new Error(`finestra ${batch.windowId} già presente`);
    }
    this.batches.set(batch.batchId, structuredClone(batch));
  }

  /**
   * Segna un lotto come ancorato e collega a esso gli eventi della finestra.
   * @returns {Promise<number>} Eventi collegati.
   */
  async markBatchAnchored(batchId, { txHash, blockNumber, anchoredAt }, from, to) {
    const batch = this.batches.get(batchId);
    Object.assign(batch, { status: 'anchored', txHash, blockNumber, anchoredAt });
    let marked = 0;
    for (const e of this.events.values()) {
      if (e.receivedAt >= from && e.receivedAt < to && e.batchId === null) {
        e.batchId = batchId;
        e.anchoredAt = anchoredAt;
        marked += 1;
      }
    }
    return marked;
  }

  /** Ultimo progressivo confermato al gateway (0 se nessuno). */
  async ackedUpTo(gatewayId) {
    return this.contiguous.get(gatewayId) ?? 0;
  }

  /** Evento archiviato, o null. */
  /** Tutti gli eventi conservati di uno pseudonimo, in ordine di istante. */
  async eventsBySubject(subject) {
    return [...this.events.values()]
      .filter((e) => e.envelope.event.subject === subject)
      .sort((a, b) => (a.envelope.event.ts < b.envelope.event.ts ? -1 : a.envelope.event.ts > b.envelope.event.ts ? 1 : 0))
      .map((e) => structuredClone(e));
  }

  async findEvent(gatewayId, seq) {
    const e = this.events.get(`${gatewayId}:${seq}`);
    return e ? structuredClone(e) : null;
  }

  /** Lotto della finestra indicata, o null. */
  async batchByWindow(windowId) {
    const b = [...this.batches.values()].find((x) => x.windowId === windowId);
    return b ? structuredClone(b) : null;
  }

  /**
   * Lotti ancorati o in cancellazione con finestra non successiva a maxWindowId.
   * @param {number} maxWindowId
   * @param {number} limit
   */
  async batchesDueForErasure(maxWindowId, limit, held = []) {
    const isHeld = (w) => held.some((h) => w >= h.fromWindow && w <= h.toWindow);
    return [...this.batches.values()]
      .filter((b) => ['anchored', 'erasing'].includes(b.status) && b.windowId <= maxWindowId && !isHeld(b.windowId))
      .sort((a, b) => a.batchId - b.batchId)
      .slice(0, limit)
      .map((b) => structuredClone(b));
  }

  /**
   * Cancella gli eventi del lotto e i suoi dati ricollegabili (nonce, radice,
   * numero di eventi); il lotto passa a `erasing`.
   * @returns {Promise<number>} Eventi cancellati.
   */
  async eraseBatchData(batchId, from, to) {
    let deleted = 0;
    for (const [id, e] of this.events) {
      if (e.batchId === batchId && e.receivedAt >= from && e.receivedAt < to) {
        this.events.delete(id);
        deleted += 1;
      }
    }
    const batch = this.batches.get(batchId);
    Object.assign(batch, { status: 'erasing', nonce: null, root: null, eventCount: null });
    return deleted;
  }

  /** Segna il lotto come dichiarato cancellato nel registro. */
  async markBatchErased(batchId, { txHash, blockNumber, erasedAt }) {
    Object.assign(this.batches.get(batchId), {
      status: 'erased', eraseTxHash: txHash, eraseBlockNumber: blockNumber, erasedAt,
    });
  }

  /** Numero di eventi non ancorati ricevuti prima dell'istante indicato. */
  async countUnanchoredReceivedBefore(cutoff) {
    return [...this.events.values()].filter((e) => e.batchId === null && e.receivedAt < cutoff).length;
  }

  /**
   * Tentativi di PIN falliti dello pseudonimo con ts in [fromTs, toTs],
   * ordinati per ts.
   * @param {string} subject
   * @param {string} fromTs
   * @param {string} toTs
   * @returns {Promise<import('../alerts.js').PinFailure[]>}
   */
  async pinFailures(subject, fromTs, toTs) {
    return [...this.events.values()]
      .filter(({ envelope: { event: e } }) => e.subject === subject && e.type === 'ACCESS_DENIED'
        && PIN_FAILURE_REASONS.includes(e.reason) && e.ts >= fromTs && e.ts <= toTs)
      .map((r) => ({ gatewayId: r.gatewayId, seq: r.seq, ts: r.envelope.event.ts, receivedAt: r.receivedAt }))
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  }

  /**
   * Allarme aperto più recente dello stesso tipo e pseudonimo che si
   * sovrappone all'intervallo [fromTs, toTs], o null.
   */
  async findAlertNear(type, subject, fromTs, toTs) {
    const found = [...this.alerts.values()]
      .filter((a) => a.type === type && a.subject === subject && a.status === 'open'
        && a.lastTs >= fromTs && a.firstTs <= toTs)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return found ? structuredClone(found) : null;
  }

  /** Crea o sostituisce un allarme. */
  async saveAlert(alert) {
    this.alerts.set(alert.alertId, structuredClone(alert));
  }

  /**
   * Cancella gli allarmi i cui eventi sono stati tutti ricevuti prima
   * dell'istante indicato.
   * @returns {Promise<number>} Allarmi cancellati.
   */
  async deleteAlertsReceivedBefore(cutoff, heldRanges = []) {
    const isHeld = (t) => heldRanges.some((r) => t >= r.from && t < r.to);
    let deleted = 0;
    for (const [id, a] of this.alerts) {
      if (a.lastReceivedAt < cutoff && !isHeld(a.lastReceivedAt)) {
        this.alerts.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }

  /** Elenca gli eventi più recenti con filtri facoltativi. */
  async listEvents({ limit = 50, gatewayId, type } = {}) {
    return [...this.events.values()]
      .filter((e) => (!gatewayId || e.gatewayId === gatewayId) && (!type || e.envelope.event.type === type))
      .sort((a, b) => (b.receivedAt - a.receivedAt) || (b.seq - a.seq))
      .slice(0, limit)
      .map((e) => structuredClone(e));
  }

  /** Elenca lo stato di conferma di tutti i gateway noti. */
  async listGateways() {
    return [...this.contiguous.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([gatewayId, ackedUpTo]) => ({ gatewayId, ackedUpTo, updatedAt: null }));
  }

  /** Elenca i lotti più recenti senza includere il nonce. */
  async listBatches({ limit = 50, onlyWithEvents = false } = {}) {
    return [...this.batches.values()]
      .filter((b) => !onlyWithEvents || (b.eventCount ?? 0) > 0)
      .sort((a, b) => b.batchId - a.batchId)
      .slice(0, limit)
      .map((b) => ({ ...structuredClone(b), nonce: null }));
  }

  /** Elenca gli allarmi filtrati per stato. */
  async listAlerts({ status = 'all', limit = 50 } = {}) {
    return [...this.alerts.values()]
      .filter((a) => status === 'all' || a.status === status)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((a) => structuredClone(a));
  }

  /** Allarme con l'identificativo indicato, o null. */
  async getAlert(alertId) {
    const a = this.alerts.get(alertId);
    return a ? structuredClone(a) : null;
  }

  /**
   * Chiude un allarme aperto con la motivazione indicata. Restituisce il
   * record aggiornato, o null se l'allarme non esiste o è già chiuso.
   */
  async closeAlert(alertId, closedAt, closeNote) {
    const existing = this.alerts.get(alertId);
    if (!existing || existing.status !== 'open') return null;
    const updated = { ...structuredClone(existing), status: 'closed', updatedAt: closedAt, closedAt, closeNote };
    this.alerts.set(alertId, updated);
    return structuredClone(updated);
  }

  /** Crea un blocco di conservazione. */
  async insertHold(hold) {
    this.holds.set(hold.holdId, structuredClone(hold));
  }

  /** Blocco di conservazione con l'identificativo indicato, o null. */
  async getHold(holdId) {
    const h = this.holds.get(holdId);
    return h ? structuredClone(h) : null;
  }

  /** Blocchi di conservazione, dal più recente; status: active, released o all. */
  async listHolds({ status = 'all' } = {}) {
    return [...this.holds.values()]
      .filter((h) => status === 'all' || h.status === status)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((h) => structuredClone(h));
  }

  /** Intervalli di finestre dei blocchi attivi. */
  async activeHolds() {
    return [...this.holds.values()]
      .filter((h) => h.status === 'active')
      .map((h) => ({ fromWindow: h.fromWindow, toWindow: h.toWindow }));
  }

  /** Revoca un blocco attivo; null se non esiste o è già revocato. */
  async releaseHold(holdId, releasedAt, releaseNote) {
    const h = this.holds.get(holdId);
    if (!h || h.status !== 'active') return null;
    const updated = { ...structuredClone(h), status: 'released', releasedAt, releaseNote };
    this.holds.set(holdId, updated);
    return structuredClone(updated);
  }

  /** Aggiunge una voce al registro delle consultazioni. */
  async logConsultation(entry) {
    this.consultations.push(structuredClone(entry));
  }

  /** Voci più recenti del registro delle consultazioni. */
  async listConsultations({ limit = 50 } = {}) {
    return [...this.consultations].sort((a, b) => b.at - a.at).slice(0, limit).map((c) => structuredClone(c));
  }

  /**
   * Cancella le voci del registro delle consultazioni anteriori all'istante.
   * @returns {Promise<number>} Voci cancellate.
   */
  async deleteConsultationsBefore(cutoff) {
    const before = this.consultations.length;
    this.consultations = this.consultations.filter((c) => c.at >= cutoff);
    return before - this.consultations.length;
  }

  /** Riepilogo numerico delle collezioni. */
  async getStats() {
    const batches = [...this.batches.values()];
    const alerts = [...this.alerts.values()];
    return {
      events: this.events.size,
      gateways: this.contiguous.size,
      batches: {
        total: batches.length,
        withEvents: batches.filter((b) => (b.eventCount ?? 0) > 0).length,
        anchored: batches.filter((b) => b.status === 'anchored').length,
        erased: batches.filter((b) => b.status === 'erased').length,
      },
      alerts: {
        total: alerts.length,
        open: alerts.filter((a) => a.status === 'open').length,
      },
    };
  }
}
