/**
 * @file Backup cifrati del database e dei segreti del backend.
 *
 * Cifratura ibrida a chiave pubblica, con soli algoritmi approvati dal NIST:
 *
 * - ECDH su P-256 fra una chiave effimera, generata per ogni backup, e la
 *   chiave pubblica di backup (SP 800-56A);
 * - derivazione della chiave simmetrica con HKDF-SHA256, sale casuale di
 *   32 byte (SP 800-56C);
 * - AES-256-GCM con IV casuale di 12 byte (SP 800-38D): cifra e autentica.
 *   L'intestazione in chiaro è dato autenticato aggiuntivo (AAD), quindi
 *   non si può alterare senza che la decifratura fallisca.
 *
 * Il server conserva solo la chiave pubblica: può creare backup ma non
 * leggerli. La chiave privata va custodita fuori dal server (per esempio dal
 * DPO su un supporto rimovibile) e serve solo per ripristinare.
 *
 * Formato del file:
 *   "ACBACKUP" (8 byte) | lunghezza intestazione (uint32 BE) | intestazione JSON
 *   | testo cifrato | tag GCM (16 byte)
 *
 * Il contenuto in chiaro è un JSON compresso con gzip:
 *   { format, created_at, db, collections: { nome: [documenti EJSON] },
 *     secrets: { percorso relativo: contenuto base64 } }
 *
 * Questo modulo contiene solo funzioni senza effetti esterni; la lettura del
 * database e dei file sta in scripts/backup.js.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import { BSON } from 'mongodb';

import { batchCommitment, leafHash, merkleRoot } from './anchor/merkle.js';

const MAGIC = Buffer.from('ACBACKUP', 'ascii');
const ALG = 'ECDH-P256+HKDF-SHA256+AES-256-GCM';
const HKDF_INFO = Buffer.from('access-control backup v1', 'utf8');
const TAG_BYTES = 16;
/** Versione del formato del contenuto. */
export const FORMAT = 'access-control-backup/v1';

/**
 * Genera una coppia di chiavi di backup P-256.
 * @returns {{ publicPem: string, privatePem: string }}
 */
export function generateBackupKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

/**
 * Impronta SHA-256 della chiave pubblica (forma SPKI DER), per riconoscere
 * quale chiave privata serve a decifrare un backup.
 * @param {import('node:crypto').KeyObject | string} publicKey
 * @returns {string} Esadecimale.
 */
export function keyId(publicKey) {
  const key = typeof publicKey === 'string' ? createPublicKey(publicKey) : publicKey;
  return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
}

/**
 * Deriva la chiave AES-256 dal segreto condiviso ECDH.
 * @param {Buffer} shared
 * @param {Buffer} salt
 * @returns {Buffer}
 */
function deriveKey(shared, salt) {
  return Buffer.from(hkdfSync('sha256', shared, salt, HKDF_INFO, 32));
}

/**
 * Cifra un contenuto per la chiave pubblica di backup.
 * @param {Buffer} plaintext
 * @param {string} recipientPublicPem - Chiave pubblica di backup (PEM).
 * @param {object} [meta] - Metadati non segreti da mettere nell'intestazione.
 * @returns {Buffer} File cifrato.
 */
export function encryptBackup(plaintext, recipientPublicPem, meta = {}) {
  const recipient = createPublicKey(recipientPublicPem);
  const eph = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = deriveKey(diffieHellman({ privateKey: eph.privateKey, publicKey: recipient }), salt);
  const header = Buffer.from(JSON.stringify({
    v: 1,
    alg: ALG,
    key_id: keyId(recipient),
    epk: eph.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ...meta,
  }), 'utf8');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.length);
  return Buffer.concat([MAGIC, len, header, body, cipher.getAuthTag()]);
}

/**
 * Legge l'intestazione in chiaro di un file di backup, senza decifrarlo.
 * @param {Buffer} file
 * @returns {{ header: object, headerBytes: Buffer, offset: number }}
 * @throws {Error} Se il file non è un backup di questo formato.
 */
export function readHeader(file) {
  if (file.length < MAGIC.length + 4 + TAG_BYTES || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('non è un file di backup del controllo accessi');
  }
  const len = file.readUInt32BE(MAGIC.length);
  const start = MAGIC.length + 4;
  if (start + len + TAG_BYTES > file.length) throw new Error('file di backup troncato');
  const headerBytes = file.subarray(start, start + len);
  const header = JSON.parse(headerBytes.toString('utf8'));
  if (header.v !== 1 || header.alg !== ALG) throw new Error(`formato non supportato: ${header.alg}`);
  return { header, headerBytes, offset: start + len };
}

/**
 * Decifra un file di backup con la chiave privata.
 * @param {Buffer} file
 * @param {string} privatePem - Chiave privata di backup (PEM).
 * @returns {{ header: object, plaintext: Buffer }}
 * @throws {Error} Se la chiave non è quella giusta o il file è stato alterato.
 */
