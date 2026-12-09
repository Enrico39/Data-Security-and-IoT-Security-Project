/**
 * @file Formazione dei lotti per finestre temporali e ancoraggio su AuditAnchor.
 *
 * Regole (docs/event-schema.md §8):
 * - un lotto contiene gli eventi ricevuti dal backend nella finestra
 *   [windowId·W, (windowId+1)·W), con W = windowSeconds letto dal contratto,
 *   ordinati per (gateway_id, seq);
 * - si registra un lotto per ogni finestra chiusa, anche vuota, mentre il
 *   backend è in funzione; le finestre vuote chiuse prima dell'avvio (backend
 *   spento) si saltano;
 * - ogni lotto si salva nel database con stato `pending` PRIMA di inviare la
 *   transazione. Se il processo si interrompe, al riavvio lo stesso lotto (stesso
 *   nonce, stesso commitment) viene confrontato con il registro e completato,
 *   senza doppioni;
 * - se registro e database non coincidono (per esempio un altro account ha
 *   scritto nel registro, o il database è stato azzerato) l'ancoraggio si
 *   ferma e segnala il conflitto: nessun tentativo di "aggiustare" da solo.
 *
 * Il nonce non compare mai nei log.
 */

import { batchCommitment, leafHash, merkleRoot, newNonce } from './merkle.js';

/** Errore di incoerenza fra database e registro: richiede un intervento umano. */
export class AnchorConflictError extends Error {}

/**
 * Lotto come salvato nel database.
 * @typedef {object} BatchRecord
 * @property {number} batchId - Identificativo nel registro.
 * @property {number} windowId - Indice della finestra temporale.
 * @property {string|null} nonce - 32 byte esadecimali, solo off-chain;
 *           null dopo la cancellazione a scadenza.
 * @property {string|null} root - Radice di Merkle esadecimale; null dopo la cancellazione.
 * @property {number|null} eventCount - Numero di eventi; null dopo la cancellazione.
 * @property {string} commitment - Commitment con prefisso 0x.
 * @property {'pending'|'anchored'|'erasing'|'erased'} status
 * @property {Date} createdAt
 * @property {string|null} [txHash]
 * @property {number|null} [blockNumber]
 * @property {Date|null} [anchoredAt]
 */

/**
 * Funzioni dell'archivio usate per i lotti (implementate da MongoEventStore
 * e MemoryEventStore).
 * @typedef {object} BatchStore
 * @property {(from: Date, to: Date) => Promise<Array<{gatewayId: string, seq: number, envelope: object}>>} eventsReceivedBetween
 * @property {() => Promise<Date|null>} earliestUnanchoredReceivedAt
 * @property {() => Promise<BatchRecord|null>} lastBatch
 * @property {(batch: BatchRecord) => Promise<void>} insertBatch
 * @property {(batchId: number, result: {txHash: string|null, blockNumber: number|null, anchoredAt: Date}, from: Date, to: Date) => Promise<number>} markBatchAnchored
 */

export class BatchAnchorer {
  /**
   * @param {object} options
   * @param {BatchStore} options.store
   * @param {import('./registry.js').AnchorRegistry} options.registry
   * @param {(level: string, msg: string, fields?: object) => void} [options.log]
   * @param {() => Date} [options.now] - Orologio, sostituibile nei test.
   * @param {Date} [options.startedAt] - Istante di avvio del backend.
   * @param {number} [options.graceMs] - Attesa dopo la chiusura di una finestra,
   *        per lasciar terminare l'archiviazione degli ultimi eventi.
   * @param {number} [options.maxBatchesPerRun] - Lotti massimi per esecuzione.
   */
  constructor({ store, registry, log = () => {}, now = () => new Date(), startedAt, graceMs = 5000, maxBatchesPerRun = 24 }) {
    this.store = store;
    this.registry = registry;
    this.log = log;
    this.now = now;
    this.startedAt = startedAt ?? now();
    this.graceMs = graceMs;
    this.maxBatchesPerRun = maxBatchesPerRun;
    /** @type {number|null} Durata della finestra in millisecondi. */
    this.windowMs = null;
    this.running = false;
    this.halted = false;
  }

  /**
   * Legge dal contratto la durata delle finestre. Va chiamata prima di runOnce.
   * @returns {Promise<number>} Durata in secondi.
   */
  async init() {
    const seconds = Number(await this.registry.windowSeconds());
    this.windowMs = seconds * 1000;
    return seconds;
  }

  /**
   * @param {number} windowId
   * @returns {[Date, Date]} Inizio incluso e fine esclusa della finestra.
   */
  bounds(windowId) {
    return [new Date(windowId * this.windowMs), new Date((windowId + 1) * this.windowMs)];
  }

  /**
   * @param {Date} date
   * @returns {number} Indice della finestra che contiene l'istante.
   */
  windowOf(date) {
    return Math.floor(date.getTime() / this.windowMs);
  }

