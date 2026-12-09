/**
 * @file Test dell'albero di Merkle e del commitment dei lotti.
 *
 * - Le radici sono confrontate con i valori di riferimento usati da
 *   Certificate Transparency per RFC 6962 (otto foglie di prova).
 * - Le prove di inclusione sono verificate per ogni posizione di lotti da 1 a
 *   20 eventi, e devono fallire se si altera foglia, posizione o prova.
 * - Il commitment è confrontato con il valore calcolato da ethers con
 *   solidityPacked, la stessa formula usata nei test del contratto.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  batchCommitment,
  inclusionProof,
  leafHash,
  merkleRoot,
  rootFromInclusionProof,
  verifyInclusion,
} from '../src/anchor/merkle.js';

/** Hash di foglia RFC 6962 di dati grezzi (per i vettori di riferimento). */
function rawLeaf(hex) {
  return createHash('sha256').update(Buffer.concat([Buffer.from([0x00]), Buffer.from(hex, 'hex')])).digest();
}

/** Foglie e radici di riferimento di RFC 6962 (Certificate Transparency). */
const REFERENCE_INPUTS = ['', '00', '10', '2021', '3031', '40414243', '5051525354555657', '606162636465666768696a6b6c6d6e6f'];
const REFERENCE_ROOTS = [
  '6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d',
  'fac54203e7cc696cf0dfcb42c92a1d9dbaf70ad9e621f4bd8d98662f00e3c125',
  'aeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77',
  'd37ee418976dd95753c1c73862b9398fa2a2cf9b4ff0fdfe8b30cd95209614b7',
  '4e3bbb1f7b478dcfe71fb631631519a3bca12c9aefca1612bfce4c13a86264d4',
  '76e67dadbcdf1e10e1b74ddc608abd2f98dfb16fbce75277b5232a127f2087ef',
  'ddb89be403809e325750d3d263cd78929c2942b7942a34b77e122c9594a74c8c',
  '5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328',
];

/** Genera n hash di foglia distinti. */
function leaves(n) {
  return Array.from({ length: n }, (_, i) => rawLeaf(i.toString(16).padStart(4, '0')));
}

describe('albero di Merkle (RFC 6962)', () => {
  it('riproduce le radici di riferimento da 1 a 8 foglie', () => {
    const refLeaves = REFERENCE_INPUTS.map(rawLeaf);
    for (let n = 1; n <= 8; n += 1) {
      assert.equal(merkleRoot(refLeaves.slice(0, n)).toString('hex'), REFERENCE_ROOTS[n - 1], `${n} foglie`);
    }
  });

  it('usa SHA-256 della stringa vuota per il lotto vuoto', () => {
    assert.equal(
      merkleRoot([]).toString('hex'),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('separa le foglie dai nodi interni', () => {
    // Una busta il cui hash di foglia coincidesse con un nodo darebbe una
    // seconda preimmagine: i prefissi 0x00 e 0x01 lo impediscono.
    const [a, b] = leaves(2);
    const node = merkleRoot([a, b]);
    const fakeLeaf = createHash('sha256').update(Buffer.concat([Buffer.from([0x00]), a, b])).digest();
    assert.notEqual(node.toString('hex'), fakeLeaf.toString('hex'));
  });

  it('calcola l\'hash di foglia sulla forma canonica della busta', () => {
    const a = leafHash({ event: { seq: 1, type: 'X' }, sig: { value: 'v' } });
    const b = leafHash({ sig: { value: 'v' }, event: { type: 'X', seq: 1 } });
    assert.ok(a.equals(b));
  });

  it('verifica le prove di inclusione per ogni posizione fino a 20 eventi', () => {
    for (let n = 1; n <= 20; n += 1) {
      const ls = leaves(n);
      const root = merkleRoot(ls);
      for (let i = 0; i < n; i += 1) {
        const proof = inclusionProof(ls, i);
        assert.ok(verifyInclusion(ls[i], i, n, proof, root), `n=${n} i=${i}`);
        assert.ok(rootFromInclusionProof(ls[i], i, n, proof).equals(root));
      }
    }
  });

  it('rifiuta prove con foglia, posizione, dimensione o hash alterati', () => {
    const ls = leaves(7);
    const root = merkleRoot(ls);
    const proof = inclusionProof(ls, 3);
    assert.equal(verifyInclusion(ls[4], 3, 7, proof, root), false);
    assert.equal(verifyInclusion(ls[3], 4, 7, proof, root), false);
    // Dimensione incompatibile con la prova. (Una dimensione compatibile, per
    // esempio 8 invece di 7, darebbe la stessa radice: il numero di eventi è
    // fissato dal commitment, che lo contiene; vedi i test di proof.js.)
    assert.equal(verifyInclusion(ls[3], 3, 4, proof, root), false);
    assert.equal(verifyInclusion(ls[3], 3, 7, proof.slice(1), root), false);
    assert.equal(verifyInclusion(ls[3], 3, 7, [...proof, ls[0]], root), false);
    const altered = proof.map((h) => Buffer.from(h));
    altered[0][0] ^= 0x01;
    assert.equal(verifyInclusion(ls[3], 3, 7, altered, root), false);
    assert.equal(verifyInclusion(ls[3], -1, 7, proof, root), false);
    assert.throws(() => inclusionProof(ls, 7), RangeError);
  });
});

describe('commitment del lotto', () => {
  const nonce = Buffer.alloc(32, 0x11);
  const root = Buffer.alloc(32, 0x22);

  it('coincide con il calcolo di ethers.solidityPacked usato per il contratto', () => {
    assert.equal(
      batchCommitment(nonce, root, 42, 494123n).toString('hex'),
      '29b3f2fe90db1b8a9167086c7b741f70d46baee91820f76ed54c3102d02bf182',
    );
    assert.equal(
      batchCommitment(nonce, merkleRoot([]), 0, 0n).toString('hex'),
      '88f2b076fc4ec1da001a8e61c6aab8564cf4ac586fed83393ca9c10cca674c25',
    );
  });

  it('cambia con nonce, radice, conteggio o finestra', () => {
    const base = batchCommitment(nonce, root, 42, 1n).toString('hex');
    assert.notEqual(batchCommitment(Buffer.alloc(32, 0x12), root, 42, 1n).toString('hex'), base);
    assert.notEqual(batchCommitment(nonce, Buffer.alloc(32, 0x23), 42, 1n).toString('hex'), base);
    assert.notEqual(batchCommitment(nonce, root, 43, 1n).toString('hex'), base);
    assert.notEqual(batchCommitment(nonce, root, 42, 2n).toString('hex'), base);
  });

  it('rifiuta valori fuori dagli intervalli previsti', () => {
    assert.throws(() => batchCommitment(Buffer.alloc(31), root, 1, 1n), RangeError);
    assert.throws(() => batchCommitment(nonce, root, -1, 1n), RangeError);
    assert.throws(() => batchCommitment(nonce, root, 2 ** 32, 1n), RangeError);
    assert.throws(() => batchCommitment(nonce, root, 1, 2n ** 64n), RangeError);
    assert.throws(() => batchCommitment(nonce, root, 1, 1), RangeError);
  });
});
