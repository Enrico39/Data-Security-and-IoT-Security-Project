/**
 * @file Utenti nominativi della dashboard e autenticazione dei token personali.
 *
 * Ogni persona autorizzata (auditor, responsabile della biosicurezza, DPO)
 * ha un token personale casuale da 256 bit. Il backend conserva solo
 * l'impronta SHA-256 del token, nel file infra/api-users.json (escluso da
 * Git, permessi 0600): chi legge il file non ottiene token utilizzabili.
 * Per un segreto casuale ad alta entropia basta un hash veloce; le funzioni
 * lente (Argon2id, PBKDF2) servono per le password scelte da persone.
 *
 * Il medico competente non ha accesso alla dashboard: riceve solo gli eventi
 * utili a ricostruire un'esposizione, estratti da chi indaga (registro dei
 * trattamenti, destinatari interni).
 *
 * Se il file non esiste vale il token unico API_AUDITOR_TOKEN, con ruolo
 * AUDITOR, come nelle versioni precedenti: chi non crea utenti non deve
 * cambiare nulla. Se il file esiste, il token unico non è più accettato.
 *
 * Il file viene riletto quando cambia, così l'aggiunta o la revoca di un
 * utente vale subito, senza riavviare il backend.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';

/** Ruoli ammessi. Il ruolo viene registrato anche on-chain (notifyAccess). */
export const ROLES = Object.freeze(['AUDITOR', 'BIOSICUREZZA', 'DPO']);

/** Identificativo: minuscole, cifre, punto, trattino; da 2 a 32 caratteri. */
const ID_PATTERN = /^[a-z0-9][a-z0-9.-]{1,31}$/;

/**
 * Impronta SHA-256 di un token.
 * @param {string} token
 * @returns {Buffer}
 */
export function hashToken(token) {
  return createHash('sha256').update(token, 'utf8').digest();
}

/**
 * Genera un token personale: 32 byte casuali in esadecimale (64 caratteri).
 * @returns {{ token: string, tokenSha256: string }}
 */
export function newToken() {
  const token = randomBytes(32).toString('hex');
  return { token, tokenSha256: hashToken(token).toString('hex') };
}

/**
 * Controlla la struttura dell'elenco degli utenti.
 * @param {unknown} data - Contenuto del file già interpretato come JSON.
 * @returns {Array<{ id: string, name: string, role: string, token_sha256: string, created_at: string, revoked_at: string|null }>}
 * @throws {Error} Se il file non è valido: meglio rifiutare tutti che accettare un elenco sbagliato.
 */
export function validateUsers(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.users)) {
    throw new Error('file degli utenti non valido: manca l\'elenco "users"');
  }
  const ids = new Set();
  for (const u of data.users) {
    if (!u || typeof u.id !== 'string' || !ID_PATTERN.test(u.id)) throw new Error(`identificativo non valido: ${u?.id}`);
    if (ids.has(u.id)) throw new Error(`identificativo ripetuto: ${u.id}`);
    ids.add(u.id);
    if (typeof u.name !== 'string' || u.name.trim() === '') throw new Error(`nome mancante per ${u.id}`);
    if (!ROLES.includes(u.role)) throw new Error(`ruolo non ammesso per ${u.id}: ${u.role}`);
    if (typeof u.token_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(u.token_sha256)) {
      throw new Error(`impronta del token non valida per ${u.id}`);
    }
  }
  return data.users;
}

/**
 * Cerca l'utente attivo il cui token corrisponde. Il confronto avviene in
 * tempo costante e su tutti gli utenti, senza fermarsi al primo.
 * @param {ReturnType<typeof validateUsers>} users
 * @param {string} token
 * @returns {{ id: string, name: string, role: string } | null}
 */
export function findUser(users, token) {
  const candidate = hashToken(token);
  let found = null;
  for (const u of users) {
    const match = timingSafeEqual(candidate, Buffer.from(u.token_sha256, 'hex'));
    if (match && !u.revoked_at && found === null) found = { id: u.id, name: u.name, role: u.role };
  }
  return found;
}

/**
 * Crea la funzione di autenticazione usata dall'API.
 * @param {{ usersFile: string|null, legacyToken?: string|null }} opts - Senza usersFile vale solo il token unico.
 * @returns {{ authenticate(token: string): ({ id: string, name: string|null, role: string } | null), mode(): 'users'|'token'|'none' }}
 */
export function createAuthenticator({ usersFile, legacyToken = null }) {
  let cache = { mtimeMs: -1, users: [] };
  const hasFile = () => usersFile !== null && existsSync(usersFile);

  /** Utenti dal file, riletti solo se il file è cambiato. */
  function users() {
    const { mtimeMs } = statSync(usersFile);
    if (mtimeMs !== cache.mtimeMs) {
      cache = { mtimeMs, users: validateUsers(JSON.parse(readFileSync(usersFile, 'utf8'))) };
    }
    return cache.users;
  }

  return {
    mode() {
      if (hasFile()) return 'users';
      return legacyToken ? 'token' : 'none';
    },
    authenticate(token) {
      if (typeof token !== 'string' || token === '') return null;
      if (hasFile()) return findUser(users(), token);
      if (!legacyToken) return null;
      const a = hashToken(token);
      const b = hashToken(legacyToken);
      return timingSafeEqual(a, b) ? { id: 'auditor', name: null, role: 'AUDITOR' } : null;
    },
  };
}
