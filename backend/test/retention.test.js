/**
 * @file Test della cancellazione dei lotti alla scadenza della conservazione.
 *
 * Scenario comune: finestre da 60 secondi e conservazione di 2 minuti; due
 * eventi nella prima finestra, uno nella seconda, la terza vuota. I lotti
 * sono ancorati su un registro simulato (fake-registry.js), poi si fa
 * avanzare l'orologio e si controlla che, per ogni lotto scaduto, la
 * cancellazione dal database preceda sempre la dichiarazione nel registro.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { BatchAnchorer } from '../src/anchor/anchorer.js';
import { buildEventProof } from '../src/anchor/proof.js';
import { RetentionManager } from '../src/anchor/retention.js';
import { loadConfig } from '../src/config.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { FakeRegistry, T0, WINDOW_MS, receive } from './fake-registry.js';

const RETENTION_MS = 2 * WINDOW_MS;

describe('cancellazione a scadenza', () => {
  let clock;
  let store;
  let registry;
  let logs;
  let anchorer;

  /** Crea il gestore della conservazione con l'orologio simulato. */
  function retention() {
    return new RetentionManager({
      store,
      registry,
      windowMs: WINDOW_MS,
      retentionMs: RETENTION_MS,
      now: () => new Date(clock.now),
      log: (level, msg, fields) => logs.push({ level, msg, fields }),
    });
  }

  beforeEach(async () => {
    clock = { now: T0 };
    store = new MemoryEventStore();
    registry = new FakeRegistry(clock);
    logs = [];
    await receive(store, 'gw-a', 1, T0 + 1000);
    await receive(store, 'gw-a', 2, T0 + 2000);
    await receive(store, 'gw-a', 3, T0 + WINDOW_MS + 1000);
    anchorer = new BatchAnchorer({ store, registry, now: () => new Date(clock.now), startedAt: new Date(T0) });
    await anchorer.init();
    clock.now = T0 + 3 * WINDOW_MS + 10_000; // tre finestre chiuse
    assert.equal(await anchorer.runOnce(), 3);
  });

  it('non cancella nulla prima della scadenza', async () => {
    clock.now = T0 + WINDOW_MS + RETENTION_MS - 1; // prima finestra non ancora scaduta
    assert.equal(await retention().runOnce(), 0);
    assert.equal(registry.erasures, 0);
    assert.notEqual(await store.findEvent('gw-a', 1), null);
  });

  it('cancella eventi e nonce del lotto scaduto e lo dichiara nel registro', async () => {
    clock.now = T0 + WINDOW_MS + RETENTION_MS; // scaduta solo la prima finestra
    assert.equal(await retention().runOnce(), 1);

    assert.equal(await store.findEvent('gw-a', 1), null);
    assert.equal(await store.findEvent('gw-a', 2), null);
    assert.notEqual(await store.findEvent('gw-a', 3), null); // lotto successivo, non scaduto

    // Restano cancellabili in futuro solo i lotti 1 e 2.
    const remaining = await store.batchesDueForErasure(Infinity, 10);
    assert.deepEqual(remaining.map((b) => b.batchId), [1, 2]);
    const erased = store.batches.get(0);
    assert.equal(erased.status, 'erased');
    assert.equal(erased.nonce, null);
    assert.equal(erased.root, null);
    assert.equal(erased.eventCount, null);
    assert.ok(erased.commitment.startsWith('0x')); // il commitment resta
    assert.equal(registry.batches[0].status, 'erased');
    assert.equal(registry.batches[1].status, 'active');
  });

  it('cancella anche i lotti vuoti, in ordine', async () => {
    clock.now = T0 + 10 * WINDOW_MS;
    assert.equal(await retention().runOnce(), 3);
    assert.deepEqual(registry.batches.map((b) => b.status), ['erased', 'erased', 'erased']);
    assert.equal(store.events.size, 0);
  });

  it('non permette più la prova di un evento cancellato', async () => {
    clock.now = T0 + WINDOW_MS + RETENTION_MS;
    await retention().runOnce();
    await assert.rejects(buildEventProof(store, WINDOW_MS, 'gw-a', 1), /cancellato alla scadenza/);
    const proof = await buildEventProof(store, WINDOW_MS, 'gw-a', 3);
    assert.equal(proof.batchId, 1);
  });

  it('se il registro non risponde, i dati sono già cancellati e la dichiarazione si completa dopo', async () => {
    clock.now = T0 + WINDOW_MS + RETENTION_MS;
    const r = retention();
    registry.failNextSend = true;
    assert.equal(await r.runOnce(), 0);

    // Prima la cancellazione vera: dati spariti, registro ancora "attivo".
    assert.equal(store.batches.get(0).status, 'erasing');
    assert.equal(store.batches.get(0).nonce, null);
    assert.equal(await store.findEvent('gw-a', 1), null);
    assert.equal(registry.batches[0].status, 'active');
    assert.ok(logs.some((l) => l.level === 'warn'));

    assert.equal(await r.runOnce(), 1);
    assert.equal(store.batches.get(0).status, 'erased');
    assert.equal(registry.batches[0].status, 'erased');
  });

  it('dopo un\'interruzione non invia una seconda dichiarazione', async () => {
    clock.now = T0 + WINDOW_MS + RETENTION_MS;
    registry.crashAfterNextSend = true;
    assert.equal(await retention().runOnce(), 0);
    assert.equal(registry.batches[0].status, 'erased');
    assert.equal(store.batches.get(0).status, 'erasing');

    assert.equal(await retention().runOnce(), 1); // nuovo processo
    assert.equal(registry.erasures, 1);
    assert.equal(store.batches.get(0).status, 'erased');
  });

  it('non tocca i lotti non ancorati e segnala gli eventi scaduti rimasti', async () => {
    await receive(store, 'gw-b', 1, clock.now); // finestra W0+3
    registry.failNextSend = true;
    clock.now = T0 + 4 * WINDOW_MS + 10_000;
    await anchorer.runOnce(); // il lotto della finestra W0+3 resta pending
    assert.equal((await store.lastBatch()).status, 'pending');

    clock.now = T0 + 20 * WINDOW_MS;
    assert.equal(await retention().runOnce(), 3); // solo i tre lotti ancorati
    assert.notEqual(await store.findEvent('gw-b', 1), null);
    assert.equal((await store.lastBatch()).status, 'pending');
    assert.ok(logs.some((l) => l.msg.includes('non ancorati') && l.fields.count === 1));
  });

  it('non cancella i lotti coperti da un blocco di conservazione attivo', async () => {
    // Blocco sulla prima finestra (lotto 0), come per un'indagine in corso.
    const w0 = Math.floor(T0 / WINDOW_MS);
    await store.insertHold({
      holdId: 'h-1', status: 'active', note: 'Indagine su ammanco', alertId: null,
      fromWindow: w0, toWindow: w0, createdAt: new Date(T0), releasedAt: null, releaseNote: null,
    });
    clock.now = T0 + 3 * WINDOW_MS + RETENTION_MS; // tutte e tre le finestre scadute
    // Il lotto 0 resta; i lotti 1 e 2 si cancellano lo stesso.
    assert.equal(await retention().runOnce(), 2);
    assert.notEqual(await store.findEvent('gw-a', 1), null);
    assert.equal(store.batches.get(0).status, 'anchored');
    assert.equal(registry.batches[0].status, 'active');
    assert.equal(await store.findEvent('gw-a', 3), null);

    // Alla revoca del blocco, il giro successivo cancella anche il lotto 0.
    await store.releaseHold('h-1', new Date(clock.now), 'Indagine chiusa');
    assert.equal(await retention().runOnce(), 1);
    assert.equal(await store.findEvent('gw-a', 1), null);
    assert.equal(registry.batches[0].status, 'erased');
  });

  it('un blocco non ferma la cancellazione degli altri lotti anche oltre il limite per giro', async () => {
    const w0 = Math.floor(T0 / WINDOW_MS);
    await store.insertHold({
      holdId: 'h-2', status: 'active', note: 'Indagine su ammanco', alertId: null,
      fromWindow: w0, toWindow: w0, createdAt: new Date(T0), releasedAt: null, releaseNote: null,
    });
    clock.now = T0 + 3 * WINDOW_MS + RETENTION_MS;
    const limited = new RetentionManager({
      store, registry, windowMs: WINDOW_MS, retentionMs: RETENTION_MS,
      now: () => new Date(clock.now), log: () => {}, maxBatchesPerRun: 1,
    });
    // Con un solo lotto per giro, il lotto bloccato non occupa il posto degli altri.
    assert.equal(await limited.runOnce(), 1);
    assert.equal(store.batches.get(1).status, 'erased');
  });

  it('non scrive mai nei log il nonce dei lotti cancellati', async () => {
    const nonces = [...store.batches.values()].map((b) => b.nonce);
    clock.now = T0 + 10 * WINDOW_MS;
    await retention().runOnce();
    const text = JSON.stringify(logs);
    for (const nonce of nonces) assert.ok(!text.includes(nonce));
  });
});

