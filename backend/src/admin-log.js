/**
 * @file Registro degli accessi degli amministratori di sistema.
 *
 * Il provvedimento del Garante del 27 novembre 2008 sugli amministratori di
 * sistema chiede di registrare i loro accessi ai sistemi, con registrazioni
 * complete, inalterabili, con integrità verificabile e conservate almeno sei
 * mesi. MongoDB Community non ha il registro di audit della versione
 * Enterprise, quindi le voci si ricavano da due fonti:
 *
 * - **log di MongoDB**: accessi riusciti (evento 5286306) e falliti
 *   (5286307). Gli accessi riusciti dell'utente applicativo del backend
 *   sono normale funzionamento e non vengono registrati; quelli falliti sì,
 *   per qualunque utente;
 * - **eventi Docker**: i comandi avviati con `docker exec` nei container del
 *   progetto (nome che inizia con `ac-`), cioè gli accessi diretti ai
 *   servizi. Si registra solo il nome del programma, mai gli argomenti, che
 *   potrebbero contenere una password. Docker esegue come `exec` anche i
 *   controlli di salute dei container (quello di Besu ogni 5 secondi): gli
 *   `exec` identici al controllo di salute configurato non sono accessi e
 *   vengono scartati.
 *
 * Una terza fonte sono le modifiche agli utenti della dashboard
 * (scripts/api-user.js) e alle policy dei gateway (scripts/policy.js): ogni
 * creazione e revoca di un utente e ogni modifica di chi può entrare è un
 * atto dell'amministratore e finisce nel registro, con l'account di sistema
 * che l'ha eseguita. Gli script le depositano in un file d'attesa e la
 * raccolta le collega alla catena.
 *
 * Ogni voce contiene l'hash della precedente (`prev`) e il proprio (`hash`),
 * calcolato sulla forma canonica RFC 8785 della voce senza `hash`: modificare,
 * togliere o riordinare una voce spezza la catena, e `verifyChain` lo rileva.
 *
 * Questo modulo contiene solo funzioni pure; la lettura dei log e la
 * scrittura del file stanno in scripts/admin-access-log.js.
 */

import { canonicalSha256 } from './signature.js';

/** Hash di partenza della catena, prima della prima voce. */
export const GENESIS = '0'.repeat(64);

/** Identificativi degli eventi di autenticazione nel log di MongoDB 8. */
const MONGO_AUTH_OK = 5286306;
const MONGO_AUTH_FAILED = 5286307;

/**
 * Voce del registro, prima del collegamento alla catena.
 * @typedef {object} AdminAccess
 * @property {string} at - Istante dell'accesso (ISO 8601, UTC).
 * @property {'mongodb'|'docker'|'api-user'|'policy'} source - Fonte da cui è stato ricavato.
 * @property {'login_ok'|'login_failed'|'exec'|'user_add'|'user_revoke'|'policy_import'|'policy_revoke'|'policy_activate'|'policy_shift'} action - Tipo di accesso.
 * @property {string|null} account - Utente MongoDB, se noto.
 * @property {string|null} db - Database di autenticazione, se noto.
 * @property {string|null} client - Indirizzo di provenienza, se noto.
 * @property {string|null} container - Container di destinazione (docker exec).
 * @property {string|null} command - Programma avviato (docker exec), senza argomenti.
 * @property {string} raw - Impronta SHA-256 della riga d'origine, per evitare doppioni.
 */

/**
 * Ricava una voce da una riga del log di MongoDB (formato JSON strutturato).
 *
 * @param {string} line - Riga del log.
 * @param {string} appUser - Utente applicativo del backend, i cui accessi
 *   riusciti non vengono registrati.
 * @param {(s: string) => string} hashRaw - Funzione per l'impronta della riga.
 * @returns {AdminAccess|null} La voce, o null se la riga non è un accesso da registrare.
 */
export function parseMongoLine(line, appUser, hashRaw) {
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    return null;
  }
  if (rec?.c !== 'ACCESS' || (rec.id !== MONGO_AUTH_OK && rec.id !== MONGO_AUTH_FAILED)) return null;
  const attr = rec.attr ?? {};
  const ok = rec.id === MONGO_AUTH_OK;
  if (ok && attr.user === appUser) return null;
  const at = new Date(rec.t?.$date);
  if (Number.isNaN(at.getTime())) return null;
  return {
    at: at.toISOString(),
    source: 'mongodb',
    action: ok ? 'login_ok' : 'login_failed',
    account: typeof attr.user === 'string' ? attr.user : null,
    db: typeof attr.db === 'string' ? attr.db : null,
    client: typeof attr.client === 'string' ? attr.client : null,
    container: null,
    command: null,
    raw: hashRaw(line),
  };
}

