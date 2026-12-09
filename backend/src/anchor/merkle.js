/**
 * @file Albero di Merkle dei lotti e commitment da registrare on-chain.
 *
 * Costruzione secondo RFC 6962 (§2.1), con separazione di dominio:
 * - foglia:        SHA-256(0x00 || forma canonica RFC 8785 della busta)
 * - nodo interno:  SHA-256(0x01 || figlio sinistro || figlio destro)
 * - albero vuoto:  SHA-256("")
 * Con n foglie, il sottoalbero sinistro contiene le prime k foglie, dove k è
 * la più grande potenza di 2 minore di n. Per gli eventi del varco questo
 * fissa un'unica radice per ogni lotto, qualunque sia il numero di eventi.
 *
 * Il commitment del lotto (docs/event-schema.md §8.2) è:
 *   SHA-256(0x02 || nonce || radice || conteggio uint32 BE || finestra uint64 BE)
 * Il byte 0x02 lo distingue da foglie e nodi; il nonce, casuale e conservato
 * solo nel database, impedisce di ricollegare il commitment agli eventi.
 *
 * Tutti gli hash sono Buffer da 32 byte.
 */

import { createHash, randomBytes } from 'node:crypto';

import { canonicalBytes } from '../signature.js';

const LEAF_PREFIX = Buffer.from([0x00]);
const NODE_PREFIX = Buffer.from([0x01]);
const COMMITMENT_PREFIX = Buffer.from([0x02]);

/** Lunghezza in byte di hash e nonce. */
export const HASH_BYTES = 32;

/**
 * SHA-256 della concatenazione dei buffer indicati.
 * @param {...Buffer} parts
 * @returns {Buffer}
 */
function sha256(...parts) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest();
}

/**
 * Hash di foglia di una busta di evento.
 * @param {object} envelope - Busta completa `{ event, sig }` come ricevuta.
 * @returns {Buffer}
 */
export function leafHash(envelope) {
  return sha256(LEAF_PREFIX, canonicalBytes(envelope));
}

/**
 * Hash di un nodo interno.
 * @param {Buffer} left
 * @param {Buffer} right
 * @returns {Buffer}
 */
export function nodeHash(left, right) {
  return sha256(NODE_PREFIX, left, right);
}

/**
 * Più grande potenza di 2 strettamente minore di n (n ≥ 2).
 * @param {number} n
 * @returns {number}
 */
function splitPoint(n) {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/**
 * Radice dell'albero (Merkle Tree Hash di RFC 6962) sugli hash di foglia dati.
 * @param {Buffer[]} leaves - Hash di foglia, nell'ordine del lotto.
 * @returns {Buffer}
 */
export function merkleRoot(leaves) {
  if (leaves.length === 0) return sha256();
  if (leaves.length === 1) return leaves[0];
  const k = splitPoint(leaves.length);
  return nodeHash(merkleRoot(leaves.slice(0, k)), merkleRoot(leaves.slice(k)));
}

/**
 * Prova di inclusione (audit path di RFC 6962) della foglia in posizione index:
 * gli hash fratelli dal basso verso l'alto.
 * @param {Buffer[]} leaves - Hash di foglia del lotto.
 * @param {number} index - Posizione della foglia, da 0.
 * @returns {Buffer[]}
 */
export function inclusionProof(leaves, index) {
  if (!Number.isInteger(index) || index < 0 || index >= leaves.length) {
    throw new RangeError('posizione della foglia fuori dal lotto');
  }
  if (leaves.length === 1) return [];
  const k = splitPoint(leaves.length);
  if (index < k) {
    return [...inclusionProof(leaves.slice(0, k), index), merkleRoot(leaves.slice(k))];
  }
  return [...inclusionProof(leaves.slice(k), index - k), merkleRoot(leaves.slice(0, k))];
}

/**
 * Radice ottenuta risalendo una prova di inclusione dalla foglia (algoritmo
 * di RFC 9162, §2.1.3.2), o null se la prova non è coerente con posizione e
 * dimensione del lotto.
 * @param {Buffer} leaf - Hash di foglia dell'evento.
 * @param {number} index - Posizione dichiarata della foglia.
 * @param {number} size - Numero di foglie del lotto.
 * @param {Buffer[]} proof - Hash fratelli, dal basso verso l'alto.
 * @returns {Buffer|null}
 */
export function rootFromInclusionProof(leaf, index, size, proof) {
  if (!Number.isInteger(index) || !Number.isInteger(size) || index < 0 || index >= size) return null;
  let fn = index;
  let sn = size - 1;
  let r = leaf;
  for (const sibling of proof) {
    if (sn === 0) return null;
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(sibling, r);
      while (fn % 2 === 0 && fn !== 0) {
        fn = Math.floor(fn / 2);
        sn = Math.floor(sn / 2);
      }
    } else {
      r = nodeHash(r, sibling);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 ? r : null;
}

/**
 * Verifica una prova di inclusione contro una radice attesa.
 * @param {Buffer} leaf
 * @param {number} index
 * @param {number} size
 * @param {Buffer[]} proof
 * @param {Buffer} root
 * @returns {boolean}
 */
export function verifyInclusion(leaf, index, size, proof, root) {
  const computed = rootFromInclusionProof(leaf, index, size, proof);
  return computed !== null && computed.equals(root);
}

/**
 * Genera un nonce casuale per un nuovo lotto.
 * @returns {Buffer}
 */
export function newNonce() {
  return randomBytes(HASH_BYTES);
}

/**
 * Calcola il commitment di un lotto.
 * @param {Buffer} nonce - 32 byte casuali.
 * @param {Buffer} root - Radice dell'albero.
 * @param {number} count - Numero di eventi del lotto (uint32).
 * @param {bigint} windowId - Indice della finestra (uint64).
 * @returns {Buffer}
 */
export function batchCommitment(nonce, root, count, windowId) {
  if (nonce.length !== HASH_BYTES || root.length !== HASH_BYTES) {
    throw new RangeError('nonce e radice devono essere di 32 byte');
  }
  if (!Number.isInteger(count) || count < 0 || count > 0xffffffff) {
    throw new RangeError('conteggio fuori dall\'intervallo uint32');
  }
  if (typeof windowId !== 'bigint' || windowId < 0n || windowId > 0xffffffffffffffffn) {
    throw new RangeError('finestra fuori dall\'intervallo uint64');
  }
  const countBytes = Buffer.alloc(4);
  countBytes.writeUInt32BE(count);
  const windowBytes = Buffer.alloc(8);
  windowBytes.writeBigUInt64BE(windowId);
  return sha256(COMMITMENT_PREFIX, nonce, root, countBytes, windowBytes);
}
