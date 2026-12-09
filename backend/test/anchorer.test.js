/**
 * @file Test della formazione dei lotti, dell'ancoraggio e delle prove di inclusione.
 *
 * Il registro on-chain è sostituito da FakeRegistry, che applica le stesse
 * regole di AuditAnchor (identificativi consecutivi, finestre crescenti e
 * chiuse, commitment unici) e permette di simulare guasti di rete e
 * interruzioni del processo. L'orologio è simulato: finestre da 60 secondi.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { BatchAnchorer } from '../src/anchor/anchorer.js';
import { buildEventProof, verifyEventProof } from '../src/anchor/proof.js';
import { canonicalSha256 } from '../src/signature.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { generateGatewayKeys, makeEvent, signEvent } from './helpers.js';

const WINDOW_S = 60;
const WINDOW_MS = WINDOW_S * 1000;
/** Inizio di una finestra: 9 dicembre 2026, 10:00:00 UTC. */
const T0 = Date.UTC(2026, 11, 9, 10, 0, 0);
const W0 = T0 / WINDOW_MS;

/** Registro in memoria con le regole di AuditAnchor. */
class FakeRegistry {
  constructor(clock) {
    this.clock = clock;
    /** @type {Array<{commitment: string, windowId: bigint}>} */
    this.batches = [];
    this.accesses = [];
    this.failNextSend = false;
    this.crashAfterNextSend = false;
  }

  async windowSeconds() { return BigInt(WINDOW_S); }

  async nextBatchId() { return BigInt(this.batches.length); }

  async getBatch(batchId) {
    const b = this.batches[Number(batchId)];
    if (!b) throw new Error('BatchNotFound');
    return { ...b, status: 'active' };
  }

  async anchorBatch(batchId, commitment, windowId) {
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error('rete Besu non raggiungibile');
    }
    if (batchId !== BigInt(this.batches.length)) throw new Error('UnexpectedBatchId');
    const last = this.batches.at(-1);
    if (last && windowId <= last.windowId) throw new Error('WindowNotIncreasing');
    if ((windowId + 1n) * BigInt(WINDOW_MS) > BigInt(this.clock.now)) throw new Error('WindowNotClosed');
    if (this.batches.some((b) => b.commitment === commitment)) throw new Error('CommitmentAlreadyAnchored');
    this.batches.push({ commitment, windowId });
    if (this.crashAfterNextSend) {
      // La transazione è confermata ma il processo si interrompe prima di saperlo.
      this.crashAfterNextSend = false;
      throw new Error('processo interrotto dopo l\'invio');
    }
    return { txHash: `0x${'ab'.repeat(32)}`, blockNumber: this.batches.length };
  }

  async notifyAccess(batchId, purpose, actorRole) {
    this.accesses.push({ batchId, purpose, actorRole });
    return { txHash: `0x${'cd'.repeat(32)}`, blockNumber: 99 };
  }
}

const keys = generateGatewayKeys();

/**
 * Archivia un evento firmato come se fosse stato ricevuto all'istante dato.
 * @param {MemoryEventStore} store
 * @param {string} gatewayId
 * @param {number} seq
 * @param {number} receivedAtMs
 */
async function receive(store, gatewayId, seq, receivedAtMs) {
  const event = makeEvent({ gateway_id: gatewayId, seq, ts: new Date(receivedAtMs).toISOString() });
  const envelope = signEvent(event, keys.privateKey, `${gatewayId}-k1`);
  await store.insertEvent({
    gatewayId,
    seq,
    envelope,
    eventSha256: canonicalSha256(event),
    receivedAt: new Date(receivedAtMs),
  });
}

