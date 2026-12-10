/**
 * @file Test d'integrazione degli allarmi su un MongoDB reale.
 *
 * I test in test/ usano l'archivio in memoria; questo verifica le stesse
 * operazioni sull'archivio MongoDB (query, indici, salvataggio, chiusura e
 * cancellazione degli allarmi; registro delle consultazioni; blocchi di
 * conservazione).
 *
 * Non tocca i dati del backend: crea un database temporaneo con nome casuale
 * e lo elimina alla fine. Per farlo usa l'utente amministratore di MongoDB,
 * perché l'utente applicativo può lavorare solo sul proprio database. Le
 * credenziali sono lette da .env e non vengono stampate.
 *
 * Uso, dalla cartella backend/ con MongoDB avviato: `npm run test:mongo`
 */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { MongoClient } from 'mongodb';

import { PinFailureDetector } from '../src/alerts.js';
import { canonicalSha256 } from '../src/signature.js';
import { MongoEventStore } from '../src/store/mongo-store.js';

/** Pseudonimo fittizio, senza legame con persone reali. */
const SUBJECT = createHash('sha256').update('operatore-fittizio-test-mongo').digest('hex');
const T = Date.parse('2026-12-09T10:00:00.000Z');
const MIN = 60_000;
const RECEIVED = new Date('2026-12-09T12:00:00.000Z');

/**
 * Evento di diniego minimo: questo test prova l'archivio, non la firma, che
 * è verificata dai test di test/.
 */
function denied(seq, minutes, reason = 'PIN_WRONG') {
  return {
    ctx: 'unisa-ac/event/v1',
    v: 1,
    gateway_id: 'gw-it',
    terminal_id: 'term-01',
    seq,
    ts: new Date(T + minutes * MIN).toISOString(),
    type: 'ACCESS_DENIED',
    subject: SUBJECT,
    factors: { badge: 'ok', pin: 'fail' },
    reason,
    policy_version: 1,
    policy_hash: '0'.repeat(64),
    online: true,
  };
}

