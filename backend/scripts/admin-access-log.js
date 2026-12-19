/**
 * @file Raccoglie gli accessi degli amministratori di sistema e li aggiunge
 * al registro con catena di hash (src/admin-log.js).
 *
 * Uso, dalla cartella backend/ con i container avviati:
 *   npm run admin-log                 raccoglie i nuovi accessi e cancella quelli scaduti
 *   npm run admin-log -- --watch [M]  ripete la raccolta ogni M minuti (predefinito 15)
 *   npm run admin-log -- --verify     verifica la catena e stampa l'ultimo hash
 *   npm run admin-log -- --show 20    mostra le ultime 20 voci
 *
 * Il registro sta in infra/admin-log/access.jsonl (una voce JSON per riga),
 * escluso da Git e con permessi 0600. Docker conserva i log di un container
 * finché il container esiste e solo gli eventi recenti, quindi la raccolta
 * va ripetuta spesso: con --watch in un terminale dedicato o, su un server,
 * con cron ogni 15 minuti (vedi README).
 *
 * La raccolta è un processo separato dal backend di proposito: leggere log
 * ed eventi richiede l'accesso a Docker, che equivale a pieni poteri sulla
 * macchina. Il backend, esposto alla rete, non deve averlo.
 *
 * Modifiche agli utenti della dashboard e alle policy dei gateway:
 * scripts/api-user.js e scripts/policy.js le depositano in
 * infra/admin-log/pending.jsonl e la raccolta le collega alla catena.
 *
 * Ancoraggio su Besu (facoltativo, se in .env c'è ADMIN_LOG_ANCHOR_ADDRESS):
 * dopo ogni raccolta la testa del registro viene registrata sul contratto
 * AdminLogAnchor (src/admin-log-anchor.js), così anche la cancellazione delle
 * ultime voci diventa rilevabile. --verify confronta il registro con Besu.
 *
 * Conservazione: le voci più vecchie di ADMIN_LOG_RETENTION_DAYS (predefinito
 * 365, minimo 183 come chiede il provvedimento del Garante) vengono
 * cancellate. Del tratto cancellato si conservano numero e hash dell'ultima
 * voce (il punto di partenza, in state.json): la verifica controlla che il
 * registro riparta esattamente da lì.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  BesuAdminLogAnchor, anchorHeadOfLog, shredPrunedAnchors, verifyAgainstChain,
} from '../src/admin-log-anchor.js';
import {
  GENESIS_CHECKPOINT, chainEntries, healthcheckCommand, parseDockerEvent, parseMongoLine, parsePendingLine,
  pruneBefore, verifyChain,
} from '../src/admin-log.js';

const run = promisify(execFile);
const BACKEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = join(BACKEND_DIR, 'infra', 'admin-log');
const LOG_FILE = join(LOG_DIR, 'access.jsonl');
const STATE_FILE = join(LOG_DIR, 'state.json');
const LOCK_FILE = join(LOG_DIR, 'collect.lock');
/** Modifiche agli utenti della dashboard in attesa di entrare nella catena. */
const PENDING_FILE = join(LOG_DIR, 'pending.jsonl');
const PROCESSING_FILE = join(LOG_DIR, 'pending.processing');
/** Il provvedimento del Garante chiede almeno sei mesi di conservazione. */
const MIN_RETENTION_DAYS = 183;
const MONGO_CONTAINER = 'ac-mongo';
/** Sovrapposizione fra una raccolta e la successiva; i doppioni si scartano. */
const OVERLAP_MS = 60_000;

/** Impronta di una riga d'origine. */
const hashRaw = (s) => createHash('sha256').update(s).digest('hex');

/**
 * Stato della raccolta: ultimo istante letto, punto di partenza della catena
 * e teste ancorate su Besu (con i loro nonce, che restano solo qui).
 */
function readState() {
  const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {};
  return {
    since: state.since ?? null,
    checkpoint: state.checkpoint ?? GENESIS_CHECKPOINT,
    anchors: state.anchors ?? [],
  };
}

/** Scrive lo stato della raccolta. */
function writeState(state) {
  writeAtomic(STATE_FILE, JSON.stringify(state));
}

/**
 * Contratto AdminLogAnchor, se configurato in .env; altrimenti null.
 * @returns {BesuAdminLogAnchor|null}
 */
function anchorRegistry() {
  const address = process.env.ADMIN_LOG_ANCHOR_ADDRESS;
  if (!address) return null;
  const missing = ['BESU_RPC_URL', 'BESU_PUBLISHER_PRIVATE_KEY'].filter((k) => !process.env[k]);
  if (missing.length > 0) throw new Error(`ADMIN_LOG_ANCHOR_ADDRESS presente ma mancano nel file .env: ${missing.join(', ')}`);
  return new BesuAdminLogAnchor({
    rpcUrl: process.env.BESU_RPC_URL,
    publisherKey: process.env.BESU_PUBLISHER_PRIVATE_KEY,
    address,
  });
}

