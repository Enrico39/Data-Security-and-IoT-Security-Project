/**
 * @file Test dell'ancoraggio su Besu della testa del registro degli
 * amministratori (src/admin-log-anchor.js).
 *
 * Il contratto AdminLogAnchor è sostituito da un registro in memoria con le
 * stesse regole (indici consecutivi, commitment unici, nessuna modifica).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  anchorHeadOfLog, headCommitment, reconcilePending, shredPrunedAnchors, verifyAgainstChain,
} from '../src/admin-log-anchor.js';
import { GENESIS_CHECKPOINT, chainEntries, pruneBefore } from '../src/admin-log.js';

/** Registro in memoria con le regole di AdminLogAnchor. */
class FakeAdminLogAnchor {
  constructor() {
    this.heads = [];
    this.now = Math.floor(Date.parse('2026-12-15T12:00:00Z') / 1000);
    this.failNext = false;
  }

  async headCount() { return this.heads.length; }

  async getHead(i) {
    if (i >= this.heads.length) throw new Error('HeadNotFound');
    return { ...this.heads[i] };
  }

  async anchorHead(index, commitment) {
    if (index !== this.heads.length) throw new Error('UnexpectedIndex');
    if (this.heads.some((h) => h.commitment === commitment)) throw new Error('CommitmentAlreadyAnchored');
    if (this.failNext) {
      this.failNext = false;
      throw new Error('rete Besu non raggiungibile');
    }
    if (this.timeoutNext) {
      // Transazione inviata ma non confermata in tempo: resta in attesa.
      this.timeoutNext = false;
      this.late = { commitment: commitment.toLowerCase(), anchoredAt: this.now };
      throw new Error('timeout');
    }
    this.heads.push({ commitment: commitment.toLowerCase(), anchoredAt: this.now });
    return { txHash: '0xab', blockNumber: this.heads.length };
  }
}

const hashRaw = (s) => createHash('sha256').update(s).digest('hex');

/** Voci del registro di prova, un accesso al giorno dal giorno indicato. */
function entries(fromDay, n) {
  return Array.from({ length: n }, (_, i) => ({
    at: new Date(Date.UTC(2026, 11, fromDay + i, 10)).toISOString(),
    source: 'mongodb', action: 'login_ok', account: 'root', db: 'admin', client: '127.0.0.1:1',
    container: null, command: null, raw: hashRaw(`riga-${fromDay + i}`),
  }));
}

/** Esegue l'ancoraggio salvando lo stato in un oggetto. */
async function anchorOnce(records, state, registry) {
  const result = await anchorHeadOfLog({ records, anchors: state.anchors, registry, save: (a) => { state.anchors = a; } });
  state.anchors = result.anchors;
  return result;
}