/**
 * Riga di comando con cui Docker esegue un controllo di salute, nella forma
 * in cui compare negli eventi `exec_start`.
 *
 * @param {{ Test?: string[] } | null} healthcheck - `.Config.Healthcheck` di `docker inspect`.
 * @returns {string|null} La riga di comando, o null se il container non ha controlli.
 */
export function healthcheckCommand(healthcheck) {
  const test = healthcheck?.Test;
  if (!Array.isArray(test) || test.length < 2) return null;
  if (test[0] === 'CMD-SHELL') return `/bin/sh -c ${test[1]}`;
  if (test[0] === 'CMD') return test.slice(1).join(' ');
  return null;
}

/**
 * Ricava una voce da un evento Docker in JSON (`docker events --format '{{json .}}'`).
 *
 * @param {string} line - Evento.
 * @param {(s: string) => string} hashRaw - Funzione per l'impronta della riga.
 * @param {Map<string, string>} [healthchecks] - Per ogni container, la riga
 *   di comando del suo controllo di salute (healthcheckCommand), da scartare.
 * @returns {AdminAccess|null} La voce, o null se non è un `docker exec` nei container del progetto.
 */
export function parseDockerEvent(line, hashRaw, healthchecks = new Map()) {
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return null;
  }
  const action = typeof ev?.Action === 'string' ? ev.Action : '';
  const name = ev?.Actor?.Attributes?.name;
  if (ev?.Type !== 'container' || !action.startsWith('exec_start') || typeof name !== 'string' || !name.startsWith('ac-')) {
    return null;
  }
  // "exec_start: mongosh --quiet ..." -> "mongosh": gli argomenti si scartano.
  const cmdline = action.slice('exec_start'.length).replace(/^:\s*/, '');
  if (healthchecks.get(name) === cmdline) return null;
  const program = cmdline.split(/\s+/)[0] || null;
  const nanos = typeof ev.timeNano === 'number' ? ev.timeNano : Number(ev.time) * 1e9;
  const at = new Date(Math.floor(nanos / 1e6));
  if (Number.isNaN(at.getTime())) return null;
  return {
    at: at.toISOString(),
    source: 'docker',
    action: 'exec',
    account: null,
    db: null,
    client: null,
    container: name,
    command: program ? program.split('/').pop() : null,
    raw: hashRaw(line),
  };
}

/**
 * Collega nuove voci alla catena, in ordine di istante.
 *
 * @param {AdminAccess[]} entries - Voci nuove, già prive di doppioni.
 * @param {{ seq: number, hash: string } | null} last - Ultima voce del registro, o null.
 * @returns {Array<AdminAccess & { seq: number, prev: string, hash: string }>}
 */
export function chainEntries(entries, last) {
  const sorted = [...entries].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.raw < b.raw ? -1 : 1));
  let prev = last ? last.hash : GENESIS;
  let seq = last ? last.seq : 0;
  return sorted.map((e) => {
    seq += 1;
    const body = { seq, ...e, prev };
    const linked = { ...body, hash: canonicalSha256(body) };
    prev = linked.hash;
    return linked;
  });
}

/**
 * Voce per una modifica agli utenti della dashboard.
 * @param {{ action: 'user_add'|'user_revoke', userId: string, role: string,
 *   account: string, at?: Date, salt?: string }} opts
 * @returns {AdminAccess}
 */
export function userChangeEntry({ action, userId, role, account, at = new Date(), salt }) {
  const entry = {
    at: at.toISOString(),
    source: 'api-user',
    action,
    account,
    db: null,
    client: null,
    container: null,
    command: `${userId} (${role})`,
  };
  // L'impronta distingue due modifiche identiche nello stesso millisecondo.
  entry.raw = canonicalSha256({ ...entry, salt });
  return entry;
}

/** Modifiche alle policy dei gateway ammesse nel registro (scripts/policy.js). */
export const POLICY_ACTIONS = ['policy_import', 'policy_revoke', 'policy_activate', 'policy_shift'];

