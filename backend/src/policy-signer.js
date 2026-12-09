/**
 * @file Firma e verifica delle policy (backend → gateway, docs/event-schema.md §6).
 *
 * Usa ECDSA P-256 (ES256) con SHA-256 e canonicalizzazione JSON RFC 8785,
 * interoperabile con `gateway/crypto_utils.py`.
 */

import { createSign, createVerify } from 'node:crypto';
import canonicalize from 'canonicalize';

export const POLICY_SIG_ALG = 'ES256';

/**
 * Firma un oggetto `policy` e restituisce la busta `{ policy, sig }`.
 * @param {object} policy
 * @param {string | Buffer} privateKeyPem
 * @param {string} [kid]
 */
export function signPolicy(policy, privateKeyPem, kid = 'policy-2026-01') {
  const canonical = canonicalize(policy);
  if (typeof canonical !== 'string') {
    throw new Error('Impossibile canonicalizzare la policy in JSON RFC 8785');
  }
  const signer = createSign('SHA256');
  signer.update(Buffer.from(canonical, 'utf8'));
  signer.end();
  const derSig = signer.sign(privateKeyPem);
  return {
    policy,
    sig: {
      alg: POLICY_SIG_ALG,
      kid,
      value: derSig.toString('base64'),
    },
  };
}

/**
 * Verifica la firma ES256 di una busta `{ policy, sig }`.
 * @param {object} envelope
 * @param {string | Buffer} publicKeyPem
 * @returns {boolean}
 */
export function verifyPolicySignature(envelope, publicKeyPem) {
  if (!envelope || typeof envelope !== 'object') return false;
  const { policy, sig } = envelope;
  if (!policy || typeof policy !== 'object' || !sig || typeof sig !== 'object') return false;
  if (sig.alg !== POLICY_SIG_ALG || typeof sig.value !== 'string' || !sig.value) return false;
  const canonical = canonicalize(policy);
  if (typeof canonical !== 'string') return false;
  try {
    const verifier = createVerify('SHA256');
    verifier.update(Buffer.from(canonical, 'utf8'));
    verifier.end();
    return verifier.verify(publicKeyPem, Buffer.from(sig.value, 'base64'));
  } catch {
    return false;
  }
}
