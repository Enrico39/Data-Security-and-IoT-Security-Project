/**
 * @file Allarmi di sicurezza: PIN errati ripetuti sullo stesso badge.
 *
 * Il gateway blocca già un operatore dopo troppi PIN errati consecutivi, ma
 * il blocco è locale e silenzioso: nessuno ne viene informato, il contatore
 * si azzera con un PIN corretto e ogni gateway ha il proprio. Il backend vede
 * gli eventi di tutti i gateway, quindi può accorgersi di uno schema che
 * il singolo gateway non vede: lo stesso pseudonimo che sbaglia il PIN più
 * volte in poco tempo, anche su porte diverse o con un PIN corretto in mezzo.
 * È il segno tipico di un badge clonato o sottratto usato da chi non conosce
 * il PIN.
 *
 * Regola: si genera un allarme `PIN_FAILURE_BURST` quando, per lo stesso
 * `subject`, ci sono almeno `threshold` dinieghi `PIN_WRONG` o `PIN_LOCKED`
 * con istanti (`ts` dell'evento) compresi in un intervallo di `windowMs`.
 * Si usa l'istante dell'evento e non quello di ricezione, così la regola
 * vale anche per gli eventi arrivati in ritardo dalla coda offline.
 *
 * Più eventi della stessa raffica confluiscono in un unico allarme, che
 * viene esteso invece di crearne uno nuovo per ogni tentativo.
 *
 * Gli allarmi stanno nella collezione `alerts` e contengono lo pseudonimo:
 * servono all'auditor per indagare, ma i log del backend ne riportano solo
 * l'identificativo, il numero di tentativi e i gateway coinvolti. Gli allarmi
 * si cancellano insieme agli eventi alla scadenza della conservazione
 * (src/anchor/retention.js).
 */

import { randomUUID } from 'node:crypto';

/** Tipo di allarme per i PIN errati ripetuti. */
export const PIN_FAILURE_BURST = 'PIN_FAILURE_BURST';

/**
 * Motivi di diniego che contano come tentativo di PIN fallito. Anche
 * `PIN_LOCKED` conta: chi insiste mentre il badge è bloccato sta ancora
 * provando ad entrare.
 */
export const PIN_FAILURE_REASONS = Object.freeze(['PIN_WRONG', 'PIN_LOCKED']);

/**
 * Tentativo fallito, come restituito dall'archivio.
 * @typedef {object} PinFailure
 * @property {string} gatewayId
 * @property {number} seq
 * @property {string} ts - Istante dell'evento (ISO 8601, millisecondi, UTC).
 * @property {Date} receivedAt - Istante di ricezione da parte del backend.
 */

/**
 * Allarme archiviato.
 * @typedef {object} AlertRecord
 * @property {string} alertId - Identificativo casuale (UUID v4).
 * @property {string} type - Tipo di allarme, per ora solo PIN_FAILURE_BURST.
 * @property {string} subject - Pseudonimo dell'operatore coinvolto.
 * @property {'open'} status - Stato; la dashboard dell'auditor potrà chiuderlo.
 * @property {string} firstTs - Istante del primo tentativo compreso.
 * @property {string} lastTs - Istante dell'ultimo tentativo compreso.
 * @property {Array<{ gatewayId: string, seq: number, ts: string }>} events
 *   Riferimenti agli eventi che hanno fatto scattare l'allarme.
 * @property {number} count - Numero di eventi compresi.
 * @property {Date} createdAt - Creazione dell'allarme.
 * @property {Date} updatedAt - Ultima estensione.
 * @property {Date} lastReceivedAt - Ricezione più recente fra gli eventi
 *   compresi; serve per cancellare l'allarme insieme agli eventi.
 */

/**
 * Indica se un evento è un tentativo di PIN fallito.
 * @param {object} event - Evento già validato.
 * @returns {boolean}
 */
export function isPinFailure(event) {
  return event.type === 'ACCESS_DENIED' && PIN_FAILURE_REASONS.includes(event.reason);
}

/**
 * Cerca, fra i tentativi indicati, l'intervallo lungo `windowMs` che contiene
 * il tentativo `pivot` e il maggior numero di tentativi.
 *
 * @param {PinFailure[]} failures - Tentativi ordinati per ts.
 * @param {PinFailure} pivot - Tentativo appena ricevuto.
 * @param {number} windowMs - Ampiezza dell'intervallo.
 * @returns {PinFailure[]} Tentativi dell'intervallo migliore (almeno il pivot).
 */
