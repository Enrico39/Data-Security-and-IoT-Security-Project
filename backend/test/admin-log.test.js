/**
 * @file Test del registro degli accessi degli amministratori (src/admin-log.js).
 *
 * Le righe di prova riproducono il formato reale del log di MongoDB 8 e degli
 * eventi Docker; nomi utente e indirizzi sono fittizi.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  GENESIS, GENESIS_CHECKPOINT, chainEntries, healthcheckCommand, parseDockerEvent, parseMongoLine, parsePendingLine,
  policyChangeEntry, pruneBefore, userChangeEntry, verifyChain,
} from '../src/admin-log.js';

const hashRaw = (s) => createHash('sha256').update(s).digest('hex');

/** Riga del log di MongoDB per un'autenticazione. */
function mongoAuth(id, user, date = '2026-12-10T13:14:58.803+00:00') {
  const msg = id === 5286306 ? 'Successfully authenticated' : 'Failed to authenticate';
  return JSON.stringify({
    t: { $date: date }, s: 'I', c: 'ACCESS', id, ctx: 'conn2', msg,
    attr: { client: '172.19.0.1:39922', mechanism: 'SCRAM-SHA-256', user, db: 'admin', result: 0 },
  });
}

/** Evento Docker per un docker exec. */
function dockerExec(name, action, timeNano = 1796907989123456789) {
  return JSON.stringify({ Type: 'container', Action: action, Actor: { ID: 'abc', Attributes: { name } }, timeNano });
}

