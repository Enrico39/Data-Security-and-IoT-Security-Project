/**
 * @file Test dell'API HTTP Express per la dashboard dell'auditor.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { PinFailureDetector } from '../src/alerts.js';
import { BatchAnchorer } from '../src/anchor/anchorer.js';
import { PERMISSIONS, createApiApp, permissionsOf } from '../src/api.js';
import { createAuthenticator, newToken } from '../src/api-users.js';
import { loadConfig } from '../src/config.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { FakeRegistry, T0, WINDOW_MS, receive } from './fake-registry.js';
import { DEMO_SUBJECT } from './helpers.js';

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

  /** POST autenticato con corpo JSON. */
  function post(path, body) {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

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
    // Negli elenchi solo lo pseudonimo abbreviato, mai quello completo.
    assert.equal(events.items[0].subject_hint, `${'a'.repeat(8)}…${'a'.repeat(4)}`);
    assert.equal('subject' in events.items[0], false);
    assert.equal(JSON.stringify(events).includes(SUBJECT), false);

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

  it('negli elenchi degli allarmi non espone lo pseudonimo completo', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const list = await (await fetch(`${baseUrl}/api/alerts?status=open`, { headers: auth })).json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].alert_id, alertId);
    assert.equal(JSON.stringify(list).includes(SUBJECT), false);
  });

  it('rifiuta un\'indagine senza motivazione', async () => {
    const before = registry.accesses.length;
    const res = await post(`/api/alerts/${alertId}/investigate`, {});
    assert.equal(res.status, 400);
    const short = await post(`/api/alerts/${alertId}/investigate`, { motivazione: 'troppo' });
    assert.equal(short.status, 400);
    assert.equal(registry.accesses.length, before);
  });

  it('non restituisce i dati se la notifica on-chain fallisce', async () => {
    const original = registry.notifyAccess;
    registry.notifyAccess = async () => { throw new Error('Besu non raggiungibile'); };
    try {
      const res = await post(`/api/alerts/${alertId}/investigate`, { motivazione: 'Verifica badge sospetto' });
      assert.equal(res.status, 500);
      assert.equal((await res.text()).includes(SUBJECT), false);
    } finally {
      registry.notifyAccess = original;
    }
  });

  it('con un\'indagine motivata restituisce lo pseudonimo completo e la notifica sulla catena', async () => {
    const before = registry.accesses.length;
    const res = await post(`/api/alerts/${alertId}/investigate`, {
      motivazione: 'Tre PIN errati di fila: verifica di un possibile badge clonato',
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.subject, SUBJECT);
    assert.equal(body.events.length, 3);
    assert.deepEqual(body.events.map((e) => e.reason), ['PIN_WRONG', 'PIN_WRONG', 'PIN_WRONG']);
    // I tre eventi stanno in un solo lotto: una sola notifica.
    assert.equal(body.batches.length, 1);
    assert.equal(registry.accesses.length, before + 1);
    assert.equal(registry.accesses.at(-1).purpose, 'AUDIT_SICUREZZA');
    assert.equal(registry.accesses.at(-1).actorRole, 'AUDITOR');
    assert.deepEqual(body.access_blocks, [99]);
  });

  it('chiude un allarme solo con motivazione, e una volta sola', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    assert.equal((await post(`/api/alerts/${alertId}/close`, {})).status, 400);

    const closeRes = await post(`/api/alerts/${alertId}/close`, { motivazione: 'Errore di digitazione confermato' });
    assert.equal(closeRes.status, 200);
    const closed = await closeRes.json();
    assert.equal(closed.status, 'closed');
    assert.equal(closed.close_note, 'Errore di digitazione confermato');

    const again = await post(`/api/alerts/${alertId}/close`, { motivazione: 'Seconda chiusura dello stesso allarme' });
    assert.equal(again.status, 409);
    assert.equal((await post('/api/alerts/inesistente/close', { motivazione: 'Allarme che non esiste' })).status, 404);

    const list = await (await fetch(`${baseUrl}/api/alerts?status=open`, { headers: auth })).json();
    assert.equal(list.items.length, 0);
  });

  it('annota indagini, verifiche e chiusure nel registro delle consultazioni', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const body = await (await fetch(`${baseUrl}/api/consultations`, { headers: auth })).json();
    const actions = body.items.map((c) => c.action).sort();
    // Verifica della prova, indagine riuscita, chiusura. L'indagine fallita non c'è.
    assert.deepEqual(actions, ['close_alert', 'investigate_alert', 'prove_event']);
    const investigation = body.items.find((c) => c.action === 'investigate_alert');
    assert.equal(investigation.alert_id, alertId);
    assert.match(investigation.note, /badge clonato/);
    assert.deepEqual(investigation.access_blocks, [99]);
    assert.equal(JSON.stringify(body).includes(SUBJECT), false);
  });
  it('sospende la cancellazione per un allarme e la revoca con motivazione', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    assert.equal((await post('/api/holds', { alert_id: alertId })).status, 400);
    assert.equal((await post('/api/holds', { alert_id: 'inesistente', motivazione: 'Allarme che non esiste' })).status, 404);

    const created = await post('/api/holds', { alert_id: alertId, motivazione: 'Indagine su possibile badge clonato' });
    assert.equal(created.status, 201);
    const hold = await created.json();
    assert.equal(hold.status, 'active');
    assert.equal(hold.alert_id, alertId);
    assert.ok(Date.parse(hold.from) < Date.parse(hold.to));
    assert.equal((await store.activeHolds()).length, 1);

    const list = await (await fetch(`${baseUrl}/api/holds?status=active`, { headers: auth })).json();
    assert.equal(list.items.length, 1);

    assert.equal((await post(`/api/holds/${hold.hold_id}/release`, {})).status, 400);
    const released = await post(`/api/holds/${hold.hold_id}/release`, { motivazione: 'Indagine conclusa senza anomalie' });
    assert.equal(released.status, 200);
    assert.equal((await released.json()).status, 'released');
    assert.equal((await post(`/api/holds/${hold.hold_id}/release`, { motivazione: 'Seconda revoca dello stesso' })).status, 409);
    assert.equal((await store.activeHolds()).length, 0);
  });

  it('sospende la cancellazione per un periodo e rifiuta periodi non validi', async () => {
    const note = { motivazione: 'Ammanco rilevato all\'inventario semestrale' };
    assert.equal((await post('/api/holds', { ...note, from: 'ieri', to: 'oggi' })).status, 400);
    assert.equal((await post('/api/holds', { ...note, from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' })).status, 400);
    assert.equal((await post('/api/holds', { ...note, from: '2025-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' })).status, 400);

    const res = await post('/api/holds', { ...note, from: '2026-06-01T00:00:00Z', to: '2026-12-01T00:00:00Z' });
    assert.equal(res.status, 201);
    const hold = await res.json();
    assert.equal(hold.alert_id, null);
    assert.equal(hold.from, '2026-06-01T00:00:00.000Z');
    assert.equal(hold.to, '2026-12-01T00:00:00.000Z');
    await post(`/api/holds/${hold.hold_id}/release`, { motivazione: 'Ammanco chiarito, errore di registro' });
  });

  it('annota creazione e revoca dei blocchi nel registro delle consultazioni', async () => {
    const auth = { Authorization: `Bearer ${TOKEN}` };
    const body = await (await fetch(`${baseUrl}/api/consultations`, { headers: auth })).json();
    const holds = body.items.filter((c) => c.action === 'create_hold' || c.action === 'release_hold');
    assert.equal(holds.length, 4);
    assert.ok(holds.every((c) => c.hold_id));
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
    // File degli utenti inesistente, per non dipendere da quello locale.
    API_USERS_FILE: join(tmpdir(), 'utenti-inesistenti-per-test.json'),
  };

  it('è disattivata se API_AUDITOR_TOKEN manca', () => {
    assert.equal(loadConfig(baseEnv).api, null);
  });

  it('rifiuta un token più corto di 32 caratteri', () => {
    assert.throws(() => loadConfig({ ...baseEnv, API_AUDITOR_TOKEN: 'a'.repeat(31) }), /32 caratteri/);
  });

  it('accetta token valido e porta personalizzata', () => {
    const cfg = loadConfig({ ...baseEnv, API_AUDITOR_TOKEN: TOKEN, API_PORT: '4001' });
    assert.deepEqual(cfg.api, {
      host: '127.0.0.1', port: 4001, auditorToken: TOKEN, usersFile: baseEnv.API_USERS_FILE,
    });
  });

  it('si attiva con il solo file degli utenti, senza token unico', () => {
    const dir = mkdtempSync(join(tmpdir(), 'api-users-'));
    const file = join(dir, 'api-users.json');
    writeFileSync(file, JSON.stringify({ users: [] }));
    try {
      const cfg = loadConfig({ ...baseEnv, API_USERS_FILE: file });
      assert.equal(cfg.api.auditorToken, null);
      assert.equal(cfg.api.usersFile, file);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe('utenti nominativi della dashboard', () => {
  let server;
  let baseUrl;
  let dir;
  let file;
  let registry;
  const dpo = newToken();
  const audit = newToken();
  const revoked = newToken();

  /** Scrive il file degli utenti. */
  function writeUsers(extra = []) {
    writeFileSync(file, JSON.stringify({
      users: [
        { id: 'l.bianchi', name: 'Laura Bianchi', role: 'DPO', token_sha256: dpo.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null },
        { id: 'm.rossi', name: 'Mario Rossi', role: 'AUDITOR', token_sha256: audit.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null },
        { id: 'g.verdi', name: 'Giulia Verdi', role: 'BIOSICUREZZA', token_sha256: revoked.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: '2026-12-15T11:00:00Z' },
        ...extra,
      ],
    }));
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'api-users-'));
    file = join(dir, 'api-users.json');
    writeUsers();
    const store = new MemoryEventStore();
    const clock = { now: T0 + WINDOW_MS + 30_000 };
    registry = new FakeRegistry(clock);
    const app = createApiApp({
      store,
      // Il token unico c'è, ma con il file degli utenti non deve valere.
      authenticator: createAuthenticator({ usersFile: file, legacyToken: TOKEN }),
      registry,
      windowMs: WINDOW_MS,
    });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true });
  });

  const get = (path, token) => fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });

  it('riconosce ogni persona dal proprio token', async () => {
    assert.deepEqual(await (await get('/api/me', dpo.token)).json(), { id: 'l.bianchi', name: 'Laura Bianchi', role: 'DPO', permissions: [...PERMISSIONS.DPO] });
    assert.deepEqual(await (await get('/api/me', audit.token)).json(), { id: 'm.rossi', name: 'Mario Rossi', role: 'AUDITOR', permissions: [...PERMISSIONS.AUDITOR] });
  });

  it('rifiuta il token unico, i token revocati e quelli sconosciuti', async () => {
    assert.equal((await get('/api/me', TOKEN)).status, 401);
    assert.equal((await get('/api/me', revoked.token)).status, 401);
    assert.equal((await get('/api/me', newToken().token)).status, 401);
  });

  it('registra chi agisce e notifica on-chain il suo ruolo', async () => {
    const res = await fetch(`${baseUrl}/api/holds`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${audit.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ motivazione: 'Verifica richiesta dall\'auditor', from: new Date(T0).toISOString(), to: new Date(T0 + WINDOW_MS).toISOString() }),
    });
    assert.equal(res.status, 201);
    const body = await (await get('/api/consultations', dpo.token)).json();
    const entry = body.items.find((c) => c.action === 'create_hold');
    assert.equal(entry.actor_id, 'm.rossi');
    assert.equal(entry.role, 'AUDITOR');
  });

  it('applica subito una revoca, senza riavvio', async () => {
    assert.equal((await get('/api/me', audit.token)).status, 200);
    writeUsers();
    const data = JSON.parse((await import('node:fs')).readFileSync(file, 'utf8'));
    data.users[1].revoked_at = '2026-12-15T12:00:00Z';
    // Tempo di modifica diverso, come avviene con una vera modifica del file.
    await new Promise((r) => { setTimeout(r, 20); });
    writeFileSync(file, JSON.stringify(data));
    assert.equal((await get('/api/me', audit.token)).status, 401);
    writeUsers();
  });

  it('rifiuta tutti se il file degli utenti non è valido', async () => {
    await new Promise((r) => { setTimeout(r, 20); });
    writeFileSync(file, JSON.stringify({ users: [{ id: 'x', name: '', role: 'ROOT', token_sha256: 'zz' }] }));
    assert.equal((await get('/api/me', dpo.token)).status, 503);
    await new Promise((r) => { setTimeout(r, 20); });
    writeUsers();
    assert.equal((await get('/api/me', dpo.token)).status, 200);
  });
});

