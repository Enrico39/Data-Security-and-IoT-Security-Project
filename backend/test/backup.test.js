/**
 * @file Test dei backup cifrati (src/backup.js).
 *
 * Le chiavi di backup sono generate in memoria a ogni esecuzione. La verifica
 * dopo il ripristino usa lotti veri, formati e ancorati da BatchAnchorer su
 * FakeRegistry, e convertiti nella forma dei documenti MongoDB.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BatchAnchorer } from '../src/anchor/anchorer.js';
import {
  decryptBackup, encryptBackup, generateBackupKeys, keyId, packArchive, readHeader, unpackArchive, verifyRestoredBatches,
} from '../src/backup.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { FakeRegistry, T0, WINDOW_MS, receive } from './fake-registry.js';

const keys = generateBackupKeys();

describe('cifratura dei backup', () => {
  it('cifra e decifra con la coppia di chiavi giusta', () => {
    const plain = Buffer.from('contenuto di prova');
    const file = encryptBackup(plain, keys.publicPem, { created_at: '2026-12-14T10:00:00.000Z' });
    assert.equal(file.includes(plain), false, 'il contenuto non deve comparire in chiaro');
    const { header, plaintext } = decryptBackup(file, keys.privatePem);
    assert.deepEqual(plaintext, plain);
    assert.equal(header.key_id, keyId(keys.publicPem));
    assert.equal(header.created_at, '2026-12-14T10:00:00.000Z');
  });

  it('usa chiave effimera, sale e IV nuovi a ogni backup', () => {
    const a = readHeader(encryptBackup(Buffer.from('x'), keys.publicPem)).header;
    const b = readHeader(encryptBackup(Buffer.from('x'), keys.publicPem)).header;
    assert.notEqual(a.epk, b.epk);
    assert.notEqual(a.salt, b.salt);
    assert.notEqual(a.iv, b.iv);
  });

  it('rifiuta una chiave privata diversa', () => {
    const other = generateBackupKeys();
    const file = encryptBackup(Buffer.from('segreto'), keys.publicPem);
    assert.throws(() => decryptBackup(file, other.privatePem), /chiave privata sbagliata o file alterato/);
  });

  it('rifiuta un file con il contenuto alterato', () => {
    const file = encryptBackup(Buffer.from('segreto segreto'), keys.publicPem);
    file[file.length - 20] ^= 0x01;
    assert.throws(() => decryptBackup(file, keys.privatePem), /file alterato/);
  });

  it('rifiuta un file con l\'intestazione alterata', () => {
    const file = encryptBackup(Buffer.from('segreto'), keys.publicPem, { created_at: '2026-12-14T10:00:00.000Z' });
    const tampered = Buffer.from(file.toString('latin1').replace('2026-12-14', '2027-12-14'), 'latin1');
    assert.throws(() => decryptBackup(tampered, keys.privatePem), /file alterato/);
  });

  it('riconosce i file che non sono backup', () => {
    assert.throws(() => readHeader(Buffer.from('non è un backup, solo testo qualsiasi')), /non è un file di backup/);
  });
});

describe('contenuto dei backup', () => {
  it('conserva tipi BSON e segreti', () => {
    const when = new Date('2026-12-14T10:00:00.000Z');
    const archive = packArchive({
      db: 'access_control',
      collections: { events: [{ seq: 1, received_at: when }] },
      secrets: { '.env': Buffer.from('X=1\n') },
      createdAt: when,
    });
    const out = unpackArchive(archive);
    assert.equal(out.db, 'access_control');
    assert.ok(out.collections.events[0].received_at instanceof Date);
    assert.equal(out.collections.events[0].received_at.getTime(), when.getTime());
    assert.equal(out.secrets['.env'].toString(), 'X=1\n');
  });
});

describe('verifica dopo il ripristino', () => {
  /** Due lotti ancorati su FakeRegistry, con i documenti `batches` come in MongoDB. */
  async function anchoredFixture() {
    const clock = { now: T0 };
    const store = new MemoryEventStore();
    const registry = new FakeRegistry(clock);
    await receive(store, 'gw-a', 1, T0 + 10_000);
    await receive(store, 'gw-b', 1, T0 + 20_000);
    await receive(store, 'gw-a', 2, T0 + WINDOW_MS + 5_000);
    clock.now = T0 + 2 * WINDOW_MS + 30_000;
    const anchorer = new BatchAnchorer({
      store, registry, now: () => new Date(clock.now), startedAt: new Date(T0), log: () => {},
    });
    await anchorer.init();
    await anchorer.runOnce();
    const docs = [...store.batches.values()].map((b) => ({
      batch_id: b.batchId,
      window_id: b.windowId,
      nonce: b.nonce,
      root: b.root,
      event_count: b.eventCount,
      commitment: b.commitment,
      status: b.status,
    }));
    return { store, registry, docs };
  }

  it('conferma i lotti integri contro il registro on-chain', async () => {
    const { store, registry, docs } = await anchoredFixture();
    const r = await verifyRestoredBatches(store, docs, WINDOW_MS, registry);
    assert.equal(r.checked, docs.length);
    assert.equal(r.onChain, docs.length);
    assert.deepEqual(r.problems, []);
  });

  it('accetta i numeri come tipi BSON (Int32), come dopo la lettura del backup', async () => {
    const { store, registry, docs } = await anchoredFixture();
    const bson = unpackArchive(packArchive({ db: 'x', collections: { batches: docs } })).collections.batches;
    const r = await verifyRestoredBatches(store, bson, WINDOW_MS, registry);
    assert.equal(r.onChain, docs.length);
    assert.deepEqual(r.problems, []);
  });

  it('salta i lotti già cancellati a scadenza', async () => {
    const { store, registry, docs } = await anchoredFixture();
    const erased = { batch_id: docs[0].batch_id, window_id: docs[0].window_id, commitment: docs[0].commitment, status: 'erased' };
    const r = await verifyRestoredBatches(store, [erased, docs[1]], WINDOW_MS, registry);
    assert.equal(r.checked, 1);
    assert.deepEqual(r.problems, []);
  });

  it('riconosce i lotti cancellati su Besu dopo il backup', async () => {
    const { store, registry, docs } = await anchoredFixture();
    registry.batches[0].status = 'erased';
    const r = await verifyRestoredBatches(store, docs, WINDOW_MS, registry);
    assert.deepEqual(r.erasedOnChain, [docs[0].batch_id]);
    assert.deepEqual(r.problems, []);
  });

  it('segnala un evento ripristinato alterato', async () => {
    const { store, registry, docs } = await anchoredFixture();
    const ev = store.events.get('gw-a:1');
    ev.envelope.event.type = 'ACCESS_DENIED';
    const r = await verifyRestoredBatches(store, docs, WINDOW_MS, registry);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /non riproducono la radice/);
  });

  it('segnala un lotto ripristinato che non coincide con Besu', async () => {
    const { store, registry, docs } = await anchoredFixture();
    registry.batches[1].commitment = `0x${'00'.repeat(32)}`;
    const r = await verifyRestoredBatches(store, docs, WINDOW_MS, registry);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /registrato su Besu/);
  });
});