  /**
   * Esegue un giro di ancoraggio: completa un eventuale lotto in sospeso, poi
   * registra le finestre chiuse non ancora ancorate. Non fa nulla se un giro
   * è già in corso o se l'ancoraggio è stato fermato per un conflitto.
   * @returns {Promise<number>} Numero di lotti completati in questo giro.
   */
  async runOnce() {
    if (this.windowMs === null) throw new Error('BatchAnchorer.init() non eseguita');
    if (this.running || this.halted) return 0;
    this.running = true;
    let completed = 0;
    try {
      let last = await this.store.lastBatch();
      if (last?.status === 'pending') {
        await this.#complete(last);
        completed += 1;
      }

      let windowId = await this.#firstCandidateWindow(last);
      let batchId = last ? last.batchId + 1 : Number(await this.registry.nextBatchId());

      while (completed < this.maxBatchesPerRun && this.#isClosed(windowId)) {
        const [from, to] = this.bounds(windowId);
        const events = await this.store.eventsReceivedBetween(from, to);
        if (events.length === 0 && to <= this.startedAt) {
          // Finestra vuota chiusa prima dell'avvio (backend spento): si salta
          // direttamente alla prossima finestra con eventi o a quella dell'avvio.
          windowId = Math.max(windowId + 1, await this.#firstCandidateWindow(null));
          continue;
        }
        const batch = this.#buildBatch(batchId, windowId, events);
        await this.store.insertBatch(batch);
        await this.#complete(batch);
        completed += 1;
        batchId += 1;
        windowId += 1;
      }
    } catch (err) {
      if (err instanceof AnchorConflictError) {
        this.halted = true;
        this.log('error', 'ancoraggio fermato: database e registro non coincidono', { error: err.message });
      } else {
        this.log('warn', 'ancoraggio rimandato al prossimo giro', { error: err.message });
      }
    } finally {
      this.running = false;
    }
    return completed;
  }

  /**
   * Prima finestra da esaminare: la successiva all'ultimo lotto, ma non prima
   * dell'evento non ancorato più vecchio o, se non ce ne sono, dell'avvio.
   * @param {BatchRecord|null} last
   * @returns {Promise<number>}
   */
  async #firstCandidateWindow(last) {
    let candidate = this.windowOf(this.startedAt);
    const earliest = await this.store.earliestUnanchoredReceivedAt();
    if (earliest) candidate = Math.min(candidate, this.windowOf(earliest));
    return last ? Math.max(last.windowId + 1, candidate) : candidate;
  }

  /**
   * @param {number} windowId
   * @returns {boolean} Vero se la finestra è chiusa da almeno graceMs.
   */
  #isClosed(windowId) {
    return this.now().getTime() >= (windowId + 1) * this.windowMs + this.graceMs;
  }

  /**
   * Costruisce un lotto: radice di Merkle, nonce nuovo e commitment.
   * @param {number} batchId
   * @param {number} windowId
   * @param {Array<{envelope: object}>} events - Già ordinati per (gateway_id, seq).
   * @returns {BatchRecord}
   */
  #buildBatch(batchId, windowId, events) {
    const root = merkleRoot(events.map((e) => leafHash(e.envelope)));
    const nonce = newNonce();
    const commitment = batchCommitment(nonce, root, events.length, BigInt(windowId));
    return {
      batchId,
      windowId,
      nonce: nonce.toString('hex'),
      root: root.toString('hex'),
      eventCount: events.length,
      commitment: `0x${commitment.toString('hex')}`,
      status: 'pending',
      createdAt: this.now(),
      txHash: null,
      blockNumber: null,
      anchoredAt: null,
    };
  }

  /**
   * Porta a termine un lotto `pending`: se il registro lo contiene già (il
   * processo si era interrotto dopo l'invio) ne controlla il commitment,
   * altrimenti invia la transazione. Poi segna lotto ed eventi come ancorati.
   * @param {BatchRecord} batch
   * @returns {Promise<void>}
   */
  async #complete(batch) {
    const chainNext = Number(await this.registry.nextBatchId());
    let result;
    if (chainNext > batch.batchId) {
      const onChain = await this.registry.getBatch(BigInt(batch.batchId));
      if (onChain.commitment.toLowerCase() !== batch.commitment) {
        throw new AnchorConflictError(`il lotto ${batch.batchId} nel registro ha un commitment diverso`);
      }
      result = { txHash: null, blockNumber: null };
    } else if (chainNext < batch.batchId) {
      throw new AnchorConflictError(
        `il registro attende il lotto ${chainNext}, il database il lotto ${batch.batchId}`,
      );
    } else {
      result = await this.registry.anchorBatch(BigInt(batch.batchId), batch.commitment, BigInt(batch.windowId));
    }

    const [from, to] = this.bounds(batch.windowId);
    const marked = await this.store.markBatchAnchored(batch.batchId, { ...result, anchoredAt: this.now() }, from, to);
    if (marked !== batch.eventCount) {
      this.log('warn', 'numero di eventi marcati diverso dal lotto', { batch_id: batch.batchId, marked, event_count: batch.eventCount });
    }
    this.log('info', 'lotto ancorato', {
      batch_id: batch.batchId,
      window_id: batch.windowId,
      event_count: batch.eventCount,
      tx_hash: result.txHash,
      block: result.blockNumber,
    });
  }
}
