/**
 * @file Test delle policy gestite dal backend: pubblicazione all'avvio,
 * rinnovo periodico, modifiche, file non validi ed errori di pubblicazione.
 */

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

import { verifyPolicySignature } from '../src/policy-signer.js';
import { PolicyRenewer, validatePolicyContent } from '../src/policy-renewer.js';

const ORA = Date.parse('2026-12-17T16:00:00.000Z');
const ORA_MS = 3_600_000;
const SOGGETTO = 'b'.repeat(64);

/** Contenuto di policy valido, con un addetto e una regola. */
const contenuto = (active = true) => ({
  subjects: { [SOGGETTO]: { role: 'technician', active } },
  rules: [{ role: 'technician', terminal_id: 'term-01', shifts: [{ days: [1, 2, 3, 4, 5], from: '08:00', to: '16:00' }] }],
});

describe('policy gestite dal backend', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  let dir;
  let adesso;
  let pubblicate;
  let errori;
  let fallisci;

  const nuovo = () => new PolicyRenewer({
    dir,
    privateKeyPem: privateKey,
    kid: 'policy-test',
    validityMs: 72 * ORA_MS,
    renewMs: 6 * ORA_MS,
    publish: async (gatewayId, envelope) => {
      if (fallisci) throw new Error('broker non raggiungibile');
      pubblicate.push({ gatewayId, envelope });
    },
    log: (level, msg, fields) => { if (level === 'error') errori.push({ msg, ...fields }); },
    now: () => adesso,
  });
  const scrivi = (gw, c) => writeFileSync(join(dir, `${gw}.json`), JSON.stringify(c));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'policy-test-'));
    adesso = ORA;
    pubblicate = [];
    errori = [];
    fallisci = false;
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('pubblica all\'avvio una policy firmata, valida 72 ore, con versione pari all\'istante', async () => {
    scrivi('gw-01', contenuto());
    assert.deepEqual(await nuovo().runOnce(), ['gw-01']);
    const { envelope } = pubblicate[0];
    assert.equal(verifyPolicySignature(envelope, publicKey), true);
    assert.equal(envelope.policy.version, ORA / 1000);
    assert.equal(envelope.policy.issued_at, '2026-12-17T16:00:00Z');
    assert.equal(envelope.policy.expires_at, '2026-12-20T16:00:00Z');
    assert.deepEqual(envelope.policy.subjects, contenuto().subjects);
  });

  it('non ripubblica prima del rinnovo e rinnova dopo 6 ore con versione più alta', async () => {
    scrivi('gw-01', contenuto());
    const r = nuovo();
    await r.runOnce();
    adesso += 5 * ORA_MS;
    assert.deepEqual(await r.runOnce(), []);
    adesso += ORA_MS;
    assert.deepEqual(await r.runOnce(), ['gw-01']);
    assert.ok(pubblicate[1].envelope.policy.version > pubblicate[0].envelope.policy.version);
    assert.equal(pubblicate[1].envelope.policy.expires_at, '2026-12-20T22:00:00Z');
  });

  it('ripubblica subito dopo una modifica, anche nello stesso secondo', async () => {
    scrivi('gw-01', contenuto());
    const r = nuovo();
    await r.runOnce();
    scrivi('gw-01', contenuto(false));
    assert.deepEqual(await r.runOnce(), ['gw-01']);
    const [prima, dopo] = pubblicate.map((p) => p.envelope.policy);
    assert.equal(dopo.version, prima.version + 1, 'versione crescente anche senza tempo trascorso');
    assert.equal(dopo.subjects[SOGGETTO].active, false);
  });

  it('dopo un riavvio la versione resta crescente senza memoria', async () => {
    scrivi('gw-01', contenuto());
    await nuovo().runOnce();
    adesso += 60_000;
    await nuovo().runOnce();
    assert.ok(pubblicate[1].envelope.policy.version > pubblicate[0].envelope.policy.version);
  });

  it('salta un file non valido, lo segnala e pubblica gli altri', async () => {
    scrivi('gw-01', contenuto());
    writeFileSync(join(dir, 'gw-02.json'), '{ non json');
    scrivi('gw-03', { ...contenuto(), extra: true });
    assert.deepEqual(await nuovo().runOnce(), ['gw-01']);
    assert.deepEqual(errori.map((e) => e.gateway_id), ['gw-02', 'gw-03']);
  });

  it('ignora i nomi di file che non sono identificativi di gateway', async () => {
    scrivi('GW 01', contenuto());
    writeFileSync(join(dir, 'note.txt'), 'x');
    assert.deepEqual(await nuovo().runOnce(), []);
  });

  it('ritenta al controllo successivo se la pubblicazione fallisce', async () => {
    scrivi('gw-01', contenuto());
    const r = nuovo();
    fallisci = true;
    assert.deepEqual(await r.runOnce(), []);
    assert.equal(errori.length, 1);
    fallisci = false;
    assert.deepEqual(await r.runOnce(), ['gw-01']);
  });

  it('rifiuta una validità non maggiore dell\'intervallo di rinnovo', () => {
    assert.throws(() => new PolicyRenewer({ dir, validityMs: ORA_MS, renewMs: ORA_MS, publish: async () => {}, log: () => {} }));
  });

  it('controlla il contenuto nella forma che il gateway sa valutare', () => {
    assert.doesNotThrow(() => validatePolicyContent(contenuto()));
    assert.doesNotThrow(() => validatePolicyContent({ subjects: {}, rules: [{ role: 'x', terminal_id: 't', shifts: [] }] }));
    assert.throws(() => validatePolicyContent({ subjects: { abc: { role: 'x', active: true } }, rules: [] }), /pseudonimo/);
    assert.throws(() => validatePolicyContent({ subjects: { [SOGGETTO]: { role: 'x', active: 'si' } }, rules: [] }));
    assert.throws(() => validatePolicyContent({ subjects: { [SOGGETTO]: { role: 'x', active: true, nome: 'Mario' } }, rules: [] }));
    assert.throws(() => validatePolicyContent({ subjects: {}, rules: [{ role: 'x', terminal_id: 't', shifts: [{ days: [8], from: '08:00', to: '16:00' }] }] }));
    assert.throws(() => validatePolicyContent({ subjects: {}, rules: [{ role: 'x', terminal_id: 't', shifts: [{ days: [1], from: '8:00', to: '16:00' }] }] }));
    assert.throws(() => validatePolicyContent({ version: 3, subjects: {}, rules: [] }), /campi non previsti/);
  });
});
