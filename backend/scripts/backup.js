/**
 * @file Backup cifrati del database e dei segreti del backend, con prova di ripristino.
 *
 * Uso, dalla cartella backend/ con MongoDB avviato:
 *
 *   npm run backup -- --keygen [--private-out PERCORSO]
 *       Genera la coppia di chiavi di backup. La chiave pubblica va in
 *       infra/backup/backup-public.pem; la privata nel percorso indicato
 *       (predefinito: la cartella home, fuori dal repository) e va poi
 *       spostata su un supporto custodito fuori dal server.
 *
 *   npm run backup
 *       Crea in backups/ un backup cifrato del database e dei segreti, e
 *       cancella i backup più vecchi di BACKUP_RETENTION_DAYS (predefinito 30).
 *
 *   npm run backup -- --test-restore FILE --key PRIVATA
 *       Prova di ripristino: decifra il backup, lo ripristina in un database
 *       temporaneo, ricalcola radice e commitment di ogni lotto e li confronta
 *       con Besu, poi elimina il database temporaneo. Non tocca i dati veri.
 *
 *   npm run backup -- --restore FILE --key PRIVATA
 *       Ripristino reale nel database dell'applicazione, con la stessa
 *       verifica. Procede solo se il database è vuoto (per esempio dopo aver
 *       ricreato il volume di MongoDB): non sovrascrive mai dati esistenti.
 *
 *   Con --secrets-out CARTELLA, entrambe le modalità estraggono anche i
 *   segreti in una cartella nuova fuori dal repository (file 0600).
 *
 * Il backup del database usa l'utente applicativo (minimo privilegio: legge
 * solo il proprio database). La prova di ripristino usa l'utente
 * amministratore, perché deve creare ed eliminare un database temporaneo.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MongoClient } from 'mongodb';

import { BesuAnchorRegistry } from '../src/anchor/registry.js';
import {
  decryptBackup, encryptBackup, generateBackupKeys, keyId, packArchive, readHeader, unpackArchive, verifyRestoredBatches,
} from '../src/backup.js';
import { loadConfig } from '../src/config.js';
import { MongoEventStore } from '../src/store/mongo-store.js';

const BACKEND_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_DIR = resolve(BACKEND_DIR, '..');
const PUBLIC_KEY = join(BACKEND_DIR, 'infra', 'backup', 'backup-public.pem');
const BACKUP_DIR = join(BACKEND_DIR, 'backups');

/** Segreti del backend inclusi nel backup, se presenti (percorsi relativi a backend/). */
const SECRET_PATHS = [
  '.env',
  'infra/pki/ca.key',
  'infra/policy',
  // Impronte dei token personali della dashboard (mai i token).
  'infra/api-users.json',
  // Registro degli accessi degli amministratori, con il suo stato e i nonce
  // delle teste ancorate su Besu: va conservato almeno sei mesi.
  'infra/admin-log',
  // Configurazione del nodo Besu, per ricostruirlo con la stessa identità.
  // I dati della catena (infra/besu/work/) non sono inclusi.
  'infra/besu/node.key',
  'infra/besu/genesis.json',
  'infra/besu/permissions_config.toml',
];

/**
 * Raccoglie i file segreti, ricorrendo nelle cartelle. Un file presente ma
 * non leggibile (per esempio di proprietà dell'utente di un container) non
 * blocca il backup: viene escluso e segnalato.
 * @returns {{ secrets: Record<string, Buffer>, skipped: string[] }}
 */
function collectSecrets() {
  const secrets = {};
  const skipped = [];
  const add = (abs) => {
    if (!existsSync(abs)) return;
    try {
      if (statSync(abs).isDirectory()) {
        for (const name of readdirSync(abs)) add(join(abs, name));
      } else {
        secrets[relative(BACKEND_DIR, abs)] = readFileSync(abs);
      }
    } catch (err) {
      if (err.code !== 'EACCES') throw err;
      skipped.push(relative(BACKEND_DIR, abs));
    }
  };
  for (const p of SECRET_PATHS) add(join(BACKEND_DIR, p));
  return { secrets, skipped };
}