describe('diritto di accesso dell\'interessato', () => {
  const OTHER = 'ab'.repeat(32);
  let server;
  let baseUrl;
  let dir;
  let store;
  let registry;
  const dpo = newToken();
  const audit = newToken();

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'api-users-'));
    const file = join(dir, 'api-users.json');
    writeFileSync(file, JSON.stringify({
      users: [
        { id: 'l.bianchi', name: 'Laura Bianchi', role: 'DPO', token_sha256: dpo.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null },
        { id: 'm.rossi', name: 'Mario Rossi', role: 'AUDITOR', token_sha256: audit.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null },
      ],
    }));
    store = new MemoryEventStore();
    const clock = { now: T0 };
    registry = new FakeRegistry(clock);
    // Due eventi dell'interessato in due finestre diverse e uno di un altro addetto.
    await receive(store, 'gw-a', 1, T0 + 10_000);
    await receive(store, 'gw-a', 2, T0 + 20_000, { subject: OTHER });
    await receive(store, 'gw-b', 1, T0 + WINDOW_MS + 5_000);
    clock.now = T0 + 2 * WINDOW_MS + 30_000;
    const anchorer = new BatchAnchorer({ store, registry, now: () => new Date(clock.now), startedAt: new Date(T0), log: () => {} });
    await anchorer.init();
    await anchorer.runOnce();
    const app = createApiApp({
      store, authenticator: createAuthenticator({ usersFile: file }), registry, windowMs: WINDOW_MS,
    });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true });
  });

  const request = (token, body) => fetch(`${baseUrl}/api/subject-access`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const motivazione = 'Richiesta di accesso dell\'interessato del 15/12';

  it('è riservato al DPO', async () => {
    const res = await request(audit.token, { subject: DEMO_SUBJECT, motivazione });
    assert.equal(res.status, 403);
  });

  it('richiede motivazione e pseudonimo valido', async () => {
    assert.equal((await request(dpo.token, { subject: DEMO_SUBJECT })).status, 400);
    assert.equal((await request(dpo.token, { subject: 'xyz', motivazione })).status, 400);
  });

  it('restituisce solo gli eventi dell\'interessato e lo notifica on-chain con la sua finalità', async () => {
    const before = registry.accesses.length;
    const res = await request(dpo.token, { subject: DEMO_SUBJECT, motivazione });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.subject, DEMO_SUBJECT);
    assert.equal(body.events.length, 2);
    assert.ok(body.events.every((e) => e.gateway_id === 'gw-a' || e.gateway_id === 'gw-b'));
    assert.equal(body.batches.length, 2);
    const notified = registry.accesses.slice(before);
    assert.deepEqual(notified.map((a) => [a.purpose, a.actorRole]), [['DIRITTO_ACCESSO', 'DPO'], ['DIRITTO_ACCESSO', 'DPO']]);
    const log = await (await fetch(`${baseUrl}/api/consultations`, { headers: { Authorization: `Bearer ${audit.token}` } })).json();
    const entry = log.items.find((c) => c.action === 'subject_access');
    assert.equal(entry.actor_id, 'l.bianchi');
    assert.equal(entry.purpose, 'DIRITTO_ACCESSO');
    assert.ok(entry.subject_hint && !entry.subject_hint.includes(DEMO_SUBJECT), 'nel registro solo lo pseudonimo abbreviato');
  });

  it('si ferma, senza restituire dati, se la finalità non è ammessa sul contratto', async () => {
    registry.allowedPurposes.delete('DIRITTO_ACCESSO');
    try {
      const res = await request(dpo.token, { subject: DEMO_SUBJECT, motivazione });
      assert.equal(res.status, 503);
      assert.equal((await res.json()).events, undefined);
    } finally {
      registry.allowedPurposes.add('DIRITTO_ACCESSO');
    }
  });
});

