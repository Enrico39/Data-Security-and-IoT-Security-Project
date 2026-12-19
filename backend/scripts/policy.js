/**
 * @file Gestione delle policy dei gateway da parte del backend (src/policy-renewer.js).
 *
 * Il file infra/policy/gateways/<gateway_id>.json (escluso da Git, permessi
 * 0600) è la fonte di chi può entrare da quel gateway: pseudonimi con ruolo e
 * stato, regole con i turni. Il backend lo firma e lo pubblica entro 10
 * secondi da ogni modifica, e lo rinnova da solo prima della scadenza.
 *
 * Uso (dalla cartella backend/):
 *   npm run policy -- import-from-pi <gateway_id> <utente@indirizzo_pi> [--dir <cartella gateway>] [--identity <chiave ssh>]
 *       Legge via SSH la policy del Pi (database del gateway, in sola
 *       lettura) e la importa, senza lasciare file né sul PC né sul Pi.
 *       --dir è la cartella gateway del progetto sul Pi (predefinita
 *       ~/Data-Security-and-IoT-Security-Project/gateway); --identity la
 *       chiave SSH, se non è quella predefinita.
 *   npm run policy -- import <gateway_id> <file>
 *       Come sopra, da un file esportato a mano dal Pi.
 *       Al primo import il file del backend nasce uguale alla policy del Pi;
 *       dopo si aggiungono solo gli pseudonimi nuovi (addetti registrati con
 *       provision.py add-operator) e non si riattivano né si cambiano quelli
 *       già presenti.
 *   npm run policy -- list <gateway_id>
 *       Mostra regole e addetti, con lo pseudonimo abbreviato.
 *   npm run policy -- revoke <gateway_id> <pseudonimo>
 *   npm run policy -- activate <gateway_id> <pseudonimo>
 *       Revoca o riattiva un addetto. Basta l'inizio dello pseudonimo, se
 *       lungo almeno 12 caratteri e senza ambiguità.
 *   npm run policy -- shift <gateway_id> --role <ruolo> --from HH:MM --to HH:MM [--days 1,2,3,4,5] [--terminal <id>]
 *   npm run policy -- shift <gateway_id> --role <ruolo> --closed [--terminal <id>]
 *       Imposta i turni di un ruolo (giorni 1 = lunedì … 7 = domenica,
 *       predefiniti tutti).
 *
 * Ogni modifica è un atto dell'amministratore e finisce nel registro degli
 * amministratori (infra/admin-log/pending.jsonl), con lo pseudonimo abbreviato.
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { policyChangeEntry } from '../src/admin-log.js';
import { GATEWAY_ID_PATTERN, validatePolicyContent } from '../src/policy-renewer.js';

const BACKEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const POLICY_DIR = process.env.POLICY_DIR || join(BACKEND_DIR, 'infra', 'policy', 'gateways');
const ADMIN_LOG_DIR = join(BACKEND_DIR, 'infra', 'admin-log');
const PENDING_FILE = join(ADMIN_LOG_DIR, 'pending.jsonl');
const ABBREVIATO = 12;

/** Annota la modifica nel registro degli amministratori. */
function recordChange(action, description) {
  let account;
  try {
    account = userInfo().username;
  } catch {
    account = process.env.USER || process.env.USERNAME || 'sconosciuto';
  }
  const entry = policyChangeEntry({ action, description, account, salt: randomBytes(16).toString('hex') });
  mkdirSync(ADMIN_LOG_DIR, { recursive: true, mode: 0o700 });
  appendFileSync(PENDING_FILE, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  console.log('modifica annotata nel registro degli amministratori (entra nella catena alla prossima raccolta)');
}

function fileOf(gatewayId) {
  if (!GATEWAY_ID_PATTERN.test(gatewayId ?? '')) throw new Error(`identificativo di gateway non valido: ${gatewayId}`);
  return join(POLICY_DIR, `${gatewayId}.json`);
}

/** Legge la policy del backend per un gateway, o null se non esiste. */
function read(gatewayId) {
  const file = fileOf(gatewayId);
  if (!existsSync(file)) return null;
  return validatePolicyContent(JSON.parse(readFileSync(file, 'utf8')));
}

/** Scrive la policy dopo averla controllata, sostituendo il file in un colpo solo. */
function write(gatewayId, content) {
  validatePolicyContent(content);
  mkdirSync(POLICY_DIR, { recursive: true, mode: 0o700 });
  const file = fileOf(gatewayId);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

function readExisting(gatewayId) {
  const content = read(gatewayId);
  if (!content) throw new Error(`nessuna policy gestita dal backend per ${gatewayId}: importarla prima dal Pi`);
  return content;
}

/** Trova un addetto dallo pseudonimo completo o dal suo inizio. */
function findSubject(content, prefix) {
  const p = (prefix ?? '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(p) || p.length < ABBREVIATO) {
    throw new Error(`indicare lo pseudonimo, o almeno i suoi primi ${ABBREVIATO} caratteri esadecimali`);
  }
  const found = Object.keys(content.subjects).filter((s) => s.startsWith(p));
  if (found.length === 0) throw new Error('nessun addetto con questo pseudonimo');
  if (found.length > 1) throw new Error('pseudonimo ambiguo: indicare più caratteri');
  return found[0];
}

function importFile(gatewayId, path) {
  if (!path) throw new Error('indicare il file esportato dal Pi');
  importFromPi(gatewayId, JSON.parse(readFileSync(path, 'utf8')));
}

/** Cartella predefinita del gateway sul Pi. */
const DEFAULT_PI_DIR = '~/Data-Security-and-IoT-Security-Project/gateway';

/**
 * Legge la policy dal database del gateway con SSH, in sola lettura, e la
 * importa. La policy passa solo per la memoria: nessun file su PC o Pi.
 */
function importViaSsh(gatewayId, target, args) {
  if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9.:_-]+$/.test(target ?? '')) {
    throw new Error('indicare il Pi come utente@indirizzo, per esempio pi@192.168.1.70');
  }
  const o = options(args);
  const dir = o.dir ?? DEFAULT_PI_DIR;
  // La cartella finisce in un comando della shell remota: solo caratteri sicuri.
  if (!/^~?[A-Za-z0-9._/-]+$/.test(dir)) throw new Error('cartella del gateway non valida');
  const python = "import sqlite3; c = sqlite3.connect('file:data/gateway.db?mode=ro', uri=True); "
    + "print(c.execute('SELECT policy_json FROM policy_state').fetchone()[0])";
  const ssh = ['-o', 'ConnectTimeout=10'];
  if (o.identity) ssh.push('-i', o.identity);
  ssh.push(target, `cd ${dir} && python3 -c "${python}"`);
  console.log(`leggo la policy di ${gatewayId} da ${target}…`);
  // Ingresso e errori restano sul terminale, così SSH può chiedere conferme o password.
  const r = spawnSync('ssh', ssh, { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  if (r.error) throw new Error(`impossibile avviare ssh: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`lettura dal Pi non riuscita (ssh ha restituito ${r.status}): controllare indirizzo, utente e --dir`);
  let exported;
  try {
    exported = JSON.parse(r.stdout);
  } catch {
    throw new Error('il Pi non ha restituito una policy valida');
  }
  importFromPi(gatewayId, exported);
}

function importFromPi(gatewayId, exported) {
  // Dal Pi arrivano anche versione, emissione e scadenza: servono solo addetti e regole.
  const fromPi = validatePolicyContent({ subjects: exported.subjects, rules: exported.rules });
  const current = read(gatewayId);
  if (!current) {
    write(gatewayId, fromPi);
    const n = Object.keys(fromPi.subjects).length;
    console.log(`policy di ${gatewayId} creata dal Pi: ${n} addetti, ${fromPi.rules.length} regole`);
    recordChange('policy_import', `${gatewayId}: prima importazione, ${n} addetti`);
    return;
  }
  const nuovi = Object.keys(fromPi.subjects).filter((s) => !(s in current.subjects));
  for (const s of nuovi) current.subjects[s] = fromPi.subjects[s];
  if (nuovi.length === 0) {
    console.log(`nessun addetto nuovo per ${gatewayId}: niente da cambiare`);
    return;
  }
  write(gatewayId, current);
  for (const s of nuovi) console.log(`aggiunto ${s.slice(0, ABBREVIATO)}… (${current.subjects[s].role}, ${current.subjects[s].active ? 'attivo' : 'revocato'})`);
  recordChange('policy_import', `${gatewayId}: aggiunti ${nuovi.map((s) => s.slice(0, ABBREVIATO)).join(', ')}`);
}

function list(gatewayId) {
  const content = readExisting(gatewayId);
  console.log(`Policy di ${gatewayId} gestita dal backend`);
  for (const r of content.rules) {
    const turni = r.shifts.length === 0 ? 'chiuso'
      : r.shifts.map((s) => `giorni ${s.days.join(',')} ${s.from}-${s.to}`).join('; ');
    console.log(`  regola: ruolo ${r.role}, terminale ${r.terminal_id}: ${turni}`);
  }
  for (const [s, e] of Object.entries(content.subjects)) {
    console.log(`  addetto ${s.slice(0, ABBREVIATO)}…  ${e.role}  ${e.active ? 'attivo' : 'revocato'}`);
  }
}

function setActive(gatewayId, prefix, active) {
  const content = readExisting(gatewayId);
  const s = findSubject(content, prefix);
  if (content.subjects[s].active === active) {
    console.log(`${s.slice(0, ABBREVIATO)}… è già ${active ? 'attivo' : 'revocato'}`);
    return;
  }
  content.subjects[s].active = active;
  write(gatewayId, content);
  console.log(`${s.slice(0, ABBREVIATO)}… ${active ? 'riattivato' : 'revocato'} su ${gatewayId}: il backend pubblica la nuova policy entro 10 secondi, se è avviato`);
  recordChange(active ? 'policy_activate' : 'policy_revoke', `${gatewayId}: ${s.slice(0, ABBREVIATO)}`);
}

/** Legge le opzioni --nome valore e --nome (senza valore). */
function options(args) {
  const o = {};
  for (let i = 0; i < args.length; i += 1) {
    const k = args[i];
    if (!k.startsWith('--')) throw new Error(`argomento inatteso: ${k}`);
    if (k === '--closed') o.closed = true;
    else o[k.slice(2)] = args[(i += 1)];
  }
  return o;
}

function shift(gatewayId, args) {
  const o = options(args);
  if (!o.role) throw new Error('indicare il ruolo con --role');
  const content = readExisting(gatewayId);
  let shifts = [];
  if (!o.closed) {
    if (!o.from || !o.to) throw new Error('indicare --from e --to (HH:MM), oppure --closed');
    const days = o.days ? o.days.split(',').map(Number) : [1, 2, 3, 4, 5, 6, 7];
    shifts = [{ days, from: o.from, to: o.to }];
  }
  const regole = content.rules.filter((r) => r.role === o.role && (!o.terminal || r.terminal_id === o.terminal));
  if (regole.length === 0) {
    if (!o.terminal) throw new Error(`nessuna regola per il ruolo ${o.role}: indicare anche --terminal`);
    content.rules.push({ role: o.role, terminal_id: o.terminal, shifts });
  } else if (regole.length > 1) {
    throw new Error(`il ruolo ${o.role} ha regole su più terminali: indicare --terminal`);
  } else {
    regole[0].shifts = shifts;
  }
  write(gatewayId, content);
  const descr = o.closed ? 'chiuso' : `${shifts[0].from}-${shifts[0].to}`;
  console.log(`turni del ruolo ${o.role} su ${gatewayId}: ${descr}`);
  recordChange('policy_shift', `${gatewayId}: ruolo ${o.role} ${descr}`);
}

const [cmd, gatewayId, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'import-from-pi') importViaSsh(gatewayId, rest[0], rest.slice(1));
  else if (cmd === 'import') importFile(gatewayId, rest[0]);
  else if (cmd === 'list') list(gatewayId);
  else if (cmd === 'revoke') setActive(gatewayId, rest[0], false);
  else if (cmd === 'activate') setActive(gatewayId, rest[0], true);
  else if (cmd === 'shift') shift(gatewayId, rest);
  else {
    console.error('Uso: npm run policy -- import-from-pi|import|list|revoke|activate|shift <gateway_id> ...');
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`Errore: ${err.message}`);
  process.exitCode = 1;
}
