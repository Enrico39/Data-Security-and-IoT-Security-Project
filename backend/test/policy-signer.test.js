/**
 * @file Test di firma e verifica delle policy (RFC 8785 + ECDSA P-256).
 */

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';

import { signPolicy, verifyPolicySignature } from '../src/policy-signer.js';

describe('policy-signer (ES256 + RFC 8785)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const samplePolicy = {
    version: 10,
    issued_at: '2026-12-09T18:00:00.000Z',
    expires_at: '2026-12-10T18:00:00.000Z',
    subjects: {
      ['a'.repeat(64)]: { role: 'technician', active: true },
    },
    rules: [
      { role: 'technician', terminal_id: 'term-01', shifts: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '00:00', to: '23:59' }] },
    ],
  };

  it('firma una policy e verifica la firma sulla forma canonica', () => {
    const env = signPolicy(samplePolicy, privateKey, 'policy-2026-01');
    assert.equal(env.sig.alg, 'ES256');
    assert.equal(verifyPolicySignature(env, publicKey), true);
  });

  it('rifiuta una policy alterata dopo la firma', () => {
    const env = signPolicy(samplePolicy, privateKey, 'policy-2026-01');
    const tampered = structuredClone(env);
    tampered.policy.version = 11;
    assert.equal(verifyPolicySignature(tampered, publicKey), false);
  });
});
