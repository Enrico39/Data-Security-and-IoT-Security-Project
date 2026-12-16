/**
 * @file Misura la prova di inclusione al crescere del lotto.
 *
 * Per lotti di n eventi firmati (come quelli del gateway) costruisce l'albero
 * di Merkle con le funzioni del backend (src/anchor/merkle.js) e misura:
 * - quanti hash fratelli servono alla prova di inclusione (minimo e massimo
 *   fra tutte le posizioni del lotto);
 * - quanti byte servono a chi verifica: la prova (busta dell'evento, hash
 *   fratelli, nonce, numero di eventi, finestra) contro il lotto intero;
 * - il tempo per costruire la radice e quello per verificare una prova
 *   (ricalcolo di radice e commitment), come mediana di più ripetizioni.
 *
 * Gli eventi sono sintetici, con pseudonimi casuali: nessun dato reale.
 *
 * Uso, dalla cartella backend:  node bench/misura-prove.js
 * Scrive docs/relazione/analisi/dati/prove.csv.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { batchCommitment, inclusionProof, leafHash, merkleRoot, newNonce } from '../src/anchor/merkle.js';
import { verifyEventProof } from '../src/anchor/proof.js';
import { canonicalBytes } from '../src/signature.js';
import { generateGatewayKeys, makeEvent, signEvent } from '../test/helpers.js';

const QUI = dirname(fileURLToPath(import.meta.url));
const USCITA = join(QUI, '..', '..', 'docs', 'relazione', 'analisi', 'dati', 'prove.csv');

/** Dimensioni dei lotti: potenze di 2 e alcuni valori intermedi. */
const DIMENSIONI = [1, 2, 3, 4, 8, 16, 32, 64, 100, 128, 256, 512, 1000, 1024, 2048, 4096];
/** Ripetizioni per le misure di tempo. */
const RIPETIZIONI = 51;
const FINESTRA = 493_000n;

/**
 * Mediana dei tempi di una funzione, in millisecondi.
 * @param {() => void} fn
 * @param {number} volte
 * @returns {number}
 */
function medianaMs(fn, volte) {
  const tempi = [];
  for (let i = 0; i < volte; i++) {
    const t0 = process.hrtime.bigint();
    fn();
    tempi.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  tempi.sort((a, b) => a - b);
  return tempi[Math.floor(tempi.length / 2)];
}

const chiave = generateGatewayKeys();
const massimo = Math.max(...DIMENSIONI);
const buste = [];
for (let seq = 1; seq <= massimo; seq++) {
  const evento = makeEvent({ seq, subject: randomBytes(32).toString('hex') });
  buste.push(signEvent(evento, chiave.privateKey, 'gw-a-k1'));
}

const righe = ['eventi,hash_min,hash_max,byte_prova,byte_lotto,ms_radice,ms_verifica'];
for (const n of DIMENSIONI) {
  const lotto = buste.slice(0, n);
  const foglie = lotto.map(leafHash);
  const radice = merkleRoot(foglie);
  const nonce = newNonce();
  const commitment = `0x${batchCommitment(nonce, radice, n, FINESTRA).toString('hex')}`;

  let hashMin = Infinity;
  let hashMax = 0;
  for (let i = 0; i < n; i++) {
    const lunghezza = inclusionProof(foglie, i).length;
    hashMin = Math.min(hashMin, lunghezza);
    hashMax = Math.max(hashMax, lunghezza);
  }

  // Prova del primo evento, che ha il cammino più lungo (caso peggiore),
  // nel formato restituito dal backend.
  const indice = 0;
  const prova = {
    envelope: lotto[indice],
    windowId: Number(FINESTRA),
    leafIndex: indice,
    eventCount: n,
    path: inclusionProof(foglie, indice).map((h) => h.toString('hex')),
    nonce: nonce.toString('hex'),
    commitment,
  };
  if (!verifyEventProof(prova).ok) throw new Error(`prova non valida per n=${n}`);

  const byteProva = Buffer.byteLength(JSON.stringify(prova));
  const byteLotto = lotto.reduce((somma, busta) => somma + canonicalBytes(busta).length, 0);
  const msRadice = medianaMs(() => merkleRoot(lotto.map(leafHash)), n >= 1024 ? 11 : RIPETIZIONI);
  const msVerifica = medianaMs(() => verifyEventProof(prova), RIPETIZIONI);

  righe.push([n, hashMin, hashMax, byteProva, byteLotto, msRadice.toFixed(4), msVerifica.toFixed(4)].join(','));
  console.log(`n=${String(n).padStart(4)}  hash ${hashMin}-${hashMax}  prova ${byteProva} B  lotto ${byteLotto} B  radice ${msRadice.toFixed(3)} ms  verifica ${msVerifica.toFixed(3)} ms`);
}

mkdirSync(dirname(USCITA), { recursive: true });
writeFileSync(USCITA, `${righe.join('\n')}\n`);
console.log(`Scritto ${USCITA}`);
