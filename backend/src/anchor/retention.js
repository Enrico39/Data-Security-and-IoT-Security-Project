/**
 * @file Cancellazione dei lotti alla scadenza del periodo di conservazione.
 *
 * Attua la limitazione della conservazione (art. 5, par. 1, lett. e GDPR) e
 * il "crypto-shredding" descritto in docs/event-schema.md §8.4: un lotto
 * scade quando la sua finestra si è chiusa da più di `retentionMs`.
 *
 * Per ogni lotto scaduto, nell'ordine:
 *  1. cancellazione off-chain: dal database si eliminano gli eventi del lotto
 *     e, dal documento del lotto, nonce, radice e numero di eventi; il lotto
 *     passa allo stato `erasing`;
 *  2. dichiarazione on-chain: si chiama eraseBatch sul contratto e il lotto
 *     passa allo stato `erased`.
 * L'ordine garantisce che il registro non dichiari mai cancellato un lotto i
 * cui dati esistono ancora. Se il processo si interrompe fra i due passi, al
 * giro successivo il lotto `erasing` viene completato: se il contratto lo
 * risulta già cancellato non si invia una seconda transazione.
 *
 * Si cancellano solo lotti già ancorati: gli eventi di un lotto in sospeso
 * restano finché l'ancoraggio non è completato.
 *
 * Nello stesso giro si cancellano gli allarmi (src/alerts.js) i cui eventi
 * sono stati tutti ricevuti prima della fine dell'ultima finestra scaduta:
 * un allarme non sopravvive agli eventi da cui deriva. Lo stesso vale per il
 * registro delle consultazioni della dashboard (src/api.js), che si conserva
 * per lo stesso periodo degli eventi.
 *
 * Eccezione per le indagini (art. 17, par. 3, lett. e, GDPR): i lotti e gli
 * allarmi coperti da un blocco di conservazione attivo (collezione `holds`,
 * creato dalla dashboard dell'auditor con una motivazione) non vengono
 * cancellati finché il blocco non è revocato. Al giro successivo alla
 * revoca, se sono scaduti, vengono cancellati normalmente.
 */

/** Stati del lotto nel database che la cancellazione può far avanzare. */
export const ERASABLE_STATUSES = ['anchored', 'erasing'];

export class RetentionManager {
  /**
   * @param {object} options
   * @param {object} options.store - Archivio con batchesDueForErasure,
   *        eraseBatchData, markBatchErased, countUnanchoredReceivedBefore e
   *        deleteAlertsReceivedBefore, deleteConsultationsBefore e activeHolds.
   * @param {import('./registry.js').AnchorRegistry} options.registry
   * @param {number} options.windowMs - Durata delle finestre in millisecondi.
   * @param {number} options.retentionMs - Periodo di conservazione in millisecondi.
   * @param {(level: string, msg: string, fields?: object) => void} [options.log]
   * @param {() => Date} [options.now]
   * @param {number} [options.maxBatchesPerRun]
   */
  constructor({ store, registry, windowMs, retentionMs, log = () => {}, now = () => new Date(), maxBatchesPerRun = 50 }) {
    if (!Number.isInteger(retentionMs) || retentionMs <= 0) throw new RangeError('periodo di conservazione non valido');
    this.store = store;
    this.registry = registry;
    this.windowMs = windowMs;
    this.retentionMs = retentionMs;
    this.log = log;
    this.now = now;
    this.maxBatchesPerRun = maxBatchesPerRun;
    this.running = false;
    /** Ultimo numero di eventi scaduti ma non ancorati segnalato nel log. */
    this.lastUnanchoredWarning = 0;
  }

  /**
   * Indice dell'ultima finestra scaduta: la sua fine è anteriore a
   * now - retentionMs.
   * @returns {number}
   */
  lastExpiredWindow() {
    return Math.floor((this.now().getTime() - this.retentionMs) / this.windowMs) - 1;
  }

  /**
   * Esegue un giro di cancellazione dei lotti scaduti.
   * @returns {Promise<number>} Lotti dichiarati cancellati in questo giro.
   */
  async runOnce() {
    if (this.running) return 0;
    this.running = true;
    let erased = 0;
    try {
      const held = await this.store.activeHolds();
      const batches = await this.store.batchesDueForErasure(this.lastExpiredWindow(), this.maxBatchesPerRun, held);
      for (const batch of batches) {
        const from = new Date(batch.windowId * this.windowMs);
        const to = new Date((batch.windowId + 1) * this.windowMs);

        if (batch.status === 'anchored') {
          const deleted = await this.store.eraseBatchData(batch.batchId, from, to);
          this.log('info', 'dati del lotto cancellati dal database', { batch_id: batch.batchId, events_deleted: deleted });
        }

        const onChain = await this.registry.getBatch(BigInt(batch.batchId));
        const result = onChain.status === 'erased'
          ? { txHash: null, blockNumber: null }
          : await this.registry.eraseBatch(BigInt(batch.batchId));
        await this.store.markBatchErased(batch.batchId, { ...result, erasedAt: this.now() });
        this.log('info', 'lotto dichiarato cancellato nel registro', {
          batch_id: batch.batchId,
          tx_hash: result.txHash,
          block: result.blockNumber,
        });
        erased += 1;
      }
      const heldRanges = held.map((h) => ({
        from: new Date(h.fromWindow * this.windowMs),
        to: new Date((h.toWindow + 1) * this.windowMs),
      }));
      const alertsDeleted = await this.store.deleteAlertsReceivedBefore(this.#expiredCutoff(), heldRanges);
      if (alertsDeleted > 0) this.log('info', 'allarmi scaduti cancellati', { alerts_deleted: alertsDeleted });
      const consultationsDeleted = await this.store.deleteConsultationsBefore(this.#expiredCutoff());
      if (consultationsDeleted > 0) {
        this.log('info', 'consultazioni scadute cancellate', { consultations_deleted: consultationsDeleted });
      }
      await this.#warnUnanchored();
    } catch (err) {
      this.log('warn', 'cancellazione rimandata al prossimo giro', { error: err.message });
    } finally {
      this.running = false;
    }
    return erased;
  }

  /**
   * Fine dell'ultima finestra scaduta: ciò che è stato ricevuto prima è scaduto.
   * @returns {Date}
   */
  #expiredCutoff() {
    return new Date((this.lastExpiredWindow() + 1) * this.windowMs);
  }

  /**
   * Segnala, una volta per ogni variazione, gli eventi scaduti che non si
   * possono cancellare perché non appartengono a un lotto ancorato.
   * @returns {Promise<void>}
   */
  async #warnUnanchored() {
    const cutoff = this.#expiredCutoff();
    const count = await this.store.countUnanchoredReceivedBefore(cutoff);
    if (count > 0 && count !== this.lastUnanchoredWarning) {
      this.log('warn', 'eventi scaduti non cancellabili perché non ancorati', { count });
    }
    this.lastUnanchoredWarning = count;
  }
}