/**
 * Voce per una modifica alla policy di un gateway. La descrizione contiene
 * al più lo pseudonimo abbreviato, mai quello completo.
 * @param {{ action: string, description: string, account: string, at?: Date, salt?: string }} opts
 * @returns {AdminAccess}
 */
export function policyChangeEntry({ action, description, account, at = new Date(), salt }) {
  if (!POLICY_ACTIONS.includes(action)) throw new Error(`azione di policy non ammessa: ${action}`);
  const entry = {
    at: at.toISOString(),
    source: 'policy',
    action,
    account,
    db: null,
    client: null,
    container: null,
    command: description,
  };
  entry.raw = canonicalSha256({ ...entry, salt });
  return entry;
}

/**
 * Legge una voce dal file d'attesa delle modifiche agli utenti e alle
 * policy. Le righe non valide vengono scartate.
 * @param {string} line
 * @returns {AdminAccess|null}
 */
export function parsePendingLine(line) {
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    return null;
  }
  const ammessa = (e?.source === 'api-user' && ['user_add', 'user_revoke'].includes(e.action))
    || (e?.source === 'policy' && POLICY_ACTIONS.includes(e.action));
  const ok = e && ammessa
    && typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at))
    && typeof e.account === 'string' && typeof e.command === 'string'
    && typeof e.raw === 'string' && /^[0-9a-f]{64}$/.test(e.raw);
  if (!ok) return null;
  return {
    at: e.at, source: e.source, action: e.action, account: e.account,
    db: null, client: null, container: null, command: e.command, raw: e.raw,
  };
}

/**
 * Punto di partenza della catena: la voce dopo cui inizia il file. All'inizio
 * è la genesi; dopo una cancellazione a scadenza è l'ultima voce cancellata,
 * di cui si conservano solo numero e hash.
 * @typedef {{ seq: number, hash: string }} Checkpoint
 */

/** Punto di partenza di un registro mai potato. */
export const GENESIS_CHECKPOINT = Object.freeze({ seq: 0, hash: GENESIS });

/**
 * Verifica la catena: la prima voce deve seguire il punto di partenza, e
 * ogni voce deve avere numerazione consecutiva, collegamento alla precedente
 * e hash corretto. Così si rileva anche la cancellazione delle prime voci,
 * non solo di quelle in mezzo.
 *
 * @param {object[]} records - Voci del registro, nell'ordine del file.
 * @param {Checkpoint} [checkpoint] - Punto di partenza (predefinito: la genesi).
 * @returns {{ ok: true, count: number, lastSeq: number, lastHash: string } | { ok: false, at: number, reason: string }}
 *   Esito; in caso di errore, numero di riga (da 1) e motivo.
 */
export function verifyChain(records, checkpoint = GENESIS_CHECKPOINT) {
  let prev = checkpoint.hash;
  let seq = checkpoint.seq;
  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    if (r.seq !== seq + 1) return { ok: false, at: i + 1, reason: 'numerazione non consecutiva' };
    if (r.prev !== prev) return { ok: false, at: i + 1, reason: 'collegamento alla voce precedente errato' };
    const { hash, ...body } = r;
    if (canonicalSha256(body) !== hash) return { ok: false, at: i + 1, reason: 'contenuto modificato' };
    prev = hash;
    seq = r.seq;
  }
  return { ok: true, count: records.length, lastSeq: seq, lastHash: prev };
}

/**
 * Cancellazione a scadenza: toglie dall'inizio del registro le voci più
 * vecchie di `cutoff`. Si toglie solo un prefisso, fermandosi alla prima
 * voce non scaduta, così la catena delle voci rimaste resta intatta e
 * verificabile a partire dal nuovo punto di partenza.
 *
 * @param {object[]} records - Voci del registro, nell'ordine del file.
 * @param {string} cutoff - Istante ISO 8601: si tolgono le voci con `at` precedente.
 * @param {Checkpoint} checkpoint - Punto di partenza attuale.
 * @returns {{ kept: object[], removed: number, checkpoint: Checkpoint }}
 */
export function pruneBefore(records, cutoff, checkpoint) {
  let n = 0;
  while (n < records.length && records[n].at < cutoff) n += 1;
  if (n === 0) return { kept: records, removed: 0, checkpoint };
  const last = records[n - 1];
  return { kept: records.slice(n), removed: n, checkpoint: { seq: last.seq, hash: last.hash } };
}
