/**
 * @file Test dell'allarme per PIN errati ripetuti (src/alerts.js).
 *
 * Gli eventi passano dalla stessa elaborazione usata in esecuzione
 * (ingestMessage) e poi dal rilevatore, come in src/index.js. Due gateway di
 * prova rappresentano due porte; soglia e intervallo sono quelli predefiniti:
 * 3 tentativi in 10 minuti.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';

import { PinFailureDetector, PIN_FAILURE_BURST, densestWindowAround } from '../src/alerts.js';
import { RetentionManager } from '../src/anchor/retention.js';
import { loadConfig } from '../src/config.js';
import { ingestMessage } from '../src/ingest.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { DEMO_SUBJECT, generateGatewayKeys, makeEvent, signEvent, toMessage } from './helpers.js';

/** Orologio del backend nei test: tutti gli eventi sono nel passato. */
const NOW = new Date('2026-12-09T12:00:00.000Z');
/** Istante di riferimento dei tentativi. */
const T = Date.parse('2026-12-09T10:00:00.000Z');
const MIN = 60_000;

/** Secondo pseudonimo fittizio, per verificare che i badge non si mescolino. */
const OTHER_SUBJECT = createHash('sha256').update('altro-operatore-fittizio-test').digest('hex');

describe('allarme PIN errati ripetuti', () => {
  let store;
  let keys;
  let detector;
  let seq;

  beforeEach(() => {
    const a = generateGatewayKeys();
    const b = generateGatewayKeys();
    keys = {
      map: new Map([
        ['gw-a-k1', { gatewayId: 'gw-a', publicKey: a.publicKey }],
        ['gw-b-k1', { gatewayId: 'gw-b', publicKey: b.publicKey }],
      ]),
      private: { 'gw-a': a.privateKey, 'gw-b': b.privateKey },
    };
    store = new MemoryEventStore();
    detector = new PinFailureDetector({ store, now: () => NOW });
    seq = { 'gw-a': 0, 'gw-b': 0 };
  });

  /**
   * Firma un evento, lo elabora come il backend e lo passa al rilevatore.
   * @param {object} options
   * @param {number} options.atMs - Istante dell'evento.
   * @param {string} [options.reason] - Motivo del diniego; assente = accesso consentito.
   * @param {string} [options.gateway] - gw-a o gw-b.
   * @param {string} [options.subject]
   * @returns {Promise<{ ingest: object, alarm: object|null, envelope: object }>}
   */
  async function attempt({ atMs, reason, gateway = 'gw-a', subject = DEMO_SUBJECT }) {
    seq[gateway] += 1;
    const fields = reason
      ? {
        type: 'ACCESS_DENIED',
        reason,
        factors: { badge: 'ok', pin: reason === 'PIN_LOCKED' ? 'skipped' : 'fail' },
      }
      : {};
    const event = makeEvent({ gateway_id: gateway, seq: seq[gateway], ts: new Date(atMs).toISOString(), subject, ...fields });
    const envelope = signEvent(event, keys.private[gateway], `${gateway}-k1`);
    const ingest = await ingestMessage(toMessage(envelope), { keys: keys.map, store, now: () => NOW });
    const alarm = ingest.status === 'accepted' ? await detector.onAcceptedEvent(ingest.event, ingest.receivedAt) : null;
    return { ingest, alarm, envelope };
  }

  it('non segnala due PIN errati, segnala il terzo entro 10 minuti', async () => {
    assert.equal((await attempt({ atMs: T, reason: 'PIN_WRONG' })).alarm, null);
    assert.equal((await attempt({ atMs: T + 2 * MIN, reason: 'PIN_WRONG' })).alarm, null);
    const { alarm } = await attempt({ atMs: T + 4 * MIN, reason: 'PIN_WRONG' });
    assert.equal(alarm.created, true);
    assert.equal(alarm.alert.type, PIN_FAILURE_BURST);
    assert.equal(alarm.alert.subject, DEMO_SUBJECT);
    assert.equal(alarm.alert.count, 3);
    assert.equal(alarm.alert.firstTs, new Date(T).toISOString());
    assert.equal(alarm.alert.lastTs, new Date(T + 4 * MIN).toISOString());
    assert.equal(store.alerts.size, 1);
  });

  it('non segnala tre PIN errati distribuiti su più di 10 minuti', async () => {
    await attempt({ atMs: T, reason: 'PIN_WRONG' });
    await attempt({ atMs: T + 6 * MIN, reason: 'PIN_WRONG' });
    const { alarm } = await attempt({ atMs: T + 12 * MIN, reason: 'PIN_WRONG' });
    assert.equal(alarm, null);
    assert.equal(store.alerts.size, 0);
  });

  it('somma i tentativi su porte diverse e non si azzera con un PIN corretto', async () => {
    await attempt({ atMs: T, reason: 'PIN_WRONG', gateway: 'gw-a' });
    await attempt({ atMs: T + 1 * MIN, reason: 'PIN_WRONG', gateway: 'gw-a' });
    await attempt({ atMs: T + 2 * MIN }); // accesso consentito in mezzo
    const { alarm } = await attempt({ atMs: T + 3 * MIN, reason: 'PIN_WRONG', gateway: 'gw-b' });
    assert.equal(alarm.created, true);
    assert.deepEqual([...new Set(alarm.alert.events.map((e) => e.gatewayId))].sort(), ['gw-a', 'gw-b']);
  });

  it('conta anche i tentativi durante il blocco (PIN_LOCKED)', async () => {
    await attempt({ atMs: T, reason: 'PIN_WRONG' });
    await attempt({ atMs: T + 1 * MIN, reason: 'PIN_WRONG' });
    const { alarm } = await attempt({ atMs: T + 2 * MIN, reason: 'PIN_LOCKED' });
    assert.equal(alarm.created, true);
  });

  it('estende lo stesso allarme invece di crearne uno per ogni tentativo', async () => {
    for (let i = 0; i < 3; i += 1) await attempt({ atMs: T + i * MIN, reason: 'PIN_WRONG' });
    const { alarm } = await attempt({ atMs: T + 3 * MIN, reason: 'PIN_LOCKED' });
    assert.equal(alarm.created, false);
    assert.equal(alarm.alert.count, 4);
    assert.equal(store.alerts.size, 1);
  });

  it('non conta due volte una ritrasmissione dello stesso evento', async () => {
    await attempt({ atMs: T, reason: 'PIN_WRONG' });
    const { envelope } = await attempt({ atMs: T + 1 * MIN, reason: 'PIN_WRONG' });
    const again = await ingestMessage(toMessage(envelope), { keys: keys.map, store, now: () => NOW });
    assert.equal(again.status, 'duplicate');
    assert.equal(again.event, undefined); // i duplicati non arrivano al rilevatore
    assert.equal(store.alerts.size, 0);
  });

  it('segnala anche quando un tentativo arriva in ritardo dalla coda offline', async () => {
    await attempt({ atMs: T, reason: 'PIN_WRONG', gateway: 'gw-a' });
    await attempt({ atMs: T + 8 * MIN, reason: 'PIN_WRONG', gateway: 'gw-a' });
    // Il tentativo intermedio, fatto su gw-b mentre era offline, arriva per ultimo.
    const { alarm } = await attempt({ atMs: T + 4 * MIN, reason: 'PIN_WRONG', gateway: 'gw-b' });
    assert.equal(alarm.created, true);
    assert.equal(alarm.alert.count, 3);
    assert.equal(alarm.alert.firstTs, new Date(T).toISOString());
  });

  it('non mescola badge diversi né altri motivi di diniego', async () => {
    await attempt({ atMs: T, reason: 'PIN_WRONG' });
    await attempt({ atMs: T + 1 * MIN, reason: 'PIN_WRONG', subject: OTHER_SUBJECT });
    await attempt({ atMs: T + 2 * MIN, reason: 'OUT_OF_SHIFT' });
    const { alarm } = await attempt({ atMs: T + 3 * MIN, reason: 'BADGE_REVOKED' });
    assert.equal(alarm, null);
    assert.equal(store.alerts.size, 0);
  });

  it('cancella l\'allarme alla scadenza della conservazione dei suoi eventi', async () => {
    for (let i = 0; i < 3; i += 1) await attempt({ atMs: T + i * MIN, reason: 'PIN_WRONG' });
    assert.equal(store.alerts.size, 1);
    const windowMs = 60_000;
    const retentionMs = 5 * MIN;
    const at = (ms) => new RetentionManager({
      store, registry: null, windowMs, retentionMs, now: () => new Date(ms),
    });
    // Gli eventi sono stati ricevuti all'istante NOW: prima della scadenza l'allarme resta.
    await at(NOW.getTime() + retentionMs).runOnce();
    assert.equal(store.alerts.size, 1);
    await at(NOW.getTime() + retentionMs + 2 * windowMs).runOnce();
    assert.equal(store.alerts.size, 0);
  });

  it('conserva gli allarmi coperti da un blocco attivo', async () => {
    for (let i = 0; i < 3; i += 1) await attempt({ atMs: T + i * MIN, reason: 'PIN_WRONG' });
    const windowMs = 60_000;
    const w = Math.floor(NOW.getTime() / windowMs); // finestra di ricezione degli eventi
    await store.insertHold({
      holdId: 'h-a', status: 'active', note: 'Badge forse clonato', alertId: null,
      fromWindow: w, toWindow: w, createdAt: NOW, releasedAt: null, releaseNote: null,
    });
    const retentionMs = 5 * MIN;
    await new RetentionManager({
      store, registry: null, windowMs, retentionMs, now: () => new Date(NOW.getTime() + retentionMs + 2 * windowMs),
    }).runOnce();
    assert.equal(store.alerts.size, 1);
  });

  it('cancella le consultazioni scadute insieme agli allarmi', async () => {
    const windowMs = 60_000;
    const retentionMs = 5 * MIN;
    const entry = { action: 'investigate_alert', purpose: 'AUDIT_SICUREZZA', role: 'AUDITOR', batches: [], accessBlocks: [] };
    await store.logConsultation({ ...entry, at: NOW });
    await store.logConsultation({ ...entry, at: new Date(NOW.getTime() + 10 * MIN) });
    await new RetentionManager({
      store, registry: null, windowMs, retentionMs, now: () => new Date(NOW.getTime() + retentionMs + 2 * windowMs),
    }).runOnce();
    assert.equal(store.consultations.length, 1);
  });
});

