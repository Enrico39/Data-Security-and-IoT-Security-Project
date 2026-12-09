/**
 * @file Test dell'API HTTP Express per la dashboard dell'auditor.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { PinFailureDetector } from '../src/alerts.js';
import { BatchAnchorer } from '../src/anchor/anchorer.js';
import { createApiApp } from '../src/api.js';
import { loadConfig } from '../src/config.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { FakeRegistry, T0, WINDOW_MS } from './fake-registry.js';

const TOKEN = 'test-auditor-token-0123456789abcdef';
const SUBJECT = 'a'.repeat(64);

function makeEnvelope(gatewayId, seq, type, ts, reason) {
  const event = {
    v: 1,
    gateway_id: gatewayId,
    seq,
    ts,
    type,
    online: true,
    subject: SUBJECT,
    role: 'technician',
    factors: [
      { type: 'badge', ok: true },
      { type: 'pin', ok: type === 'ACCESS_GRANTED' },
    ],
  };
  if (reason) event.reason = reason;
  return {
    event,
    sig: { alg: 'ES256', kid: `${gatewayId}-k1`, value: 'AAAA' },
  };
}

describe('API HTTP Express auditor', () => {
  let server;
  let baseUrl;
  let store;
  let registry;
  let alertId;

  before(async () => {
    store = new MemoryEventStore();
    const clock = { now: T0 + WINDOW_MS + 30_000 };
    registry = new FakeRegistry(clock);

    const t0 = new Date(T0 + 10_000);
    const t1 = new Date(T0 + 20_000);
    const t2 = new Date(T0 + 30_000);
    const detector = new PinFailureDetector({ store, threshold: 3, windowMs: 600_000 });

    const rows = [
      { seq: 1, type: 'ACCESS_DENIED', ts: t0.toISOString(), reason: 'PIN_WRONG', receivedAt: t0 },
      { seq: 2, type: 'ACCESS_DENIED', ts: t1.toISOString(), reason: 'PIN_WRONG', receivedAt: t1 },
      { seq: 3, type: 'ACCESS_DENIED', ts: t2.toISOString(), reason: 'PIN_WRONG', receivedAt: t2 },
    ];
    for (const r of rows) {
      const envelope = makeEnvelope('gw-02', r.seq, r.type, r.ts, r.reason);
      await store.insertEvent({
        gatewayId: 'gw-02',
        seq: r.seq,
        envelope,
        eventSha256: `sha-${r.seq}`,
        receivedAt: r.receivedAt,
      });
      await store.advanceContiguous('gw-02');
      const alarm = await detector.onAcceptedEvent(envelope.event, r.receivedAt);
      if (alarm) alertId = alarm.alert.alertId;
    }

    const anchorer = new BatchAnchorer({
      store,
      registry,
      now: () => new Date(clock.now),
    });
    await anchorer.init();
    await anchorer.runOnce();

    const app = createApiApp({
      store,
      auditorToken: TOKEN,
      registry,
      windowMs: WINDOW_MS,
      contractAddress: '0x0000000000000000000000000000000000001234',
    });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('espone /api/health senza autenticazione e con header di sicurezza', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const body = await res.json();
    assert.deepEqual(body, { ok: true, anchor_enabled: true });
  });

  it('rifiuta richieste senza token o con token errato (401)', async () => {
    const r1 = await fetch(`${baseUrl}/api/overview`);
    assert.equal(r1.status, 401);
    const r2 = await fetch(`${baseUrl}/api/overview`, {
      headers: { Authorization: 'Bearer token-sbagliato' },
    });
    assert.equal(r2.status, 401);
  });

  it('restituisce overview, eventi e lotti senza mai esporre il nonce', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const overview = await (await fetch(`${baseUrl}/api/overview`, { headers: auth })).json();
    assert.equal(overview.stats.events, 3);
    assert.equal(overview.stats.alerts.open, 1);
    assert.equal(overview.gateways[0].gatewayId, 'gw-02');
    assert.equal(overview.gateways[0].ackedUpTo, 3);

    const events = await (await fetch(`${baseUrl}/api/events?gateway_id=gw-02`, { headers: auth })).json();
    assert.equal(events.items.length, 3);

    const batches = await (await fetch(`${baseUrl}/api/batches?only_with_events=true`, { headers: auth })).json();
    assert.equal(batches.items.length, 1);
    assert.equal(batches.items[0].status, 'anchored');
    assert.equal('nonce' in batches.items[0], false);
  });

  it('verifica la prova di inclusione contro il registro senza restituire il nonce', async () => {
    const res = await fetch(`${baseUrl}/api/events/gw-02/2/prove`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ tamper: true }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.checks.length, 5);
    assert.equal(body.checks.every((c) => c.ok), true);
    assert.equal('nonce' in body, false);
    assert.equal(registry.accesses.length, 1);
    assert.equal(registry.accesses[0].purpose, 'AUDIT_SICUREZZA');
  });

  it('elenca e chiude un allarme aperto', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const list1 = await (await fetch(`${baseUrl}/api/alerts?status=open`, { headers: auth })).json();
    assert.equal(list1.items.length, 1);
    assert.equal(list1.items[0].alert_id, alertId);

    const closeRes = await fetch(`${baseUrl}/api/alerts/${alertId}/close`, {
      method: 'POST',
      headers: auth,
    });
    assert.equal(closeRes.status, 200);
    const closed = await closeRes.json();
    assert.equal(closed.status, 'closed');

    const list2 = await (await fetch(`${baseUrl}/api/alerts?status=open`, { headers: auth })).json();
    assert.equal(list2.items.length, 0);
  });
});

describe('configurazione API HTTP', () => {
  const baseEnv = {
    MONGO_APP_DB: 'access_audit',
    MONGO_APP_USER: 'u',
    MONGO_APP_PASSWORD: 'p',
    MQTT_URL: 'mqtt://127.0.0.1:1884',
    MQTT_BACKEND_USER: 'b',
    MQTT_BACKEND_PASSWORD: 'p',
  };

  it('è disattivata se API_AUDITOR_TOKEN manca', () => {
    assert.equal(loadConfig(baseEnv).api, null);
  });

  it('rifiuta un token più corto di 16 caratteri', () => {
    assert.throws(() => loadConfig({ ...baseEnv, API_AUDITOR_TOKEN: 'troppo-corto' }), /16 caratteri/);
  });

  it('accetta token valido e porta personalizzata', () => {
    const cfg = loadConfig({ ...baseEnv, API_AUDITOR_TOKEN: TOKEN, API_PORT: '4001' });
    assert.deepEqual(cfg.api, { host: '127.0.0.1', port: 4001, auditorToken: TOKEN });
  });
});