describe('registro degli accessi degli amministratori', () => {
  it('registra gli accessi riusciti degli amministratori e salta quelli del backend', () => {
    const admin = parseMongoLine(mongoAuth(5286306, 'root'), 'app_user', hashRaw);
    assert.equal(admin.action, 'login_ok');
    assert.equal(admin.account, 'root');
    assert.equal(admin.client, '172.19.0.1:39922');
    assert.equal(admin.at, '2026-12-10T13:14:58.803Z');
    assert.equal(parseMongoLine(mongoAuth(5286306, 'app_user'), 'app_user', hashRaw), null);
  });

  it('registra gli accessi falliti di qualunque utente', () => {
    const failed = parseMongoLine(mongoAuth(5286307, 'app_user'), 'app_user', hashRaw);
    assert.equal(failed.action, 'login_failed');
  });

  it('ignora le altre righe del log', () => {
    const other = JSON.stringify({ t: { $date: '2026-12-10T13:14:58.760+00:00' }, c: 'ACCESS', id: 10483900, msg: 'Connection not authenticating' });
    assert.equal(parseMongoLine(other, 'app_user', hashRaw), null);
    assert.equal(parseMongoLine('non è JSON', 'app_user', hashRaw), null);
  });

  it('registra docker exec nei container del progetto senza gli argomenti', () => {
    const e = parseDockerEvent(dockerExec('ac-mongo', 'exec_start: mongosh -u root -p segreto'), hashRaw);
    assert.equal(e.container, 'ac-mongo');
    assert.equal(e.command, 'mongosh');
    assert.equal(JSON.stringify(e).includes('segreto'), false);
    assert.equal(e.at, '2026-12-10T13:06:29.123Z');
    assert.equal(parseDockerEvent(dockerExec('altro', 'exec_start: sh'), hashRaw), null);
    assert.equal(parseDockerEvent(dockerExec('ac-mongo', 'start'), hashRaw), null);
  });

  it('scarta i controlli di salute di Docker ma non gli altri exec nello stesso container', () => {
    // Controllo di salute reale dell'immagine hyperledger/besu.
    const hc = healthcheckCommand({ Test: ['CMD-SHELL', 'bash -c "[ -f /tmp/pid ]"'] });
    assert.equal(hc, '/bin/sh -c bash -c "[ -f /tmp/pid ]"');
    const checks = new Map([['ac-besu', hc]]);
    assert.equal(parseDockerEvent(dockerExec('ac-besu', `exec_start: ${hc}`), hashRaw, checks), null);
    const admin = parseDockerEvent(dockerExec('ac-besu', 'exec_start: sh'), hashRaw, checks);
    assert.equal(admin.command, 'sh');
    assert.equal(healthcheckCommand(null), null);
    assert.equal(healthcheckCommand({ Test: ['CMD', 'curl', '-f', 'http://x'] }), 'curl -f http://x');
  });

  it('collega le voci in una catena verificabile', () => {
    const a = parseMongoLine(mongoAuth(5286306, 'root', '2026-12-10T10:00:00.000+00:00'), 'app_user', hashRaw);
    const b = parseDockerEvent(dockerExec('ac-mongo', 'exec_start: sh -c x', 1796904000000000000), hashRaw);
    const first = chainEntries([a], null);
    assert.equal(first[0].prev, GENESIS);
    const second = chainEntries([b], first[0]);
    assert.equal(second[0].seq, 2);
    assert.equal(second[0].prev, first[0].hash);
    const result = verifyChain([...first, ...second]);
    assert.equal(result.ok, true);
    assert.equal(result.lastHash, second[0].hash);
  });

  it('rileva una voce modificata, tolta o riordinata', () => {
    const lines = [1, 2, 3].map((i) => mongoAuth(5286306, `admin${i}`, `2026-12-10T10:0${i}:00.000+00:00`));
    const chain = chainEntries(lines.map((l) => parseMongoLine(l, 'app_user', hashRaw)), null);

    const changed = chain.map((r) => ({ ...r }));
    changed[1].account = 'qualcun-altro';
    assert.deepEqual(verifyChain(changed), { ok: false, at: 2, reason: 'contenuto modificato' });

    assert.equal(verifyChain([chain[0], chain[2]]).ok, false);
    assert.equal(verifyChain([chain[1], chain[0], chain[2]]).ok, false);
  });

  /** Catena di prova con un accesso al giorno, dal 1° al 5 dicembre. */
  function fiveDays() {
    const lines = [1, 2, 3, 4, 5].map((d) => mongoAuth(5286306, 'root', `2026-12-0${d}T10:00:00.000+00:00`));
    return chainEntries(lines.map((l) => parseMongoLine(l, 'app_user', hashRaw)), null);
  }

  it('rileva la cancellazione delle prime voci', () => {
    const chain = fiveDays();
    const r = verifyChain(chain.slice(2));
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'numerazione non consecutiva');
  });

  it('cancella le voci scadute e verifica dal nuovo punto di partenza', () => {
    const chain = fiveDays();
    const pruned = pruneBefore(chain, '2026-12-03T00:00:00.000Z', GENESIS_CHECKPOINT);
    assert.equal(pruned.removed, 2);
    assert.deepEqual(pruned.checkpoint, { seq: 2, hash: chain[1].hash });
    assert.deepEqual(pruned.kept.map((r) => r.seq), [3, 4, 5]);
    const r = verifyChain(pruned.kept, pruned.checkpoint);
    assert.equal(r.ok, true);
    assert.equal(r.lastSeq, 5);

    // Le voci successive si collegano normalmente alla catena accorciata.
    const next = chainEntries([parseMongoLine(mongoAuth(5286306, 'root', '2026-12-06T10:00:00.000+00:00'), 'app_user', hashRaw)], pruned.kept.at(-1));
    assert.equal(verifyChain([...pruned.kept, ...next], pruned.checkpoint).ok, true);

    // Togliere una voce in più rispetto al punto di partenza viene rilevato.
    assert.equal(verifyChain(pruned.kept.slice(1), pruned.checkpoint).ok, false);
  });

  it('non cancella nulla se nessuna voce è scaduta, e si ferma alla prima voce recente', () => {
    const chain = fiveDays();
    assert.equal(pruneBefore(chain, '2026-11-01T00:00:00.000Z', GENESIS_CHECKPOINT).removed, 0);
    // Una voce vecchia dopo una recente non viene tolta: si toglie solo un prefisso.
    const mixed = [chain[0], { ...chain[1], at: '2027-01-01T00:00:00.000Z' }, chain[2]];
    assert.equal(pruneBefore(mixed, '2026-12-10T00:00:00.000Z', GENESIS_CHECKPOINT).removed, 1);
  });

  it('dopo una cancellazione totale si riparte dal punto di partenza', () => {
    const chain = fiveDays();
    const pruned = pruneBefore(chain, '2027-01-01T00:00:00.000Z', GENESIS_CHECKPOINT);
    assert.equal(pruned.kept.length, 0);
    assert.deepEqual(verifyChain([], pruned.checkpoint), { ok: true, count: 0, lastSeq: 5, lastHash: chain[4].hash });
    const next = chainEntries([parseMongoLine(mongoAuth(5286306, 'root', '2027-01-02T10:00:00.000+00:00'), 'app_user', hashRaw)], pruned.checkpoint);
    assert.equal(next[0].seq, 6);
    assert.equal(verifyChain(next, pruned.checkpoint).ok, true);
  });

  it('registra creazioni e revoche degli utenti della dashboard', () => {
    const at = new Date('2026-12-15T14:00:00.000Z');
    const a = userChangeEntry({ action: 'user_add', userId: 'l.bianchi', role: 'DPO', account: 'raffcrak', at, salt: 's1' });
    const b = userChangeEntry({ action: 'user_add', userId: 'l.bianchi', role: 'DPO', account: 'raffcrak', at, salt: 's2' });
    assert.equal(a.source, 'api-user');
    assert.equal(a.command, 'l.bianchi (DPO)');
    assert.notEqual(a.raw, b.raw, 'due modifiche identiche restano distinte');
    assert.deepEqual(parsePendingLine(JSON.stringify(a)), a);
    const chain = chainEntries([parsePendingLine(JSON.stringify(a))], null);
    assert.equal(verifyChain(chain).ok, true);
  });

  it('registra le modifiche alle policy dei gateway', () => {
    const at = new Date('2026-12-17T16:00:00.000Z');
    const e = policyChangeEntry({ action: 'policy_revoke', description: 'gw-01: 3f2a9c0b1d4e', account: 'raffcrak', at, salt: 's' });
    assert.equal(e.source, 'policy');
    assert.deepEqual(parsePendingLine(JSON.stringify(e)), e);
    assert.equal(verifyChain(chainEntries([e], null)).ok, true);
    assert.throws(() => policyChangeEntry({ action: 'drop_database', description: 'x', account: 'x' }));
    assert.equal(parsePendingLine(JSON.stringify({ ...e, action: 'user_add' })), null, 'azione di un\'altra fonte');
  });

  it('scarta le righe d\'attesa non valide', () => {
    assert.equal(parsePendingLine('non json'), null);
    assert.equal(parsePendingLine(JSON.stringify({ source: 'mongodb', action: 'login_ok' })), null);
    const ok = userChangeEntry({ action: 'user_revoke', userId: 'm.rossi', role: 'AUDITOR', account: 'x', salt: 's' });
    assert.equal(parsePendingLine(JSON.stringify({ ...ok, action: 'drop_database' })), null);
    assert.equal(parsePendingLine(JSON.stringify({ ...ok, raw: 'xyz' })), null);
  });
});