/** Genera la coppia di chiavi di backup. */
function keygen(privateOut) {
  if (existsSync(PUBLIC_KEY)) throw new Error(`esiste già ${relative(BACKEND_DIR, PUBLIC_KEY)}: non la sovrascrivo`);
  const target = resolve(privateOut ?? join(homedir(), 'access-control-backup-private.pem'));
  if (!relative(REPO_DIR, target).startsWith('..')) {
    throw new Error('la chiave privata non può stare dentro il repository: scegliere un percorso esterno');
  }
  if (existsSync(target)) throw new Error(`esiste già ${target}: non la sovrascrivo`);
  if (!existsSync(dirname(target))) throw new Error(`la cartella ${dirname(target)} non esiste`);
  const { publicPem, privatePem } = generateBackupKeys();
  // Prima la privata: se la scrittura fallisce non resta una chiave pubblica
  // senza la privata corrispondente.
  writeFileSync(target, privatePem, { mode: 0o600, flag: 'wx' });
  mkdirSync(dirname(PUBLIC_KEY), { recursive: true, mode: 0o700 });
  writeFileSync(PUBLIC_KEY, publicPem, { mode: 0o644, flag: 'wx' });
  console.log(`chiave pubblica: ${relative(BACKEND_DIR, PUBLIC_KEY)}`);
  console.log(`chiave privata:  ${target} (permessi 0600)`);
  console.log(`impronta: ${keyId(publicPem)}`);
  console.log('Spostare la chiave privata su un supporto custodito fuori dal server: serve solo per ripristinare.');
}

/** Crea un backup cifrato e cancella quelli scaduti. */
async function backup() {
  if (!existsSync(PUBLIC_KEY)) throw new Error('manca la chiave pubblica di backup: lanciare prima npm run backup -- --keygen');
  const config = loadConfig(process.env);
  const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS || 30);
  if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new Error('BACKUP_RETENTION_DAYS deve essere un intero positivo');

  const client = await MongoClient.connect(config.mongo.uri);
  let collections;
  try {
    const db = client.db(config.mongo.dbName);
    collections = {};
    for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
      collections[name] = await db.collection(name).find({}).toArray();
    }
  } finally {
    await client.close();
  }
  const createdAt = new Date();
  const { secrets, skipped } = collectSecrets();
  const archive = packArchive({ db: config.mongo.dbName, collections, secrets, createdAt });
  const file = encryptBackup(archive, readFileSync(PUBLIC_KEY, 'utf8'), {
    created_at: createdAt.toISOString(),
    db: config.mongo.dbName,
  });
  mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const name = `backup-${createdAt.toISOString().replace(/[:.]/g, '-')}.acbk`;
  writeFileSync(join(BACKUP_DIR, name), file, { mode: 0o600 });
  const counts = Object.entries(collections).map(([n, docs]) => `${n} ${docs.length}`).join(', ');
  console.log(`backup creato: backups/${name} (${file.length} byte)`);
  console.log(`collezioni: ${counts}`);
  console.log(`segreti inclusi: ${Object.keys(secrets).join(', ') || 'nessuno'}`);
  for (const f of skipped) console.log(`ATTENZIONE: ${f} non è leggibile ed è stato escluso dal backup`);

  // Conservazione: un backup contiene eventi e nonce che nel database vengono
  // cancellati alla scadenza; tenerlo oltre BACKUP_RETENTION_DAYS renderebbe
  // inefficace la cancellazione.
  const cutoff = createdAt.getTime() - retentionDays * 24 * 3600 * 1000;
  for (const f of readdirSync(BACKUP_DIR).filter((n) => n.endsWith('.acbk'))) {
    const path = join(BACKUP_DIR, f);
    const { header } = readHeader(readFileSync(path));
    if (Date.parse(header.created_at) < cutoff) {
      unlinkSync(path);
      console.log(`backup scaduto cancellato: backups/${f}`);
    }
  }
}

/**
 * Ripristino con verifica contro Besu.
 * - prova (real = false): in un database temporaneo, eliminato alla fine;
 * - reale (real = true): nel database dell'applicazione, solo se è vuoto
 *   (per esempio dopo aver ricreato il volume di MongoDB). Non sovrascrive mai.
 */
