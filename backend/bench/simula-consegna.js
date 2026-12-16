/**
 * @file Simulazione Monte Carlo della consegna degli eventi gateway → backend.
 *
 * Confronta due modi di decidere quando il gateway può togliere un evento
 * dalla propria coda:
 * - "qos1": appena il broker conferma la ricezione (PUBACK di MQTT QoS 1);
 * - "applicativa": solo quando il backend conferma con acked_up_to di aver
 *   verificato e salvato l'evento (scelta del progetto, docs/event-schema.md §5.1).
 *
 * Il ricevente è il vero modulo del backend (src/ingest.js) con un archivio
 * in memoria: firma, duplicati, conflitti e calcolo di acked_up_to sono quelli
 * reali. Sono simulati solo il canale e i guasti:
 * - ogni messaggio (evento o conferma) si perde con probabilità p;
 * - il backend si guasta con probabilità c dopo aver ricevuto un evento dal
 *   broker e prima di salvarlo: l'evento è uscito dal broker ma non è salvato.
 * Il gateway si comporta come gateway/mqtt_client.py: a ogni nuovo evento e a
 * ogni riconnessione pubblica in ordine tutti gli eventi ancora in coda.
 * Ogni turno arriva un nuovo evento (per K turni), e con probabilità q il
 * collegamento cade e si riconnette; la simulazione dura K + CODA turni.
 *
 * Per ogni punto dello sweep si eseguono R prove con semi diversi e si misura:
 * - completamento: tutti i K eventi salvati entro la fine della simulazione,
 *   con intervallo di confidenza di Wilson al 95%;
 * - eventi non salvati in media, e fra questi quelli persi, cioè non più
 *   nella coda del gateway e quindi mai più ritrasmessi;
 * - violazioni di integrità: eventi salvati due volte, eventi mai generati,
 *   conflitti. Devono essere zero in ogni prova.
 *
 * Uso, dalla cartella backend:  node bench/simula-consegna.js
 * Scrive docs/relazione/analisi/dati/consegna.csv.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ingestMessage } from '../src/ingest.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { generateGatewayKeys, makeEvent, signEvent, toMessage } from '../test/helpers.js';

const QUI = dirname(fileURLToPath(import.meta.url));
const USCITA = join(QUI, '..', '..', 'docs', 'relazione', 'analisi', 'dati', 'consegna.csv');

/** Eventi generati in ogni prova. */
const K = 30;
/** Turni dopo l'ultimo evento, in cui il gateway può ancora ritrasmettere alle riconnessioni. */
const CODA = 40;
/** Probabilità che il collegamento cada e si riconnetta in un turno. */
const Q = 0.1;
/** Prove per ogni punto dello sweep. */
const R = 50;
/** Valori di p (perdita) e c (guasto del backend) esplorati. */
const PERDITE = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5];
const GUASTI = [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.1];
/** Valori fissi quando si fa variare l'altro parametro. */
const P_FISSO = 0.1;
const C_FISSO = 0.02;
const NOW = new Date('2026-11-25T12:00:00.000Z');

/**
 * Generatore pseudocasuale deterministico (mulberry32): stesso seme, stessa prova.
 * @param {number} seme
 * @returns {() => number} Numeri in [0, 1).
 */