/**
 * Prende le modifiche agli utenti in attesa. Il file viene prima rinominato,
 * così api-user può continuare a scrivere in un file nuovo; se una raccolta
 * precedente si era interrotta, il file rinominato è ancora lì e si riprende.
 * @returns {object[]}
 */
function takePending() {
  if (!existsSync(PROCESSING_FILE) && existsSync(PENDING_FILE)) renameSync(PENDING_FILE, PROCESSING_FILE);
  if (!existsSync(PROCESSING_FILE)) return [];
  const lines = readFileSync(PROCESSING_FILE, 'utf8').split('\n').filter((l) => l.trim() !== '');
  const entries = lines.map(parsePendingLine);
  const bad = entries.filter((e) => e === null).length;
  if (bad > 0) console.error(`${new Date().toISOString()} attenzione: ${bad} righe non valide in pending.processing, scartate`);
  return entries.filter(Boolean);
}

/** Scrive un file sostituendolo in un colpo solo (file temporaneo e rename). */
function writeAtomic(path, content) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, path);
}

/** Giorni di conservazione del registro, dal .env. */
function retentionDays() {
  const days = Number(process.env.ADMIN_LOG_RETENTION_DAYS || 365);
  if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS) {
    throw new Error(`ADMIN_LOG_RETENTION_DAYS deve essere un intero di almeno ${MIN_RETENTION_DAYS} giorni`);
  }
  return days;
}

/**
 * Impedisce due raccolte contemporanee (per esempio --watch e cron), che
 * aggiungerebbero voci con la stessa numerazione. Un blocco lasciato da un
 * processo che non esiste più viene ignorato.
 * @returns {boolean} Vero se il blocco è stato preso.
 */