async function restore(file, keyPath, real, secretsOut) {
  if (!file || !keyPath) throw new Error('uso: npm run backup -- --test-restore|--restore FILE --key CHIAVE_PRIVATA');
  for (const name of ['MONGO_ROOT_USER', 'MONGO_ROOT_PASSWORD']) {
    if (!process.env[name]) throw new Error(`manca ${name} nel file .env`);
  }
  const config = loadConfig(process.env);
  const { header, plaintext } = decryptBackup(readFileSync(file), readFileSync(keyPath, 'utf8'));
  const data = unpackArchive(plaintext);
  console.log(`backup del ${header.created_at}, database ${data.db}: decifrato e autenticato`);
  console.log(`segreti presenti: ${Object.keys(data.secrets).join(', ') || 'nessuno'}`);
  if (secretsOut) {
    // I segreti si estraggono solo in una cartella nuova fuori dal repository,
    // da cui l'amministratore li ricopia a mano dove servono.
    const dir = resolve(secretsOut);
    if (!relative(REPO_DIR, dir).startsWith('..')) throw new Error('la cartella dei segreti deve stare fuori dal repository');
    if (existsSync(dir)) throw new Error(`esiste già ${dir}: indicare una cartella nuova`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const [rel, content] of Object.entries(data.secrets)) {
      const target = resolve(dir, rel);
      if (relative(dir, target).startsWith('..')) throw new Error(`percorso non valido nel backup: ${rel}`);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, content, { mode: 0o600, flag: 'wx' });
    }
    console.log(`segreti estratti in ${dir} (permessi 0600)`);
  }

  const tmp = real ? config.mongo.dbName : `ac_restore_${randomBytes(4).toString('hex')}`;
  if (real && data.db !== tmp) throw new Error(`il backup è del database ${data.db}, la configurazione usa ${tmp}`);
  const user = encodeURIComponent(process.env.MONGO_ROOT_USER);
  const password = encodeURIComponent(process.env.MONGO_ROOT_PASSWORD);
  const host = process.env.MONGO_HOST ?? '127.0.0.1:27018';
  const { store, client } = await MongoEventStore.connect(`mongodb://${user}:${password}@${host}/${tmp}?authSource=admin`, tmp);
  try {
    const db = client.db(tmp);
    if (real) {
      for (const name of Object.keys(data.collections)) {
        if (await db.collection(name).countDocuments() > 0) {
          throw new Error(`il database ${tmp} non è vuoto (collezione ${name}): ripristino annullato, nulla è stato modificato`);
        }
      }
    }
    for (const [name, docs] of Object.entries(data.collections)) {
      if (docs.length > 0) await db.collection(name).insertMany(docs);
      const restored = await db.collection(name).countDocuments();
      console.log(`  ${name}: ${restored}/${docs.length} documenti ripristinati`);
      if (restored !== docs.length) throw new Error(`ripristino incompleto della collezione ${name}`);
    }
    if (!config.anchor) {
      console.log('ancoraggio non configurato: verifica contro Besu saltata');
      return;
    }
    const registry = new BesuAnchorRegistry(config.anchor);
    const windowMs = Number(await registry.windowSeconds()) * 1000;
    // I lotti si rileggono dal database ripristinato: si verifica ciò che è
    // stato davvero scritto, non la copia in memoria.
    const batches = await db.collection('batches').find({}).toArray();
    const result = await verifyRestoredBatches(store, batches, windowMs, registry);
    console.log(`lotti verificati: ${result.checked}, confermati su Besu: ${result.onChain}`);
    if (result.erasedOnChain.length > 0) {
      console.log(`lotti scaduti dopo il backup e già cancellati su Besu: ${result.erasedOnChain.join(', ')}`);
      console.log('  il backend ne ricancella i dati al primo giro della conservazione');
    }
    if (result.problems.length > 0) {
      for (const p of result.problems) console.log(`  PROBLEMA: ${p}`);
      process.exitCode = 1;
    } else {
      console.log(`${real ? 'RIPRISTINO RIUSCITO' : 'PROVA DI RIPRISTINO RIUSCITA'}: i dati ripristinati corrispondono al registro on-chain`);
    }
  } finally {
    if (!real) {
      await client.db(tmp).dropDatabase();
      console.log(`database temporaneo ${tmp} eliminato`);
    }
    await client.close();
  }
}

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
try {
  if (args.includes('--keygen')) keygen(opt('--private-out'));
  else if (args.includes('--test-restore')) await restore(opt('--test-restore'), opt('--key'), false, opt('--secrets-out'));
  else if (args.includes('--restore')) await restore(opt('--restore'), opt('--key'), true, opt('--secrets-out'));
  else await backup();
} catch (err) {
  console.error(`errore: ${err.message}`);
  process.exitCode = 1;
}