describe('ancoraggio dei lotti', () => {
  let clock;
  let store;
  let registry;
  let logs;

  /** Crea l'anchorer con avvio all'istante indicato (predefinito T0). */
  async function anchorer(startedAtMs = T0) {
    const a = new BatchAnchorer({
      store,
      registry,
      now: () => new Date(clock.now),
      startedAt: new Date(startedAtMs),
      log: (level, msg, fields) => logs.push({ level, msg, fields }),
    });
    await a.init();
    return a;
  }

  beforeEach(() => {
    clock = { now: T0 };
    store = new MemoryEventStore();
    registry = new FakeRegistry(clock);
    logs = [];
  });

  it('forma un lotto per finestra chiusa con gli eventi ordinati e li ancora', async () => {
    await receive(store, 'gw-b', 1, T0 + 10_000);
    await receive(store, 'gw-a', 2, T0 + 20_000);
    await receive(store, 'gw-a', 1, T0 + 30_000);
    await receive(store, 'gw-a', 3, T0 + 70_000);
    clock.now = T0 + 2 * WINDOW_MS + 30_000; // finestre W0 e W0+1 chiuse, W0+2 aperta
    const a = await anchorer();

    assert.equal(await a.runOnce(), 2);
    assert.equal(registry.batches.length, 2);
    assert.deepEqual(registry.batches.map((b) => Number(b.windowId)), [W0, W0 + 1]);

    const batch0 = await store.batchByWindow(W0);
    assert.equal(batch0.status, 'anchored');
    assert.equal(batch0.eventCount, 3);
    assert.equal(batch0.commitment, registry.batches[0].commitment);
    assert.equal((await store.findEvent('gw-a', 3)).batchId, 1);

    // Ordine nel lotto: per gateway e poi per seq, non per arrivo.
    const inWindow = await store.eventsReceivedBetween(new Date(T0), new Date(T0 + WINDOW_MS));
    assert.deepEqual(inWindow.map((e) => `${e.gatewayId}/${e.seq}`), ['gw-a/1', 'gw-a/2', 'gw-b/1']);

    // Nessun lotto per la finestra ancora aperta.
    assert.equal(await a.runOnce(), 0);
  });

  it('attende il margine dopo la chiusura della finestra', async () => {
    clock.now = T0 + WINDOW_MS + 1000; // chiusa da 1 s, margine 5 s
    const a = await anchorer();
    assert.equal(await a.runOnce(), 0);
    clock.now = T0 + WINDOW_MS + 5000;
    assert.equal(await a.runOnce(), 1);
  });

  it('ancora anche le finestre vuote mentre il backend è in funzione', async () => {
    clock.now = T0 + 3 * WINDOW_MS + 10_000;
    const a = await anchorer();
    assert.equal(await a.runOnce(), 3);
    const last = await store.lastBatch();
    assert.equal(last.eventCount, 0);
    assert.equal(last.root, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('salta le finestre vuote di quando il backend era spento', async () => {
    await receive(store, 'gw-a', 1, T0 + 5000); // ricevuto prima di uno spegnimento
    const startedAt = T0 + 10 * WINDOW_MS + 30_000; // riavvio dieci minuti dopo
    clock.now = startedAt + WINDOW_MS;
    const a = await anchorer(startedAt);

    assert.equal(await a.runOnce(), 2);
    assert.deepEqual(registry.batches.map((b) => Number(b.windowId)), [W0, W0 + 10]);
    assert.equal((await store.findEvent('gw-a', 1)).batchId, 0);
  });

  it('parte dall\'identificativo atteso dal registro', async () => {
    registry.batches.push({ commitment: `0x${'01'.repeat(32)}`, windowId: BigInt(W0 - 100) }); // lotto di collaudo
    clock.now = T0 + WINDOW_MS + 10_000;
    const a = await anchorer();
    assert.equal(await a.runOnce(), 1);
    assert.equal((await store.lastBatch()).batchId, 1);
  });

  it('riprova lo stesso lotto dopo un errore di rete, senza doppioni', async () => {
    await receive(store, 'gw-a', 1, T0 + 1000);
    clock.now = T0 + WINDOW_MS + 10_000;
    const a = await anchorer();

    registry.failNextSend = true;
    assert.equal(await a.runOnce(), 0);
    const pending = await store.lastBatch();
    assert.equal(pending.status, 'pending');
    assert.ok(logs.some((l) => l.level === 'warn'));

    assert.equal(await a.runOnce(), 1);
    const done = await store.lastBatch();
    assert.equal(done.status, 'anchored');
    assert.equal(done.commitment, pending.commitment); // stesso nonce, stesso commitment
    assert.equal(registry.batches.length, 1);
  });

  it('completa senza reinviare un lotto già registrato prima di un\'interruzione', async () => {
    clock.now = T0 + WINDOW_MS + 10_000;
    const a = await anchorer();
    registry.crashAfterNextSend = true;
    assert.equal(await a.runOnce(), 0);
    assert.equal(registry.batches.length, 1);
    assert.equal((await store.lastBatch()).status, 'pending');

    const restarted = await anchorer(); // nuovo processo, stesso database
    assert.equal(await restarted.runOnce(), 1);
    assert.equal(registry.batches.length, 1);
    assert.equal((await store.lastBatch()).status, 'anchored');
  });

  it('si ferma se registro e database non coincidono', async () => {
    clock.now = T0 + WINDOW_MS + 10_000;
    const a = await anchorer();
    registry.crashAfterNextSend = true;
    await a.runOnce();
    registry.batches[0].commitment = `0x${'ff'.repeat(32)}`; // commitment diverso nel registro

    const restarted = await anchorer();
    assert.equal(await restarted.runOnce(), 0);
    assert.equal(restarted.halted, true);
    assert.ok(logs.some((l) => l.level === 'error'));
    clock.now += 10 * WINDOW_MS;
    assert.equal(await restarted.runOnce(), 0); // resta fermo
  });

  it('non registra mai il nonce nei log', async () => {
    await receive(store, 'gw-a', 1, T0 + 1000);
    clock.now = T0 + WINDOW_MS + 10_000;
    const a = await anchorer();
    await a.runOnce();
    const { nonce } = await store.lastBatch();
    assert.ok(!JSON.stringify(logs).includes(nonce));
  });
});

describe('prova di inclusione di un evento', () => {
  let store;
  let registry;

  beforeEach(async () => {
    const clock = { now: T0 };
    store = new MemoryEventStore();
    registry = new FakeRegistry(clock);
    for (let seq = 1; seq <= 5; seq += 1) await receive(store, 'gw-a', seq, T0 + seq * 1000);
    await receive(store, 'gw-a', 6, T0 + 2 * WINDOW_MS + 1000); // finestra non ancora chiusa
    clock.now = T0 + WINDOW_MS + 10_000;
    const a = new BatchAnchorer({ store, registry, now: () => new Date(clock.now), startedAt: new Date(T0) });
    await a.init();
    await a.runOnce();
  });

  it('costruisce una prova verificabile e coerente con il registro', async () => {
    const proof = await buildEventProof(store, WINDOW_MS, 'gw-a', 4);
    assert.equal(proof.batchId, 0);
    assert.equal(proof.leafIndex, 3);
    assert.equal(proof.eventCount, 5);
    const result = verifyEventProof(proof);
    assert.equal(result.ok, true);
    assert.equal(result.commitment, (await registry.getBatch(0n)).commitment);
  });

  it('fallisce se l\'evento, il conteggio, il nonce o la prova sono alterati', async () => {
    const proof = await buildEventProof(store, WINDOW_MS, 'gw-a', 2);

    const tampered = structuredClone(proof);
    tampered.envelope.event.type = 'ACCESS_DENIED';
    assert.equal(verifyEventProof(tampered).ok, false);

    const wrongCount = structuredClone(proof);
    wrongCount.eventCount = 6; // stessa radice possibile, ma il commitment cambia
    assert.equal(verifyEventProof(wrongCount).ok, false);

    const wrongNonce = structuredClone(proof);
    wrongNonce.nonce = '00'.repeat(32);
    assert.equal(verifyEventProof(wrongNonce).ok, false);

    const wrongPath = structuredClone(proof);
    wrongPath.path[0] = '00'.repeat(32);
    assert.equal(verifyEventProof(wrongPath).ok, false);
  });

  it('rifiuta eventi inesistenti o non ancora ancorati', async () => {
    await assert.rejects(buildEventProof(store, WINDOW_MS, 'gw-a', 99), /non trovato/);
    await assert.rejects(buildEventProof(store, WINDOW_MS, 'gw-a', 6), /non ancora ancorato/);
  });
});