function takeLock() {
  if (existsSync(LOCK_FILE)) {
    const pid = Number(readFileSync(LOCK_FILE, 'utf8'));
    try {
      process.kill(pid, 0);
      return false; // il processo che ha il blocco è ancora vivo
    } catch {
      unlinkSync(LOCK_FILE);
    }
  }
  try {
    writeFileSync(LOCK_FILE, String(process.pid), { mode: 0o600, flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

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

  const days = retentionDays();
  mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  if (!takeLock()) {
    console.log('raccolta già in corso in un altro processo: salto questo giro');
    return;
  }
  try {
    await collectLocked(appUser, days);
  } finally {
    unlinkSync(LOCK_FILE);
  }
}

/** Raccolta vera e propria, con il blocco preso. */
async function collectLocked(appUser, days) {
  const state = readState();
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

  // Prima di aggiungere si controlla la catena: non si allunga un registro alterato.
  const cutoff = new Date(startedAt.getTime() - days * 24 * 3600 * 1000).toISOString();
  const existing = readLog();
  const check = verifyChain(existing, state.checkpoint);
  if (!check.ok) throw new Error(`catena non valida alla voce ${check.at} (${check.reason}): raccolta sospesa`);
  const seen = new Set(existing.map((r) => r.raw));
  const candidates = [
    ...mongoLines.map((l) => parseMongoLine(l, appUser, hashRaw)),
    ...dockerLines.map((l) => parseDockerEvent(l, hashRaw, healthchecks)),
    ...takePending(),
  ].filter((e) => e && !seen.has(e.raw) && (seen.add(e.raw), true));
  // Gli accessi già oltre la conservazione non si aggiungono: altrimenti
  // voci appena cancellate rientrerebbero dai log ancora presenti in Docker.
  const fresh = candidates.filter((e) => e.at >= cutoff);

  // Il collegamento parte dall'ultima voce o, se il file è vuoto dopo una
  // cancellazione, dal punto di partenza.
  const last = existing.length > 0 ? existing[existing.length - 1]
    : state.checkpoint.seq > 0 ? state.checkpoint : null;
  const linked = chainEntries(fresh, last);
  if (linked.length > 0) {
    appendFileSync(LOG_FILE, `${linked.map((e) => JSON.stringify(e)).join('\n')}\n`, { mode: 0o600 });
  }
  // Le modifiche agli utenti ora sono nella catena (o già c'erano).
  if (existsSync(PROCESSING_FILE)) unlinkSync(PROCESSING_FILE);

  // Cancellazione a scadenza. Prima si scrive il nuovo punto di partenza,
  // poi il registro accorciato: se il processo si interrompe in mezzo, la
  // verifica segnala l'incoerenza invece di nasconderla.
  const all = [...existing, ...linked];
  const pruned = pruneBefore(all, cutoff, state.checkpoint);
  const since = new Date(startedAt.getTime() - OVERLAP_MS).toISOString();
  // Con le voci scadute se ne vanno anche i nonce delle loro teste.
  const anchors = shredPrunedAnchors(state.anchors, pruned.checkpoint);
  writeState({ since, checkpoint: pruned.checkpoint, anchors });
  if (pruned.removed > 0) {
    writeAtomic(LOG_FILE, pruned.kept.map((e) => `${JSON.stringify(e)}\n`).join(''));
  }
  if (existsSync(LOG_FILE)) chmodSync(LOG_FILE, 0o600);

  const lastHash = all.length > 0 ? all[all.length - 1].hash : state.checkpoint.hash;
  console.log(`${new Date().toISOString()} voci aggiunte: ${linked.length}, cancellate perché scadute: ${pruned.removed}, totale: ${pruned.kept.length}`);
  console.log(`ultimo hash: ${lastHash}`);

  // Ancoraggio della testa su Besu. Un errore non annulla la raccolta, già
  // salvata: la testa si ancora al giro successivo.
  const registry = anchorRegistry();
  if (registry) {
    try {
      const result = await anchorHeadOfLog({
        records: pruned.kept,
        anchors,
        registry,
        save: (a) => writeState({ since, checkpoint: pruned.checkpoint, anchors: a }),
      });
      if (result.anchored) {
        console.log(`testa ancorata su Besu: voce ${result.anchored.seq}, testa ${result.anchored.index}`);
      }
    } catch (err) {
      console.error(`${new Date().toISOString()} ancoraggio su Besu rimandato: ${err.message}`);
      process.exitCode = 1;
    } finally {
      registry.close();
    }
  }
}

/** Ripete la raccolta a intervalli, finché il processo non viene fermato. */
async function watch(minutes) {
  if (!Number.isInteger(minutes) || minutes < 1) throw new Error('intervallo non valido: indicare i minuti, per esempio --watch 15');
  console.log(`raccolta ogni ${minutes} ${minutes === 1 ? "minuto" : "minuti"}; Ctrl+C per fermare`);
  for (;;) {
    try {
      await collect();
    } catch (err) {
      // Un errore (per esempio Docker fermo) non ferma la sorveglianza.
      console.error(`${new Date().toISOString()} errore: ${err.message}`);
      process.exitCode = 1;
    }
    await new Promise((r) => { setTimeout(r, minutes * 60_000); });
  }
}

/** Verifica la catena del registro e, se configurato, il confronto con Besu. */
async function verify() {
  const { checkpoint, anchors } = readState();
  const records = readLog();
  const result = verifyChain(records, checkpoint);
  if (!result.ok) {
    console.log(`CATENA NON VALIDA alla voce ${result.at}: ${result.reason}`);
    process.exitCode = 1;
    return;
  }
  if (checkpoint.seq > 0) console.log(`voci 1-${checkpoint.seq} cancellate perché scadute; si riparte dall'hash ${checkpoint.hash}`);
  console.log(`catena valida: ${result.count} voci (fino alla numero ${result.lastSeq})`);
  console.log(`ultimo hash: ${result.lastHash}`);

  const registry = anchorRegistry();
  if (!registry) {
    console.log('ancoraggio su Besu non configurato: la cancellazione delle ultime voci si rileva solo annotando l\'ultimo hash');
    return;
  }
  let chain;
  try {
    chain = await verifyAgainstChain({ records, checkpoint, anchors, registry, retentionDays: retentionDays() });
  } finally {
    registry.close();
  }
  if (chain.problems.length > 0) {
    for (const p of chain.problems) console.log(`PROBLEMA: ${p}`);
    process.exitCode = 1;
    return;
  }
  const lastAnchored = anchors.filter((a) => a.status === 'confirmed').reduce((m, a) => Math.max(m, a.seq), 0);
  console.log(`confronto con Besu riuscito: ${chain.chainHeads} teste registrate, ${chain.checked} ricalcolate dal registro`);
  if (lastAnchored < result.lastSeq) {
    console.log(`voci ${lastAnchored + 1}-${result.lastSeq} non ancora ancorate: lo saranno alla prossima raccolta`);
  }
}

/** Mostra le ultime voci in forma leggibile. */
function show(n) {
  for (const r of readLog().slice(-n)) {
    let who;
    if (r.source === 'mongodb') who = `${r.account}@${r.db} da ${r.client}`;
    else if (r.source === 'api-user' || r.source === 'policy') who = `${r.command} da ${r.account}`;
    else who = `${r.command} in ${r.container}`;
    console.log(`#${r.seq} ${r.at} ${r.source} ${r.action} ${who}`);
  }
}

const args = process.argv.slice(2);
try {
  if (args[0] === '--verify') await verify();
  else if (args[0] === '--watch') await watch(args[1] === undefined ? 15 : Number(args[1]));
  else if (args[0] === '--show') show(Number(args[1]) || 20);
  else await collect();
} catch (err) {
  console.error(`errore: ${err.message}`);
  process.exitCode = 1;
}