function generatore(seme) {
  let a = seme >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Intervallo di confidenza di Wilson al 95% per una proporzione.
 * @param {number} successi
 * @param {number} prove
 * @returns {[number, number]}
 */
function wilson(successi, prove) {
  const z = 1.96;
  const f = successi / prove;
  const den = 1 + (z * z) / prove;
  const centro = (f + (z * z) / (2 * prove)) / den;
  const semi = (z * Math.sqrt((f * (1 - f)) / prove + (z * z) / (4 * prove * prove))) / den;
  return [Math.max(0, centro - semi), Math.min(1, centro + semi)];
}

// Eventi firmati una volta sola e riusati in tutte le prove.
const chiave = generateGatewayKeys();
const messaggi = [];
for (let seq = 1; seq <= K; seq++) {
  messaggi.push(toMessage(signEvent(makeEvent({ seq }), chiave.privateKey, 'gw-a-k1')));
}
const chiavi = new Map([['gw-a-k1', { gatewayId: 'gw-a', publicKey: chiave.publicKey }]]);

/**
 * Esegue una prova.
 * @param {'qos1'|'applicativa'} modo
 * @param {number} p - Probabilità di perdita di un messaggio.
 * @param {number} c - Probabilità di guasto del backend prima del salvataggio.
 * @param {number} seme
 * @returns {Promise<{ completata: boolean, nonSalvati: number, persi: number, violazioni: number }>}
 */
async function prova(modo, p, c, seme) {
  const caso = generatore(seme);
  const store = new MemoryEventStore();
  const deps = { store, keys: chiavi, now: () => NOW };
  const coda = new Set(); // progressivi ancora nella coda del gateway
  const salvati = new Set();
  let violazioni = 0;

  /** Pubblica in ordine tutti gli eventi in coda, come flush_queue del gateway. */
  async function svuotaCoda() {
    for (const seq of [...coda].sort((a, b) => a - b)) {
      if (caso() < p) continue; // pubblicazione persa: nessuna conferma dal broker
      if (modo === 'qos1') coda.delete(seq); // il broker ha confermato (PUBACK)
      if (caso() < c) continue; // il backend si guasta prima di salvare
      const esito = await ingestMessage(messaggi[seq - 1], deps);
      if (esito.status === 'accepted') {
        if (salvati.has(seq)) violazioni++;
        salvati.add(seq);
      } else if (esito.status !== 'duplicate') {
        violazioni++; // conflitti o rifiuti di eventi validi non devono accadere
      }
      if (modo === 'applicativa' && caso() >= p) {
        for (const s of [...coda]) if (s <= esito.ackedUpTo) coda.delete(s); // conferma ricevuta
      }
    }
  }

  for (let turno = 1; turno <= K + CODA; turno++) {
    if (turno <= K) {
      coda.add(turno);
      await svuotaCoda(); // nuovo evento in coda
    }
    if (caso() < Q) await svuotaCoda(); // caduta e riconnessione
  }
  for (const chiaveEvento of store.events.keys()) {
    const n = Number(String(chiaveEvento).split(':').pop());
    if (!(n >= 1 && n <= K)) violazioni++; // evento mai generato
  }
  if (store.events.size !== salvati.size) violazioni++;
  // Un evento non salvato è perso solo se non è più nella coda del gateway:
  // se è ancora in coda verrà ritrasmesso alla prossima occasione.
  const persi = [...Array(K).keys()].map((i) => i + 1).filter((seq) => !salvati.has(seq) && !coda.has(seq)).length;
  return { completata: salvati.size === K, nonSalvati: K - salvati.size, persi, violazioni };
}

/**
 * Esegue R prove per un punto dello sweep e restituisce la riga del CSV.
 * @param {string} sweep - Parametro che varia: 'perdita' o 'guasto'.
 * @param {'qos1'|'applicativa'} modo
 * @param {number} p
 * @param {number} c
 * @returns {Promise<string>}
 */
async function punto(sweep, modo, p, c) {
  let completate = 0;
  let nonSalvati = 0;
  let persi = 0;
  let violazioni = 0;
  for (let r = 0; r < R; r++) {
    const esito = await prova(modo, p, c, 1000 * r + 7);
    if (esito.completata) completate++;
    nonSalvati += esito.nonSalvati;
    persi += esito.persi;
    violazioni += esito.violazioni;
  }
  const [basso, alto] = wilson(completate, R);
  const x = sweep === 'perdita' ? p : c;
  console.log(`${sweep.padEnd(8)} ${modo.padEnd(11)} x=${x.toFixed(2)}  completate ${String(completate).padStart(2)}/${R}  non salvati ${(nonSalvati / R).toFixed(2)}  persi ${(persi / R).toFixed(2)}  violazioni ${violazioni}`);
  return [sweep, modo, p, c, R, completate, (completate / R).toFixed(4), basso.toFixed(4), alto.toFixed(4),
    (nonSalvati / R).toFixed(3), (persi / R).toFixed(3), violazioni].join(',');
}

const righe = ['sweep,modo,p,c,prove,completate,tasso,wilson_basso,wilson_alto,non_salvati_medi,persi_medi,violazioni'];
for (const modo of ['qos1', 'applicativa']) {
  for (const p of PERDITE) righe.push(await punto('perdita', modo, p, C_FISSO));
  for (const c of GUASTI) righe.push(await punto('guasto', modo, P_FISSO, c));
}

mkdirSync(dirname(USCITA), { recursive: true });
writeFileSync(USCITA, `${righe.join('\n')}\n`);
console.log(`Parametri: K=${K} eventi, ${CODA} turni finali, riconnessione q=${Q}, ${R} prove per punto.`);
console.log(`Scritto ${USCITA}`);