describe('configurazione della conservazione', () => {
  const base = {
    MONGO_APP_DB: 'db', MONGO_APP_USER: 'u', MONGO_APP_PASSWORD: 'p',
    MQTT_URL: 'mqtt://127.0.0.1:1884', MQTT_BACKEND_USER: 'b', MQTT_BACKEND_PASSWORD: 'p',
  };
  const anchor = {
    ANCHOR_ADDRESS: '0x0000000000000000000000000000000000000001',
    BESU_RPC_URL: 'http://127.0.0.1:8545',
    BESU_PUBLISHER_PRIVATE_KEY: `0x${'01'.repeat(32)}`,
  };

  it('è disattivata se RETENTION_SECONDS manca', () => {
    assert.equal(loadConfig({ ...base, ...anchor }).retentionMs, null);
  });

  it('legge il periodo in secondi', () => {
    assert.equal(loadConfig({ ...base, ...anchor, RETENTION_SECONDS: '300' }).retentionMs, 300_000);
  });

  it('rifiuta valori non validi e la conservazione senza ancoraggio', () => {
    for (const value of ['0', '-5', '1.5', 'dieci']) {
      assert.throws(() => loadConfig({ ...base, ...anchor, RETENTION_SECONDS: value }), /RETENTION_SECONDS/);
    }
    assert.throws(() => loadConfig({ ...base, RETENTION_SECONDS: '300' }), /ANCHOR_ADDRESS/);
  });
});