describe('densestWindowAround', () => {
  const f = (min) => ({ gatewayId: 'gw-a', seq: min, ts: new Date(T + min * MIN).toISOString(), receivedAt: NOW });

  it('sceglie l\'intervallo con più tentativi che contiene quello nuovo', () => {
    const failures = [f(0), f(9), f(10), f(19)];
    const best = densestWindowAround(failures, f(10), 10 * MIN);
    assert.deepEqual(best.map((x) => x.seq), [0, 9, 10]);
  });
});

describe('configurazione dell\'allarme', () => {
  const base = {
    MONGO_APP_DB: 'db', MONGO_APP_USER: 'u', MONGO_APP_PASSWORD: 'p',
    MQTT_URL: 'mqtt://127.0.0.1:1884', MQTT_BACKEND_USER: 'b', MQTT_BACKEND_PASSWORD: 'p',
  };

  it('usa 3 tentativi in 10 minuti se non indicato', () => {
    assert.deepEqual(loadConfig(base).pinAlert, { threshold: 3, windowMs: 600_000 });
  });

  it('legge i valori dal .env', () => {
    const cfg = loadConfig({ ...base, ALERT_PIN_FAILURES: '5', ALERT_PIN_WINDOW_SECONDS: '120' });
    assert.deepEqual(cfg.pinAlert, { threshold: 5, windowMs: 120_000 });
  });

  it('rifiuta valori non validi', () => {
    assert.throws(() => loadConfig({ ...base, ALERT_PIN_FAILURES: '1' }), /almeno 2/);
    assert.throws(() => loadConfig({ ...base, ALERT_PIN_WINDOW_SECONDS: 'dieci' }), /intero/);
  });
});