describe('permessi per ruolo (minimo privilegio)', () => {
  let server;
  let baseUrl;
  let dir;
  let registry;
  const tokens = { AUDITOR: newToken(), BIOSICUREZZA: newToken(), DPO: newToken() };

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'api-users-'));
    const file = join(dir, 'api-users.json');
    writeFileSync(file, JSON.stringify({
      users: Object.entries(tokens).map(([role, t], i) => ({
        id: `utente-${i}`, name: `Utente ${role}`, role, token_sha256: t.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null,
      })),
    }));
    const store = new MemoryEventStore();
    const clock = { now: T0 };
    registry = new FakeRegistry(clock);
    await receive(store, 'gw-a', 1, T0 + 10_000);
    clock.now = T0 + WINDOW_MS + 30_000;
    const anchorer = new BatchAnchorer({ store, registry, now: () => new Date(clock.now), startedAt: new Date(T0), log: () => {} });
    await anchorer.init();
    await anchorer.runOnce();
    const app = createApiApp({ store, authenticator: createAuthenticator({ usersFile: file }), registry, windowMs: WINDOW_MS });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true });
  });

  const motivazione = 'Prova dei permessi per ruolo';
  const window = { from: new Date(T0).toISOString(), to: new Date(T0 + WINDOW_MS).toISOString() };
  /** Ogni rotta protetta con il permesso che richiede. */
  const ROUTES = [
    ['GET', '/api/overview', null, 'read'],
    ['GET', '/api/events', null, 'read'],
    ['GET', '/api/batches', null, 'read'],
    ['GET', '/api/alerts', null, 'read'],
    ['GET', '/api/holds', null, 'read'],
    ['POST', '/api/alerts/inesistente/investigate', { motivazione }, 'investigate'],
    ['POST', '/api/alerts/inesistente/close', { motivazione }, 'investigate'],
    ['POST', '/api/events/gw-a/1/prove', {}, 'prove'],
    ['POST', '/api/holds', { motivazione, ...window }, 'hold_create'],
    ['POST', '/api/holds/inesistente/release', { motivazione }, 'hold_release'],
    ['GET', '/api/consultations', null, 'consultations'],
    ['POST', '/api/subject-access', { subject: DEMO_SUBJECT, motivazione }, 'subject_access'],
  ];

  const call = (method, path, body, token) => fetch(`${baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

  it('assegna a ogni ruolo solo i permessi previsti', () => {
    assert.deepEqual(permissionsOf('AUDITOR'), ['read', 'investigate', 'prove', 'hold_create', 'hold_release', 'consultations']);
    assert.deepEqual(permissionsOf('BIOSICUREZZA'), ['read', 'prove', 'hold_create', 'hold_release']);
    assert.deepEqual(permissionsOf('DPO'), ['read', 'hold_release', 'consultations', 'subject_access']);
    assert.deepEqual(permissionsOf('ROOT'), []);
    assert.deepEqual(permissionsOf('constructor'), []);
  });

  for (const role of Object.keys(tokens)) {
    it(`${role}: 403 sulle rotte non ammesse, prima di leggere dati e senza notifiche on-chain`, async () => {
      for (const [method, path, body, permission] of ROUTES) {
        const accessesBefore = registry.accesses.length;
        const res = await call(method, path, body, tokens[role].token);
        if (permissionsOf(role).includes(permission)) {
          assert.notEqual(res.status, 403, `${role} ${method} ${path}`);
          assert.ok(res.status < 500, `${role} ${method} ${path}: ${res.status}`);
        } else {
          assert.equal(res.status, 403, `${role} ${method} ${path}`);
          assert.match((await res.json()).error, new RegExp(role));
          assert.equal(registry.accesses.length, accessesBefore, `${role} ${method} ${path}: notifica inattesa`);
        }
      }
    });
  }
});
