/**
 * @file Raccoglie gli accessi degli amministratori di sistema e li aggiunge
 * al registro con catena di hash (src/admin-log.js).
 *
 * Uso, dalla cartella backend/ con i container avviati:
 *   npm run admin-log                 raccoglie i nuovi accessi
 *   npm run admin-log -- --verify     verifica la catena e stampa l'ultimo hash
 *   npm run admin-log -- --show 20    mostra le ultime 20 voci
 *
 * Il registro sta in infra/admin-log/access.jsonl (una voce JSON per riga),
 * escluso da Git e con permessi 0600. Docker conserva i log di un container
 * finché il container esiste e solo gli eventi recenti, quindi la raccolta
 * va ripetuta spesso: a ogni sessione di lavoro e, su un server, con cron
 * ogni 15 minuti (vedi README).
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { chainEntries, healthcheckCommand, parseDockerEvent, parseMongoLine, verifyChain } from '../src/admin-log.js';

const run = promisify(execFile);
const BACKEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = join(BACKEND_DIR, 'infra', 'admin-log');
const LOG_FILE = join(LOG_DIR, 'access.jsonl');
const STATE_FILE = join(LOG_DIR, 'state.json');
const MONGO_CONTAINER = 'ac-mongo';
/** Sovrapposizione fra una raccolta e la successiva; i doppioni si scartano. */
const OVERLAP_MS = 60_000;

/** Impronta di una riga d'origine. */
const hashRaw = (s) => createHash('sha256').update(s).digest('hex');

/** Legge le voci del registro, nell'ordine del file. */
function readLog() {
  if (!existsSync(LOG_FILE)) return [];
  return readFileSync(LOG_FILE, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
}

/**
 * Controlli di salute dei container del progetto, per scartare gli `exec`
 * che Docker esegue da solo.
 * @returns {Promise<Map<string, string>>} Nome del container -> riga di comando.
 */
async function projectHealthchecks() {
  const ps = await run('docker', ['ps', '-a', '--filter', 'name=^ac-', '--format', '{{.Names}}']);
  const names = ps.stdout.split('\n').map((n) => n.trim()).filter(Boolean);
  const result = new Map();
  if (names.length === 0) return result;
  const inspect = await run('docker', ['inspect', '--format', '{{.Name}}|{{json .Config.Healthcheck}}', ...names]);
  for (const line of inspect.stdout.split('\n')) {
    const sep = line.indexOf('|');
    if (sep < 0) continue;
    const cmd = healthcheckCommand(JSON.parse(line.slice(sep + 1)));
    if (cmd) result.set(line.slice(0, sep).replace(/^\//, ''), cmd);
  }
  return result;
}

/** Raccoglie i nuovi accessi e li aggiunge al registro. */
async function collect() {
  const appUser = process.env.MONGO_APP_USER;
  if (!appUser) throw new Error('manca MONGO_APP_USER: lanciare con npm run admin-log dalla cartella backend/');

  mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {};
  const startedAt = new Date();

  // Log di MongoDB: alla prima raccolta tutto quello che il container ha.
  const logArgs = ['logs'];
  if (state.since) logArgs.push('--since', state.since);
  logArgs.push(MONGO_CONTAINER);
  const logs = await run('docker', logArgs, { maxBuffer: 256 * 1024 * 1024 });
  const mongoLines = `${logs.stdout}\n${logs.stderr}`.split('\n');

  // Eventi Docker: il demone conserva solo quelli recenti.
  const eventsSince = state.since ?? new Date(startedAt.getTime() - 24 * 3600 * 1000).toISOString();
  const events = await run(
    'docker',
    ['events', '--since', eventsSince, '--until', startedAt.toISOString(), '--filter', 'type=container', '--format', '{{json .}}'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const dockerLines = events.stdout.split('\n');
  const healthchecks = await projectHealthchecks();

  const existing = readLog();
  const seen = new Set(existing.map((r) => r.raw));
  const fresh = [
    ...mongoLines.map((l) => parseMongoLine(l, appUser, hashRaw)),
    ...dockerLines.map((l) => parseDockerEvent(l, hashRaw, healthchecks)),
  ].filter((e) => e && !seen.has(e.raw) && (seen.add(e.raw), true));

  const last = existing.length > 0 ? existing[existing.length - 1] : null;
  const linked = chainEntries(fresh, last);
  if (linked.length > 0) {
    appendFileSync(LOG_FILE, `${linked.map((e) => JSON.stringify(e)).join('\n')}\n`, { mode: 0o600 });
  }
  if (existsSync(LOG_FILE)) chmodSync(LOG_FILE, 0o600);
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ since: new Date(startedAt.getTime() - OVERLAP_MS).toISOString() }),
    { mode: 0o600 },
  );
  const lastHash = linked.length > 0 ? linked[linked.length - 1].hash : last?.hash ?? null;
  console.log(`voci aggiunte: ${linked.length} (totale ${existing.length + linked.length})`);
  if (lastHash) console.log(`ultimo hash: ${lastHash}`);
}

/** Verifica la catena del registro. */
function verify() {
  const result = verifyChain(readLog());
  if (!result.ok) {
    console.log(`CATENA NON VALIDA alla voce ${result.at}: ${result.reason}`);
    process.exitCode = 1;
    return;
  }
  console.log(`catena valida: ${result.count} voci`);
  console.log(`ultimo hash: ${result.lastHash}`);
}

/** Mostra le ultime voci in forma leggibile. */
function show(n) {
  for (const r of readLog().slice(-n)) {
    const who = r.source === 'mongodb' ? `${r.account}@${r.db} da ${r.client}` : `${r.command} in ${r.container}`;
    console.log(`#${r.seq} ${r.at} ${r.source} ${r.action} ${who}`);
  }
}

const args = process.argv.slice(2);
try {
  if (args[0] === '--verify') verify();
  else if (args[0] === '--show') show(Number(args[1]) || 20);
  else await collect();
} catch (err) {
  console.error(`errore: ${err.message}`);
  process.exitCode = 1;
}