export function densestWindowAround(failures, pivot, windowMs) {
  const times = failures.map((f) => Date.parse(f.ts));
  const pivotTime = Date.parse(pivot.ts);
  let best = [pivot];
  // Ogni intervallo utile inizia in corrispondenza di un tentativo: si prova
  // ogni inizio possibile e si tiene quello che contiene il pivot e il maggior
  // numero di tentativi. I tentativi sono pochi, il costo è trascurabile.
  for (let i = 0; i < failures.length; i += 1) {
    const start = times[i];
    const end = start + windowMs;
    if (start > pivotTime || end < pivotTime) continue;
    const inside = failures.filter((_, j) => times[j] >= start && times[j] <= end);
    if (inside.length > best.length) best = inside;
  }
  return best;
}

/** Rileva le raffiche di PIN errati e mantiene gli allarmi corrispondenti. */
export class PinFailureDetector {
  /**
   * @param {object} options
   * @param {object} options.store - Archivio con pinFailures, findAlertNear e saveAlert.
   * @param {number} [options.threshold] - Tentativi che fanno scattare l'allarme.
   * @param {number} [options.windowMs] - Intervallo in cui contarli.
   * @param {() => Date} [options.now] - Orologio, sostituibile nei test.
   */
  constructor({ store, threshold = 3, windowMs = 10 * 60 * 1000, now = () => new Date() }) {
    if (!Number.isInteger(threshold) || threshold < 2) throw new RangeError('soglia di tentativi non valida');
    if (!Number.isInteger(windowMs) || windowMs <= 0) throw new RangeError('intervallo non valido');
    this.store = store;
    this.threshold = threshold;
    this.windowMs = windowMs;
    this.now = now;
  }

  /**
   * Esamina un evento appena salvato. Va chiamato solo per gli eventi
   * accettati, non per i duplicati, così un tentativo non conta due volte.
   *
   * @param {object} event - Evento validato.
   * @param {Date} receivedAt - Istante di ricezione.
   * @returns {Promise<{ alert: AlertRecord, created: boolean } | null>}
   *   L'allarme creato o esteso, oppure null se non c'è nulla da segnalare.
   */
  async onAcceptedEvent(event, receivedAt) {
    if (!isPinFailure(event)) return null;
    const pivot = { gatewayId: event.gateway_id, seq: event.seq, ts: event.ts, receivedAt };

    // Tentativi dello stesso badge entro windowMs prima o dopo questo: sono i
    // soli che possono stare con lui in un intervallo di ampiezza windowMs.
    const t = Date.parse(event.ts);
    const failures = await this.store.pinFailures(
      event.subject,
      new Date(t - this.windowMs).toISOString(),
      new Date(t + this.windowMs).toISOString(),
    );
    const burst = densestWindowAround(failures, pivot, this.windowMs);
    if (burst.length < this.threshold) return null;

    const firstTs = burst[0].ts;
    const lastTs = burst[burst.length - 1].ts;
    const lastReceivedAt = new Date(Math.max(...burst.map((f) => f.receivedAt.getTime())));
    const refs = burst.map(({ gatewayId, seq, ts }) => ({ gatewayId, seq, ts }));

    // Un allarme aperto sulla stessa raffica (che termina meno di windowMs
    // prima di questa o inizia meno di windowMs dopo) viene esteso.
    const existing = await this.store.findAlertNear(
      PIN_FAILURE_BURST,
      event.subject,
      new Date(Date.parse(firstTs) - this.windowMs).toISOString(),
      new Date(Date.parse(lastTs) + this.windowMs).toISOString(),
    );
    const now = this.now();
    if (existing) {
      const known = new Set(existing.events.map((e) => `${e.gatewayId}:${e.seq}`));
      const added = refs.filter((r) => !known.has(`${r.gatewayId}:${r.seq}`));
      if (added.length === 0) return null;
      const events = [...existing.events, ...added].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
      const alert = {
        ...existing,
        events,
        count: events.length,
        firstTs: events[0].ts,
        lastTs: events[events.length - 1].ts,
        updatedAt: now,
        lastReceivedAt: new Date(Math.max(existing.lastReceivedAt.getTime(), lastReceivedAt.getTime())),
      };
      await this.store.saveAlert(alert);
      return { alert, created: false };
    }

    /** @type {AlertRecord} */
    const alert = {
      alertId: randomUUID(),
      type: PIN_FAILURE_BURST,
      subject: event.subject,
      status: 'open',
      firstTs,
      lastTs,
      events: refs,
      count: refs.length,
      createdAt: now,
      updatedAt: now,
      lastReceivedAt,
    };
    await this.store.saveAlert(alert);
    return { alert, created: true };
  }
}
