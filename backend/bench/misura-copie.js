/**
 * @file Misura dimensione e tempi delle copie di sicurezza cifrate.
 *
 * Per archivi con n eventi firmati (come quelli del gateway) e i relativi
 * lotti, usa le stesse funzioni di scripts/backup.js (src/backup.js):
 * - packArchive: serializzazione EJSON e compressione gzip;
 * - encryptBackup: ECDH P-256 effimero, HKDF-SHA256, AES-256-GCM;
 * - decryptBackup e unpackArchive: decifratura e lettura.
 * Misura la dimensione del contenuto JSON, del file cifrato e i tempi di
 * cifratura e decifratura (mediana di più ripetizioni). Non misura la lettura
 * da MongoDB, che dipende dal disco e dal database.
 *
 * Gli eventi sono sintetici, con pseudonimi casuali: nessun dato reale. La
 * coppia di chiavi di backup è generata in memoria e non viene salvata.
 *
 * Uso, dalla cartella backend:  node bench/misura-copie.js
 * Scrive docs/relazione/analisi/dati/copie.csv.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decryptBackup, encryptBackup, generateBackupKeys, packArchive, unpackArchive } from '../src/backup.js';
import { canonicalSha256 } from '../src/signature.js';
import { generateGatewayKeys, makeEvent, signEvent } from '../test/helpers.js';

const QUI = dirname(fileURLToPath(import.meta.url));
const USCITA = join(QUI, '..', '..', 'docs', 'relazione', 'analisi', 'dati', 'copie.csv');

/** Numero di eventi negli archivi misurati. */
const DIMENSIONI = [0, 1000, 5000, 10000, 25000, 50000];
/** Ripetizioni per le misure di tempo. */
const RIPETIZIONI = 5;
/** Eventi per lotto: un lotto ogni 20 eventi, per avere anche la collezione dei lotti. */
const EVENTI_PER_LOTTO = 20;

/**
 * Mediana dei tempi di una funzione, in millisecondi.
 * @param {() => void} fn
 * @returns {number}
 */
function medianaMs(fn) {
  const tempi = [];
  for (let i = 0; i < RIPETIZIONI; i++) {
    const t0 = process.hrtime.bigint();
    fn();
    tempi.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  tempi.sort((a, b) => a - b);
  return tempi[Math.floor(tempi.length / 2)];
}

const { publicPem: publicKey, privatePem: privateKey } = generateBackupKeys();
const chiaveGateway = generateGatewayKeys();
const massimo = Math.max(...DIMENSIONI);
const inizio = Date.parse('2026-11-25T10:00:00.000Z');

// Documenti come quelli della collezione events di MongoDB (src/store/mongo-store.js).
const eventi = [];
for (let seq = 1; seq <= massimo; seq++) {
  const ts = new Date(inizio + seq * 60_000);
  const evento = makeEvent({ seq, ts: ts.toISOString(), subject: randomBytes(32).toString('hex') });
  const busta = signEvent(evento, chiaveGateway.privateKey, 'gw-a-k1');
  eventi.push({
    gateway_id: 'gw-a',
    seq,
    envelope: busta,
    event_sha256: canonicalSha256(evento),
    received_at: ts,
    batch_id: Math.floor((seq - 1) / EVENTI_PER_LOTTO),
    anchored_at: ts,
  });
}

const righe = ['eventi,byte_json_gzip,byte_file,ms_cifratura,ms_decifratura'];
for (const n of DIMENSIONI) {
  const lotti = [];
  for (let b = 0; b < Math.ceil(n / EVENTI_PER_LOTTO); b++) {
    lotti.push({
      batch_id: b, window_id: 493_000 + b, nonce: randomBytes(32).toString('hex'),
      root: randomBytes(32).toString('hex'), event_count: EVENTI_PER_LOTTO,
      commitment: `0x${randomBytes(32).toString('hex')}`, status: 'anchored',
    });
  }
  const contenuto = { db: 'access_control', collections: { events: eventi.slice(0, n), batches: lotti }, secrets: {} };

  let file;
  const msCifratura = medianaMs(() => { file = encryptBackup(packArchive(contenuto), publicKey); });
  let letti;
  const msDecifratura = medianaMs(() => { letti = unpackArchive(decryptBackup(file, privateKey).plaintext); });
  if (letti.collections.events.length !== n) throw new Error(`ripristino incompleto per n=${n}`);

  const byteArchivio = packArchive(contenuto).length;
  righe.push([n, byteArchivio, file.length, msCifratura.toFixed(1), msDecifratura.toFixed(1)].join(','));
  console.log(`n=${String(n).padStart(6)}  archivio ${byteArchivio} B  file ${file.length} B  cifratura ${msCifratura.toFixed(1)} ms  decifratura ${msDecifratura.toFixed(1)} ms`);
}

mkdirSync(dirname(USCITA), { recursive: true });
writeFileSync(USCITA, `${righe.join('\n')}\n`);
console.log(`Scritto ${USCITA}`);