describe('allarmi su MongoDB', () => {
  const dbName = `ac_it_${randomBytes(4).toString('hex')}`;
  let client;
  let store;
  let detector;

  before(async () => {
    for (const name of ['MONGO_ROOT_USER', 'MONGO_ROOT_PASSWORD']) {
      if (!process.env[name]) throw new Error(`manca ${name} nel file .env`);
    }
    const user = encodeURIComponent(process.env.MONGO_ROOT_USER);
    const password = encodeURIComponent(process.env.MONGO_ROOT_PASSWORD);
    const host = process.env.MONGO_HOST ?? '127.0.0.1:27018';
    ({ store, client } = await MongoEventStore.connect(
      `mongodb://${user}:${password}@${host}/${dbName}?authSource=admin`,
      dbName,
    ));
    detector = new PinFailureDetector({ store, now: () => RECEIVED });
  });

  after(async () => {
    if (client) {
      await client.db(dbName).dropDatabase();
      await client.close();
    }
  });

  /** Salva un evento e lo passa al rilevatore, come fa il backend. */
  async function receive(event) {
    const outcome = await store.insertEvent({
      gatewayId: event.gateway_id,
      seq: event.seq,
      envelope: { event, sig: { alg: 'ES256', kid: 'gw-it-k1', value: 'non-verificata' } },
      eventSha256: canonicalSha256(event),
      receivedAt: RECEIVED,
    });
    assert.equal(outcome, 'accepted');
    return detector.onAcceptedEvent(event, RECEIVED);
  }

  it('crea l\'allarme al terzo PIN errato e lo estende al quarto', async () => {
    assert.equal(await receive(denied(1, 0)), null);
    assert.equal(await receive(denied(2, 2)), null);
    const third = await receive(denied(3, 4));
    assert.equal(third.created, true);
    assert.equal(third.alert.count, 3);
    const fourth = await receive(denied(4, 5, 'PIN_LOCKED'));
    assert.equal(fourth.created, false);
    assert.equal(fourth.alert.alertId, third.alert.alertId);
    assert.equal(fourth.alert.count, 4);
    assert.equal(await client.db(dbName).collection('alerts').countDocuments(), 1);
  });

  it('usa l\'indice parziale per cercare i tentativi falliti', async () => {
    const plan = await client.db(dbName).collection('events')
      .find({
        'envelope.event.type': 'ACCESS_DENIED',
        'envelope.event.subject': SUBJECT,
        'envelope.event.reason': { $in: ['PIN_WRONG', 'PIN_LOCKED'] },
        'envelope.event.ts': { $gte: new Date(T).toISOString(), $lte: new Date(T + 10 * MIN).toISOString() },
      })
      .explain('queryPlanner');
    assert.match(JSON.stringify(plan.queryPlanner.winningPlan), /denied_subject_ts/);
  });

  it('chiude l\'allarme una sola volta, con la motivazione', async () => {
    const [alert] = await store.listAlerts({ status: 'open' });
    const closedAt = new Date('2026-12-09T12:30:00.000Z');
    const closed = await store.closeAlert(alert.alertId, closedAt, 'Errore di digitazione confermato');
    assert.equal(closed.status, 'closed');
    assert.equal(closed.closeNote, 'Errore di digitazione confermato');
    assert.equal(await store.closeAlert(alert.alertId, closedAt, 'Seconda chiusura'), null);
    assert.equal((await store.getAlert(alert.alertId)).closeNote, 'Errore di digitazione confermato');
  });

  it('salva, elenca e cancella le voci del registro delle consultazioni', async () => {
    const entry = { action: 'investigate_alert', purpose: 'AUDIT_SICUREZZA', role: 'AUDITOR', note: 'Verifica di prova', alertId: 'a-1', batches: [3], accessBlocks: [42] };
    await store.logConsultation({ ...entry, at: new Date('2026-12-09T12:00:00.000Z') });
    await store.logConsultation({ ...entry, at: new Date('2026-12-09T13:00:00.000Z') });
    const list = await store.listConsultations({ limit: 10 });
    assert.equal(list.length, 2);
    assert.equal(list[0].at.toISOString(), '2026-12-09T13:00:00.000Z');
    assert.deepEqual(list[0].accessBlocks, [42]);
    assert.equal(await store.deleteConsultationsBefore(new Date('2026-12-09T12:30:00.000Z')), 1);
    assert.equal((await store.listConsultations()).length, 1);
  });

  it('esclude dalla cancellazione i lotti coperti da un blocco attivo', async () => {
    await client.db(dbName).collection('batches').insertMany([
      { batch_id: 900, window_id: 10, status: 'anchored' },
      { batch_id: 901, window_id: 11, status: 'anchored' },
      { batch_id: 902, window_id: 12, status: 'anchored' },
    ]);
    await store.insertHold({
      holdId: 'h-it', status: 'active', note: 'Indagine di prova', alertId: null,
      fromWindow: 11, toWindow: 11, createdAt: new Date(), releasedAt: null, releaseNote: null,
    });
    const held = await store.activeHolds();
    assert.deepEqual(held, [{ fromWindow: 11, toWindow: 11 }]);
    const due = await store.batchesDueForErasure(100, 10, held);
    assert.deepEqual(due.map((b) => b.batchId), [900, 902]);
    assert.equal((await store.releaseHold('h-it', new Date(), 'Indagine chiusa')).status, 'released');
    assert.equal(await store.releaseHold('h-it', new Date(), 'Di nuovo'), null);
    assert.deepEqual(await store.activeHolds(), []);
  });

  it('non cancella un allarme coperto da un blocco', async () => {
    const range = [{ from: new Date(RECEIVED.getTime() - 1), to: new Date(RECEIVED.getTime() + 1) }];
    assert.equal(await store.deleteAlertsReceivedBefore(new Date(RECEIVED.getTime() + 1), range), 0);
  });

  it('cancella l\'allarme quando i suoi eventi sono scaduti', async () => {
    assert.equal(await store.deleteAlertsReceivedBefore(RECEIVED), 0);
    assert.equal(await store.deleteAlertsReceivedBefore(new Date(RECEIVED.getTime() + 1)), 1);
    assert.equal(await client.db(dbName).collection('alerts').countDocuments(), 0);
  });
});