export function decryptBackup(file, privatePem) {
  const { header, headerBytes, offset } = readHeader(file);
  const epk = createPublicKey({ key: Buffer.from(header.epk, 'base64'), format: 'der', type: 'spki' });
  const key = deriveKey(diffieHellman({ privateKey: createPrivateKey(privatePem), publicKey: epk }), Buffer.from(header.salt, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
  decipher.setAAD(headerBytes);
  decipher.setAuthTag(file.subarray(file.length - TAG_BYTES));
  try {
    const plaintext = Buffer.concat([decipher.update(file.subarray(offset, file.length - TAG_BYTES)), decipher.final()]);
    return { header, plaintext };
  } catch {
    throw new Error('decifratura non riuscita: chiave privata sbagliata o file alterato');
  }
}

/**
 * Prepara il contenuto in chiaro di un backup.
 * @param {{ db: string, collections: Record<string, object[]>, secrets?: Record<string, Buffer>, createdAt?: Date }} input
 * @returns {Buffer} JSON compresso.
 */
export function packArchive({ db, collections, secrets = {}, createdAt = new Date() }) {
  const json = BSON.EJSON.stringify({
    format: FORMAT,
    created_at: createdAt.toISOString(),
    db,
    collections,
    secrets: Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, v.toString('base64')])),
  }, { relaxed: false });
  return gzipSync(Buffer.from(json, 'utf8'));
}

/**
 * Legge il contenuto in chiaro di un backup.
 * @param {Buffer} archive
 * @returns {{ db: string, createdAt: string, collections: Record<string, object[]>, secrets: Record<string, Buffer> }}
 */
export function unpackArchive(archive) {
  const data = BSON.EJSON.parse(gunzipSync(archive).toString('utf8'), { relaxed: false });
  if (data.format !== FORMAT) throw new Error(`formato del contenuto non supportato: ${data.format}`);
  return {
    db: data.db,
    createdAt: data.created_at,
    collections: data.collections,
    secrets: Object.fromEntries(Object.entries(data.secrets ?? {}).map(([k, v]) => [k, Buffer.from(v, 'base64')])),
  };
}

/**
 * Verifica che i lotti di un database ripristinato corrispondano al registro
 * on-chain: per ogni lotto ancorato e non ancora cancellato ricalcola la
 * radice di Merkle dagli eventi della finestra e il commitment, e li
 * confronta con quelli del lotto e del contratto.
 *
 * @param {object} store - Archivio sul database ripristinato (eventsReceivedBetween).
 * @param {object[]} batches - Documenti della collezione `batches` ripristinata.
 * @param {number} windowMs - Durata delle finestre.
 * @param {{ getBatch(id: bigint): Promise<{ commitment: string }> } | null} registry - Contratto, o null.
 * I lotti che risultano cancellati on-chain dopo la data del backup sono
 * contati a parte: non sono un errore, perché il backend li ricancella dal
 * database al primo giro della conservazione (src/anchor/retention.js).
 *
 * @returns {Promise<{ checked: number, onChain: number, erasedOnChain: number[], problems: string[] }>}
 */
export async function verifyRestoredBatches(store, batches, windowMs, registry) {
  const problems = [];
  let checked = 0;
  let onChain = 0;
  const erasedOnChain = [];
  for (const b of batches) {
    if (b.status !== 'anchored' || !b.nonce) continue; // lotti cancellati o in sospeso: nulla da ricalcolare
    checked += 1;
    // Number() accetta sia numeri sia tipi BSON come Int32.
    const batchId = Number(b.batch_id);
    const windowId = Number(b.window_id);
    const eventCount = Number(b.event_count);
    const events = await store.eventsReceivedBetween(
      new Date(windowId * windowMs),
      new Date((windowId + 1) * windowMs),
    );
    const root = merkleRoot(events.map((e) => leafHash(e.envelope)));
    if (events.length !== eventCount || root.toString('hex') !== b.root) {
      problems.push(`lotto ${batchId}: gli eventi ripristinati non riproducono la radice registrata`);
      continue;
    }
    const commitment = `0x${batchCommitment(Buffer.from(b.nonce, 'hex'), root, eventCount, BigInt(windowId)).toString('hex')}`;
    if (commitment !== b.commitment) {
      problems.push(`lotto ${batchId}: il commitment ricalcolato non coincide con quello salvato`);
      continue;
    }
    if (registry) {
      const chain = await registry.getBatch(BigInt(batchId));
      if (chain.commitment.toLowerCase() !== commitment) {
        problems.push(`lotto ${batchId}: il commitment non coincide con quello registrato su Besu`);
        continue;
      }
      onChain += 1;
      if (chain.status === 'erased') erasedOnChain.push(batchId);
    }
  }
  return { checked, onChain, erasedOnChain, problems };
}
