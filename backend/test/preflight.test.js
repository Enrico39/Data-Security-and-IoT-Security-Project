/**
 * Test dei controlli prima della demo (src/preflight.js).
 *
 * I file in test/fixtures/preflight/ sono sintetici e solo pubblici
 * (certificati, CRL e chiavi pubbliche di una CA di prova): nessuna chiave
 * privata è nel repository.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  BACKEND_POLICY_VERSION_MIN, checkExpiry, crlNextUpdate, evaluatePi, samePublicKey,
} from '../src/preflight.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/preflight/${name}`, import.meta.url), 'utf8');
const CA = fixture('ca.crt');
const OTHER_CA = fixture('ca2.crt');
const GW_CERT = fixture('gw.crt');
const POLICY_PUB = fixture('pol.pub');
const OTHER_POLICY_PUB = fixture('pol2.pub');

/** Istante fisso dei test: i certificati di prova valgono fino al 22/12/2027. */
const NOW = Date.UTC(2026, 11, 22, 18, 0, 0);

/** Risposta di un Pi configurato correttamente. */
function goodReport(overrides = {}) {
  return {
    epoch: NOW / 1000 + 2,
    ntp: 'yes',
    service: 'active',
    gateway_id: 'gw-01',
    mqtt_host: '192.168.1.20',
    mqtt_port: '8883',
    tls: true,
    ca_pem: CA,
    client_cert_pem: GW_CERT,
    policy_pub_pem: POLICY_PUB,
    policy: { version: 1797700725, expires_at: '2026-12-24T10:00:00Z' },
    ...overrides,
  };
}

const evaluate = (report, extra = {}) => evaluatePi({
  gatewayId: 'gw-01', report, caPem: CA, policyPublicPem: POLICY_PUB, managed: true, now: NOW, ...extra,
});
const errors = (results) => results.filter((r) => r.level === 'error').map((r) => r.message);
const warnings = (results) => results.filter((r) => r.level === 'warn').map((r) => r.message);

describe('crlNextUpdate', () => {
  it('legge la scadenza di una CRL generata da openssl (UTCTime)', () => {
    assert.equal(crlNextUpdate(fixture('crl.pem')).toISOString(), '2027-12-22T17:19:43.000Z');
  });

  it('legge una scadenza oltre il 2049 (GeneralizedTime, RFC 5280)', () => {
    assert.equal(crlNextUpdate(fixture('crl-long.pem')).toISOString(), '2052-12-25T17:19:43.000Z');
  });

  it('rifiuta un file che non è una CRL', () => {
    assert.throws(() => crlNextUpdate(CA), /CRL/);
    assert.throws(() => crlNextUpdate('-----BEGIN X509 CRL-----\nMAo=\n-----END X509 CRL-----'), /DER/);
  });
});

describe('checkExpiry', () => {
  it('errore se scaduto, attenzione sotto i 30 giorni, ok altrimenti', () => {
    const day = 24 * 3600 * 1000;
    assert.equal(checkExpiry('x', new Date(NOW - day), NOW, 'fix').level, 'error');
    assert.equal(checkExpiry('x', new Date(NOW + 10 * day), NOW, 'fix').level, 'warn');
    assert.equal(checkExpiry('x', new Date(NOW + 100 * day), NOW, 'fix').level, 'ok');
  });
});

describe('samePublicKey', () => {
  it('riconosce la stessa chiave e distingue chiavi diverse', () => {
    assert.equal(samePublicKey(POLICY_PUB, POLICY_PUB.replace(/\n/g, '\r\n')), true);
    assert.equal(samePublicKey(POLICY_PUB, OTHER_POLICY_PUB), false);
  });
});

describe('evaluatePi', () => {
  it('nessun errore né avviso per un Pi pronto', () => {
    const results = evaluate(goodReport());
    assert.deepEqual(errors(results), []);
    assert.deepEqual(warnings(results), []);
  });

  it('segnala l\'ora sbagliata, che farebbe negare ogni accesso', () => {
    assert.match(errors(evaluate(goodReport({ epoch: NOW / 1000 - 3600 })))[0], /ora del Pi/);
    assert.match(warnings(evaluate(goodReport({ ntp: 'no' })))[0], /non sincronizzata/);
  });

  it('segnala servizio fermo e gateway sbagliato', () => {
    const results = evaluate(goodReport({ service: 'inactive', gateway_id: 'gw-02' }));
    assert.equal(errors(results).length, 2);
  });

  it('segnala CA e certificato di un altro PC', () => {
    const results = evaluate(goodReport(), { caPem: OTHER_CA });
    assert.ok(errors(results).some((m) => /CA mTLS del Pi non è quella/.test(m)));
    assert.ok(errors(results).some((m) => /non è firmato dalla CA/.test(m)));
  });

  it('segnala la chiave delle policy di un altro PC', () => {
    assert.match(errors(evaluate(goodReport({ policy_pub_pem: OTHER_POLICY_PUB })))[0], /firma ES256 non valida/);
  });

  it('segnala una policy scaduta e una policy ancora locale', () => {
    assert.match(errors(evaluate(goodReport({ policy: { version: 1797700725, expires_at: '2026-12-01T00:00:00Z' } })))[0], /scaduta/);
    const local = evaluate(goodReport({ policy: { version: 7, expires_at: '2026-12-24T10:00:00Z' } }));
    assert.deepEqual(errors(local), []);
    assert.match(warnings(local)[0], /policy locale/);
    assert.ok(BACKEND_POLICY_VERSION_MIN > 7);
  });

  it('senza mTLS solo un avviso, senza policy nel database un errore', () => {
    assert.match(warnings(evaluate(goodReport({ tls: false })))[0], /senza mTLS/);
    assert.match(errors(evaluate(goodReport({ policy: null, db_error: 'no such table' })))[0], /nessuna policy/);
  });
});
