/**
 * @file Gestione degli utenti nominativi della dashboard (src/api-users.js).
 *
 * Uso, dalla cartella backend/:
 *   npm run api-user -- --add m.rossi --name "Mario Rossi" --role AUDITOR
 *       Crea l'utente e stampa il suo token personale, UNA sola volta: va
 *       consegnato alla persona in modo riservato (di persona, mai via e-mail).
 *   npm run api-user -- --list
 *       Elenca gli utenti, senza token.
 *   npm run api-user -- --revoke m.rossi
 *       Revoca l'utente: il token smette di funzionare subito, senza riavviare
 *       il backend. L'utente resta nell'elenco, così le sue consultazioni
 *       passate restano attribuibili.
 *
 * Ruoli ammessi: AUDITOR, BIOSICUREZZA, DPO. Per cambiare token a una persona
 * (per esempio se lo ha perso) si revoca l'utente e se ne crea uno nuovo con
 * un altro identificativo, per esempio m.rossi2.
 *
 * Il file infra/api-users.json è escluso da Git e ha permessi 0600. Contiene
 * solo le impronte SHA-256 dei token, mai i token.
 *
 * Creare o revocare un utente è un atto dell'amministratore di sistema: ogni
 * modifica viene depositata nel registro degli accessi degli amministratori
 * (infra/admin-log/pending.jsonl), con l'account di sistema che l'ha fatta.
 * La raccolta (npm run admin-log) la collega alla catena di hash al giro
 * successivo. Così un amministratore non può crearsi in silenzio un utente
 * con un nome inventato per consultare i dati.
 */

import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { userChangeEntry } from '../src/admin-log.js';
import { ROLES, newToken, validateUsers } from '../src/api-users.js';

const BACKEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const USERS_FILE = process.env.API_USERS_FILE || join(BACKEND_DIR, 'infra', 'api-users.json');
const ADMIN_LOG_DIR = join(BACKEND_DIR, 'infra', 'admin-log');
const PENDING_FILE = join(ADMIN_LOG_DIR, 'pending.jsonl');

/**
 * Deposita una modifica agli utenti nel registro degli amministratori.
 * @param {'user_add'|'user_revoke'} action
 * @param {{ id: string, role: string }} user
 */
function recordChange(action, user) {
  let account;
  try {
    account = userInfo().username;
  } catch {
    account = process.env.USER || process.env.USERNAME || 'sconosciuto';
  }
  const entry = userChangeEntry({ action, userId: user.id, role: user.role, account, salt: randomBytes(16).toString('hex') });
  mkdirSync(ADMIN_LOG_DIR, { recursive: true, mode: 0o700 });
  appendFileSync(PENDING_FILE, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  console.log('modifica annotata nel registro degli amministratori (entra nella catena alla prossima raccolta)');
}

/** Legge l'elenco, vuoto se il file non esiste ancora. */
function readUsers() {
  if (!existsSync(USERS_FILE)) return [];
  return validateUsers(JSON.parse(readFileSync(USERS_FILE, 'utf8')));
}

/** Scrive l'elenco dopo averlo controllato, sostituendo il file in un colpo solo. */
function writeUsers(users) {
  validateUsers({ users });
  const tmp = `${USERS_FILE}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ users }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, USERS_FILE);
}

/** Crea un utente e stampa il suo token. */
function add(id, name, role) {
  if (!id || !name || !role) throw new Error('uso: --add ID --name "Nome Cognome" --role AUDITOR|BIOSICUREZZA|DPO');
  if (!ROLES.includes(role)) throw new Error(`ruolo non ammesso: ${role} (ammessi: ${ROLES.join(', ')})`);
  const users = readUsers();
  if (users.some((u) => u.id === id)) throw new Error(`esiste già un utente ${id}: per un nuovo token revocarlo e crearne uno con altro identificativo`);
  const { token, tokenSha256 } = newToken();
  users.push({ id, name: name.trim(), role, token_sha256: tokenSha256, created_at: new Date().toISOString(), revoked_at: null });
  writeUsers(users);
  recordChange('user_add', { id, role });
  if (users.length === 1) {
    console.log('Primo utente creato: da ora la dashboard accetta solo i token personali, non più API_AUDITOR_TOKEN.');
  }
  console.log(`utente ${id} (${name.trim()}, ${role}) creato.`);
  console.log('Token personale, mostrato solo ora: consegnarlo alla persona in modo riservato.');
  console.log(token);
}

/** Elenca gli utenti. */
function list() {
  const users = readUsers();
  if (users.length === 0) {
    console.log('nessun utente: la dashboard usa il token unico API_AUDITOR_TOKEN, se presente');
    return;
  }
  for (const u of users) {
    const state = u.revoked_at ? `revocato il ${u.revoked_at}` : 'attivo';
    console.log(`${u.id.padEnd(16)} ${u.role.padEnd(13)} ${u.name} (${state})`);
  }
}

/** Revoca un utente. */
function revoke(id) {
  const users = readUsers();
  const u = users.find((x) => x.id === id);
  if (!u) throw new Error(`utente ${id} inesistente`);
  if (u.revoked_at) throw new Error(`utente ${id} già revocato il ${u.revoked_at}`);
  u.revoked_at = new Date().toISOString();
  writeUsers(users);
  recordChange('user_revoke', u);
  console.log(`utente ${id} revocato: il suo token non è più accettato`);
}

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
try {
  if (args.includes('--add')) add(opt('--add'), opt('--name'), opt('--role'));
  else if (args.includes('--revoke')) revoke(opt('--revoke'));
  else list();
} catch (err) {
  console.error(`errore: ${err.message}`);
  process.exitCode = 1;
}
