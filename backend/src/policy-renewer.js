/**
 * @file Policy dei gateway gestita dal backend, con rinnovo automatico
 * (docs/event-schema.md §6).
 *
 * Per ogni gateway con un file `<gateway_id>.json` nella cartella delle
 * policy (infra/policy/gateways/, esclusa da Git perché contiene pseudonimi)
 * il backend firma e pubblica la policy come messaggio conservato dal broker:
 *
 * - all'avvio, così un gateway riceve subito una policy valida anche se il
 *   backend è rimasto spento a lungo;
 * - ogni `renewMs` (6 ore se non configurato), con validità `validityMs`
 *   (72 ore): finché il gateway è collegato la policy non scade mai, e se
 *   resta isolato il varco si chiude al massimo dopo la validità;
 * - entro un controllo (10 secondi) da ogni modifica del file, così una
 *   revoca fatta con `npm run policy` parte subito.
 *
 * La versione è l'istante di emissione in secondi, e comunque maggiore
 * dell'ultima pubblicata: è sempre più alta delle versioni locali create da
 * provision.py sul Pi, che partono da 1, e cresce anche fra un riavvio e
 * l'altro del backend senza doverla ricordare.
 *
 * Un gateway senza file nella cartella non riceve nulla e continua a usare
 * la policy locale.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { signPolicy } from './policy-signer.js';

/** Identificativo di gateway ammesso nel nome del file e nel topic. */
export const GATEWAY_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const SUBJECT_PATTERN = /^[0-9a-f]{64}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Controlla il contenuto di una policy gestita dal backend: solo `subjects`
 * e `rules`, nella forma che il gateway sa valutare (gateway/policy.py).
 * Versione, emissione e scadenza le aggiunge il backend alla pubblicazione.
 *
 * @param {unknown} content
 * @returns {{ subjects: Record<string, { role: string, active: boolean }>, rules: object[] }}
 * @throws {Error} se il contenuto non è valido.
 */
export function validatePolicyContent(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw new Error('la policy deve essere un oggetto JSON');
  const extra = Object.keys(content).filter((k) => !['subjects', 'rules'].includes(k));
  if (extra.length) throw new Error(`campi non previsti: ${extra.join(', ')}`);
  const { subjects, rules } = content;
  if (!subjects || typeof subjects !== 'object' || Array.isArray(subjects)) throw new Error('subjects deve essere un oggetto');
  for (const [subject, entry] of Object.entries(subjects)) {
    if (!SUBJECT_PATTERN.test(subject)) throw new Error('pseudonimo non valido in subjects');
    if (!entry || typeof entry.role !== 'string' || !entry.role || typeof entry.active !== 'boolean'
      || Object.keys(entry).some((k) => !['role', 'active'].includes(k))) {
      throw new Error(`voce non valida per ${subject.slice(0, 12)}…: servono solo role e active`);
    }
  }
  if (!Array.isArray(rules)) throw new Error('rules deve essere un elenco');
  for (const rule of rules) {
    if (!rule || typeof rule.role !== 'string' || typeof rule.terminal_id !== 'string' || !Array.isArray(rule.shifts)) {
      throw new Error('ogni regola deve avere role, terminal_id e shifts');
    }
    for (const s of rule.shifts) {
      const giorniOk = Array.isArray(s?.days) && s.days.length > 0
        && s.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7);
      if (!giorniOk || !TIME_PATTERN.test(s.from ?? '') || !TIME_PATTERN.test(s.to ?? '')) {
        throw new Error(`turno non valido per il ruolo ${rule.role}: servono days (1-7), from e to (HH:MM)`);
      }
    }
  }
  return { subjects, rules };
}

/** Istante ISO 8601 in UTC, al secondo. */
const isoSeconds = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

export class PolicyRenewer {
  /**
   * @param {object} deps
   * @param {string} deps.dir - Cartella con un file `<gateway_id>.json` per gateway.
   * @param {string | Buffer} deps.privateKeyPem - Chiave di firma delle policy.
   * @param {string} deps.kid - Identificativo della chiave.
   * @param {number} deps.validityMs - Validità di ogni policy pubblicata.
   * @param {number} deps.renewMs - Intervallo fra due rinnovi.
   * @param {(gatewayId: string, envelope: object) => Promise<void>} deps.publish
   *   Pubblica la busta firmata (retained, QoS 1) sul topic della policy.
   * @param {(level: string, msg: string, fields?: object) => void} deps.log
   * @param {() => number} [deps.now]
   */
  constructor({ dir, privateKeyPem, kid, validityMs, renewMs, publish, log, now = Date.now }) {
    if (!(renewMs > 0) || !(validityMs > renewMs)) {
      throw new Error('la validità della policy deve essere maggiore dell\'intervallo di rinnovo');
    }
    Object.assign(this, { dir, privateKeyPem, kid, validityMs, renewMs, publish, log, now });
    /** @type {Map<string, { version: number, issuedAtMs: number, contentSha256: string }>} */
    this.published = new Map();
  }

  /** Gateway con un file di policy nella cartella. */
  gateways() {
    let names;
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    return names
      .filter((n) => n.endsWith('.json'))
      .map((n) => n.slice(0, -'.json'.length))
      .filter((id) => GATEWAY_ID_PATTERN.test(id))
      .sort();
  }

  /**
   * Pubblica la policy dei gateway che ne hanno bisogno: mai pubblicata da
   * questo avvio, contenuto cambiato o rinnovo dovuto. Un file non valido
   * viene segnalato e saltato; per quel gateway resta in vigore l'ultima
   * policy pubblicata, fino alla sua scadenza.
   * @returns {Promise<string[]>} Gateway per cui è stata pubblicata una policy.
   */
  async runOnce() {
    const done = [];
    for (const gatewayId of this.gateways()) {
      let content;
      let contentSha256;
      try {
        const raw = readFileSync(join(this.dir, `${gatewayId}.json`), 'utf8');
        content = validatePolicyContent(JSON.parse(raw));
        contentSha256 = createHash('sha256').update(raw).digest('hex');
      } catch (err) {
        this.log('error', 'policy del gateway non valida: non pubblicata', { gateway_id: gatewayId, error: err.message });
        continue;
      }
      const nowMs = this.now();
      const last = this.published.get(gatewayId);
      const reason = !last ? 'avvio'
        : last.contentSha256 !== contentSha256 ? 'modifica'
          : nowMs - last.issuedAtMs >= this.renewMs ? 'rinnovo' : null;
      if (!reason) continue;

      const version = Math.max(Math.floor(nowMs / 1000), (last?.version ?? 0) + 1);
      const policy = {
        version,
        issued_at: isoSeconds(nowMs),
        expires_at: isoSeconds(nowMs + this.validityMs),
        subjects: content.subjects,
        rules: content.rules,
      };
      try {
        await this.publish(gatewayId, signPolicy(policy, this.privateKeyPem, this.kid));
      } catch (err) {
        this.log('error', 'pubblicazione della policy non riuscita: si ritenta al prossimo controllo', { gateway_id: gatewayId, error: err.message });
        continue;
      }
      this.published.set(gatewayId, { version, issuedAtMs: nowMs, contentSha256 });
      // Nel log solo numeri: nessuno pseudonimo.
      this.log('info', 'policy firmata e pubblicata', {
        gateway_id: gatewayId,
        reason,
        version,
        expires_at: policy.expires_at,
        subjects: Object.keys(content.subjects).length,
        active: Object.values(content.subjects).filter((s) => s.active).length,
      });
      done.push(gatewayId);
    }
    return done;
  }
}