describe('ancoraggio della testa del registro degli amministratori', () => {
  it('calcola il commitment con separatore, nonce, numero e hash', () => {
    const nonce = 'ab'.repeat(32);
    const hash = 'cd'.repeat(32);
    const expected = createHash('sha256')
      .update(Buffer.concat([Buffer.from([3]), Buffer.from(nonce, 'hex'), Buffer.from('0000000000000005', 'hex'), Buffer.from(hash, 'hex')]))
      .digest('hex');
    assert.equal(headCommitment(nonce, 5, hash), `0x${expected}`);
    assert.notEqual(headCommitment(nonce, 6, hash), headCommitment(nonce, 5, hash));
  });

  it('ancora la testa solo quando ci sono voci nuove', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 3), null);
    assert.equal((await anchorOnce(log, state, registry)).anchored.seq, 3);
    assert.equal((await anchorOnce(log, state, registry)).anchored, null);
    const more = [...log, ...chainEntries(entries(4, 2), log.at(-1))];
    assert.equal((await anchorOnce(more, state, registry)).anchored.seq, 5);
    assert.equal(registry.heads.length, 2);
    assert.ok(state.anchors.every((a) => a.status === 'confirmed'));
  });

  it('verifica il registro integro contro Besu', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 5), null);
    await anchorOnce(log.slice(0, 3), state, registry);
    await anchorOnce(log, state, registry);
    const r = await verifyAgainstChain({ records: log, checkpoint: GENESIS_CHECKPOINT, anchors: state.anchors, registry, retentionDays: 365 });
    assert.deepEqual(r.problems, []);
    assert.equal(r.checked, 2);
  });

  it('rileva la cancellazione delle ultime voci, che la sola catena non vede', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 5), null);
    await anchorOnce(log, state, registry);
    const truncated = log.slice(0, 3);
    const r = await verifyAgainstChain({ records: truncated, checkpoint: GENESIS_CHECKPOINT, anchors: state.anchors, registry, retentionDays: 365 });
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /voce 5, ancorata su Besu \(testa 0\), manca nel registro/);
  });

  it('rileva lo stato locale perso o ridotto', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 5), null);
    await anchorOnce(log.slice(0, 2), state, registry);
    await anchorOnce(log, state, registry);
    const r = await verifyAgainstChain({ records: log.slice(0, 2), checkpoint: GENESIS_CHECKPOINT, anchors: state.anchors.slice(0, 1), registry, retentionDays: 365 });
    assert.ok(r.problems.some((p) => /su Besu ci sono 2 teste, nello stato locale 1/.test(p)));
    // La raccolta successiva lo segnala anche senza voci nuove da ancorare.
    await assert.rejects(anchorOnce(log, { anchors: state.anchors.slice(0, 1) }, registry), /ancoraggio sospeso/);
    // E l'ancoraggio successivo si ferma invece di proseguire.
    await assert.rejects(anchorOnce(log.slice(0, 2).concat(chainEntries(entries(10, 1), log[1])), { anchors: state.anchors.slice(0, 1) }, registry), /ancoraggio sospeso/);
  });

  it('rileva una voce ancorata modificata', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 3), null);
    await anchorOnce(log, state, registry);
    const forged = log.map((r) => ({ ...r }));
    forged[2].hash = 'ee'.repeat(32);
    const r = await verifyAgainstChain({ records: forged, checkpoint: GENESIS_CHECKPOINT, anchors: state.anchors, registry, retentionDays: 365 });
    assert.match(r.problems[0], /non corrisponde alla testa 0/);
  });

  it('riprende dopo un invio non riuscito con la stessa testa, senza doppioni', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 3), null);
    registry.failNext = true;
    await assert.rejects(anchorOnce(log, state, registry), /non raggiungibile/);
    assert.equal(state.anchors[0].status, 'pending');
    const sent = state.anchors[0].commitment;
    // Al giro successivo la testa in sospeso, assente su Besu, si invia di nuovo identica.
    await anchorOnce(log, state, registry);
    assert.equal(registry.heads.length, 1);
    assert.equal(registry.heads[0].commitment, sent);
    assert.deepEqual(state.anchors.map((a) => [a.index, a.status]), [[0, 'confirmed']]);
  });

  it('conferma una testa la cui transazione arriva dopo la scadenza dell\'attesa', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 3), null);
    registry.timeoutNext = true;
    await assert.rejects(anchorOnce(log, state, registry), /timeout/);
    // La transazione vecchia viene inclusa più tardi.
    registry.heads.push(registry.late);
    const r = await anchorOnce(log, state, registry);
    assert.equal(r.anchored, null);
    assert.equal(registry.heads.length, 1);
    assert.deepEqual(state.anchors.map((a) => [a.index, a.status]), [[0, 'confirmed']]);
    const v = await verifyAgainstChain({ records: log, checkpoint: GENESIS_CHECKPOINT, anchors: state.anchors, registry, retentionDays: 365 });
    assert.deepEqual(v.problems, []);
  });

  it('conferma una testa inviata ma non annotata per un\'interruzione', async () => {
    const registry = new FakeAdminLogAnchor();
    const log = chainEntries(entries(1, 3), null);
    const pending = { index: 0, seq: 3, nonce: '11'.repeat(32), commitment: headCommitment('11'.repeat(32), 3, log[2].hash), status: 'pending' };
    await registry.anchorHead(0, pending.commitment);
    assert.deepEqual((await reconcilePending([pending], registry)).map((a) => a.status), ['confirmed']);
  });

  it('cancella i nonce delle teste scadute e controlla che siano davvero vecchie', async () => {
    const registry = new FakeAdminLogAnchor();
    const state = { anchors: [] };
    const log = chainEntries(entries(1, 5), null);
    registry.now = Math.floor(Date.parse('2026-12-02T12:00:00Z') / 1000);
    await anchorOnce(log.slice(0, 2), state, registry);
    registry.now = Math.floor(Date.parse('2026-12-06T12:00:00Z') / 1000);
    await anchorOnce(log, state, registry);

    // Un anno dopo le prime due voci scadono, le altre no (conservazione di 365 giorni).
    const now = new Date('2027-12-03T00:00:00Z');
    const pruned = pruneBefore(log, '2026-12-03T00:00:00.000Z', GENESIS_CHECKPOINT);
    const anchors = shredPrunedAnchors(state.anchors, pruned.checkpoint);
    assert.equal(anchors[0].nonce, null);
    assert.notEqual(anchors[1].nonce, null);
    const ok = await verifyAgainstChain({ records: pruned.kept, checkpoint: pruned.checkpoint, anchors, registry, now, retentionDays: 365 });
    assert.deepEqual(ok.problems, []);

    // Spacciare per scadute voci recenti, per nasconderne la cancellazione, viene rilevato.
    const fake = pruneBefore(log, '2027-01-01T00:00:00.000Z', GENESIS_CHECKPOINT);
    const bad = await verifyAgainstChain({
      records: fake.kept, checkpoint: fake.checkpoint, anchors: shredPrunedAnchors(state.anchors, fake.checkpoint), registry, now, retentionDays: 365,
    });
    assert.ok(bad.problems.some((p) => /ancorata da meno di 365 giorni/.test(p)));
  });
});
