/**
 * @file Campagne d'attacco ripetute contro il codice del backend.
 *
 * Ogni attacco è ripetuto R volte con dati nuovi (chiavi, token, byte alterati
 * scelti a caso) contro i moduli veri del backend: ricezione degli eventi
 * (src/ingest.js), API della dashboard (src/api.js con utenti nominativi e
 * permessi per ruolo),
 * copie cifrate (src/backup.js) e registro degli amministratori
 * (src/admin-log.js, src/admin-log-anchor.js). Accanto a ogni attacco si
 * esegue R volte l'operazione legittima corrispondente, per mostrare che la
 * difesa non blocca anche gli utenti onesti.
 *
 * Il registro su Besu è sostituito dai registri in memoria dei test, con le
 * stesse regole dei contratti: nessun servizio esterno, nessun dato reale.
 * Chiavi e token sono generati in memoria e buttati alla fine.
 *
 * Per il registro degli amministratori due attacchi sono provati sia con la
 * sola catena di hash sia con l'ancoraggio su Besu, per mostrare che cosa
 * aggiunge l'ancoraggio.
 *
 * Uso, dalla cartella backend:  node bench/campagne-attacco.js
 * Scrive docs/relazione/analisi/dati/campagne.csv.
 */

import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { anchorHeadOfLog, verifyAgainstChain } from '../src/admin-log-anchor.js';
import { GENESIS_CHECKPOINT, chainEntries, verifyChain } from '../src/admin-log.js';
import { PinFailureDetector } from '../src/alerts.js';
import { BatchAnchorer } from '../src/anchor/anchorer.js';
import { createApiApp } from '../src/api.js';
import { createAuthenticator, newToken } from '../src/api-users.js';
import { decryptBackup, encryptBackup, generateBackupKeys, packArchive, unpackArchive } from '../src/backup.js';
import { ingestMessage } from '../src/ingest.js';
import { canonicalSha256 } from '../src/signature.js';
import { MemoryEventStore } from '../src/store/memory-store.js';
import { FakeRegistry, T0, WINDOW_MS } from '../test/fake-registry.js';
import { generateGatewayKeys, makeEvent, signEvent, toMessage } from '../test/helpers.js';

const QUI = dirname(fileURLToPath(import.meta.url));
const USCITA = join(QUI, '..', '..', 'docs', 'relazione', 'analisi', 'dati', 'campagne.csv');

/** Ripetizioni di ogni attacco e di ogni operazione legittima. */
const R = 30;
const NOW = new Date('2026-11-25T12:00:00.000Z');

/** Righe del risultato. */
const risultati = [];

/**
 * Esegue R volte un attacco e la sua operazione legittima e annota l'esito.
 * @param {object} riga
 * @param {string} riga.area - Parte del sistema attaccata.
 * @param {string} riga.id - Identificativo breve.
 * @param {string} riga.attacco - Descrizione dell'attacco.
 * @param {string} riga.difesa - Difesa che dovrebbe fermarlo.
 * @param {(i: number) => Promise<boolean>} riga.prova - Vero se l'attacco riesce.
 * @param {(i: number) => Promise<boolean>} riga.legittima - Vero se l'operazione legittima riesce.
 */
async function campagna({ area, id, attacco, difesa, prova, legittima }) {
  let riusciti = 0;
  let legittimeRiuscite = 0;
  for (let i = 0; i < R; i++) {
    if (await prova(i)) riusciti++;
    if (await legittima(i)) legittimeRiuscite++;
  }
  risultati.push({ area, id, attacco, difesa, riusciti, legittimeRiuscite });
  console.log(`${id.padEnd(4)} attacco riuscito ${String(riusciti).padStart(2)}/${R}  legittima ${String(legittimeRiuscite).padStart(2)}/${R}  ${attacco}`);
}

// ---------------------------------------------------------------------------
// 1. Ricezione degli eventi
// ---------------------------------------------------------------------------

/** Ambiente di ricezione nuovo, con due gateway registrati. */
function ambienteEventi() {
  const a = generateGatewayKeys();
  const b = generateGatewayKeys();
  const deps = {
    store: new MemoryEventStore(),
    now: () => NOW,
    keys: new Map([
      ['gw-a-k1', { gatewayId: 'gw-a', publicKey: a.publicKey }],
      ['gw-b-k1', { gatewayId: 'gw-b', publicKey: b.publicKey }],
    ]),
  };
  const firmaA = (campi) => signEvent(makeEvent({ subject: randomBytes(32).toString('hex'), ...campi }), a.privateKey, 'gw-a-k1');
  return { deps, firmaA, chiaveA: a };
}

/** Un evento valido nuovo viene accettato. */
async function eventoLegittimo() {
  const { deps, firmaA } = ambienteEventi();
  return (await ingestMessage(toMessage(firmaA({ seq: 1 })), deps)).status === 'accepted';
}

const CAMPI_ALTERABILI = [
  (e) => { e.type = 'ACCESS_DENIED'; e.reason = 'PIN_WRONG'; },
  (e) => { e.subject = randomBytes(32).toString('hex'); },
  (e) => { e.ts = new Date(Date.parse(e.ts) - randomInt(1, 86_400) * 1000).toISOString(); },
  (e) => { e.terminal_id = 'term-99'; },
  (e) => { e.policy_version += 1; },
];

await campagna({
  area: 'Eventi', id: 'E1', attacco: 'Evento modificato dopo la firma', difesa: 'Firma ECDSA sulla forma canonica',
  prova: async (i) => {
    const { deps, firmaA } = ambienteEventi();
    const busta = firmaA({ seq: 1 });
    CAMPI_ALTERABILI[i % CAMPI_ALTERABILI.length](busta.event);
    return (await ingestMessage(toMessage(busta), deps)).status === 'accepted';
  },
  legittima: eventoLegittimo,
});

await campagna({
  area: 'Eventi', id: 'E2', attacco: 'Evento firmato con una chiave non registrata', difesa: 'Registro delle chiavi dei gateway',
  prova: async () => {
    const { deps } = ambienteEventi();
    const estranea = generateGatewayKeys();
    const busta = signEvent(makeEvent({ seq: 1 }), estranea.privateKey, 'gw-a-k1');
    return (await ingestMessage(toMessage(busta), deps)).status === 'accepted';
  },
  legittima: eventoLegittimo,
});

await campagna({
  area: 'Eventi', id: 'E3', attacco: 'Evento valido pubblicato sul topic di un altro gateway', difesa: 'Coerenza fra topic e mittente',
  prova: async () => {
    const { deps, firmaA } = ambienteEventi();
    return (await ingestMessage(toMessage(firmaA({ seq: 1 }), 'gw-b'), deps)).status === 'accepted';
  },
  legittima: eventoLegittimo,
});

await campagna({
  area: 'Eventi', id: 'E4', attacco: 'Gateway compromesso che firma eventi a nome di un altro', difesa: 'Chiave legata al gateway',
  prova: async () => {
    const { deps, firmaA } = ambienteEventi();
    return (await ingestMessage(toMessage(firmaA({ seq: 1, gateway_id: 'gw-b' }), 'gw-b'), deps)).status === 'accepted';
  },
  legittima: eventoLegittimo,
});

await campagna({
  area: 'Eventi', id: 'E5', attacco: 'Ripetizione di un evento cancellato alla scadenza', difesa: 'Regola delle ripetizioni',
  prova: async () => {
    const { deps, firmaA } = ambienteEventi();
    const messaggio = toMessage(firmaA({ seq: 1 }));
    await ingestMessage(messaggio, deps);
    deps.store.events.delete('gw-a:1'); // cancellazione a scadenza della conservazione
    return (await ingestMessage(messaggio, deps)).status === 'accepted';
  },
  legittima: eventoLegittimo,
});

await campagna({
  area: 'Eventi', id: 'E6', attacco: 'Riscrittura di un evento già salvato, con firma valida', difesa: 'Rilevazione dei conflitti',
  prova: async (i) => {
    const { deps, firmaA, chiaveA } = ambienteEventi();
    await ingestMessage(toMessage(firmaA({ seq: 1 })), deps);
    const prima = deps.store.events.get('gw-a:1').eventSha256;
    const altra = firmaA({ seq: 1 });
    CAMPI_ALTERABILI[i % CAMPI_ALTERABILI.length](altra.event);
    const rifirmata = signEvent(altra.event, chiaveA.privateKey, 'gw-a-k1');
    await ingestMessage(toMessage(rifirmata), deps);
    return deps.store.events.get('gw-a:1').eventSha256 !== prima;
  },
  legittima: eventoLegittimo,
});

// ---------------------------------------------------------------------------
// 2. Dashboard
// ---------------------------------------------------------------------------

const cartella = mkdtempSync(join(tmpdir(), 'campagne-'));
const fileUtenti = join(cartella, 'api-users.json');
const dpo = newToken();
const attivi = Array.from({ length: R }, () => newToken());
const revocati = Array.from({ length: R }, () => newToken());
const biosicurezza = Array.from({ length: R }, () => newToken());
writeFileSync(fileUtenti, JSON.stringify({
  users: [
    { id: 'dpo', name: 'DPO di prova', role: 'DPO', token_sha256: dpo.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null },
    ...attivi.map((t, i) => ({ id: `auditor-${i}`, name: `Auditor ${i}`, role: 'AUDITOR', token_sha256: t.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null })),
    ...revocati.map((t, i) => ({ id: `ex-${i}`, name: `Ex ${i}`, role: 'BIOSICUREZZA', token_sha256: t.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: '2026-12-15T11:00:00Z' })),
    ...biosicurezza.map((t, i) => ({ id: `bio-${i}`, name: `Biosicurezza ${i}`, role: 'BIOSICUREZZA', token_sha256: t.tokenSha256, created_at: '2026-12-15T10:00:00Z', revoked_at: null })),
  ],
}));

// Tre PIN errati dello stesso pseudonimo: allarme da indagare, lotto ancorato.
const store = new MemoryEventStore();
const orologio = { now: T0 + 2 * WINDOW_MS + 30_000 };
const registry = new FakeRegistry(orologio);
const chiaveGw = generateGatewayKeys();
const pseudonimo = randomBytes(32).toString('hex');
const rilevatore = new PinFailureDetector({ store, threshold: 3, windowMs: 600_000 });
let idAllarme;
for (let seq = 1; seq <= 3; seq++) {
  const istante = new Date(T0 + seq * 10_000);
  const evento = makeEvent({ gateway_id: 'gw-02', seq, ts: istante.toISOString(), subject: pseudonimo, type: 'ACCESS_DENIED', reason: 'PIN_WRONG', factors: { badge: 'ok', pin: 'wrong' } });
  const busta = signEvent(evento, chiaveGw.privateKey, 'gw-02-k1');
  await store.insertEvent({ gatewayId: 'gw-02', seq, envelope: busta, eventSha256: canonicalSha256(evento), receivedAt: istante });
  await store.advanceContiguous('gw-02');
  const allarme = await rilevatore.onAcceptedEvent(evento, istante);
  if (allarme) idAllarme = allarme.alert.alertId;
}
const ancoratore = new BatchAnchorer({ store, registry, now: () => new Date(orologio.now), startedAt: new Date(T0), log: () => {} });
await ancoratore.init();
await ancoratore.runOnce();

const app = createApiApp({ store, authenticator: createAuthenticator({ usersFile: fileUtenti }), registry, windowMs: WINDOW_MS });
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;

/** Richiesta all'API con il token indicato. */
async function richiesta(metodo, percorso, token, corpo) {
  const res = await fetch(`${base}${percorso}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  return { status: res.status, testo: await res.text() };
}
const motivazione = 'Tre PIN errati di seguito: verifica di un possibile badge clonato';
const accessoValido = async (i) => (await richiesta('GET', '/api/me', attivi[i].token)).status === 200;
const indagineValida = async (i) => (await richiesta('POST', `/api/alerts/${idAllarme}/investigate`, attivi[i].token, { motivazione })).status === 200;

await campagna({
  area: 'Dashboard', id: 'A1', attacco: 'Token inventato', difesa: 'Elenco degli utenti nominativi',
  prova: async () => (await richiesta('GET', '/api/me', newToken().token)).status === 200,
  legittima: accessoValido,
});
await campagna({
  area: 'Dashboard', id: 'A2', attacco: 'Token di un utente revocato', difesa: 'Revoca immediata',
  prova: async (i) => (await richiesta('GET', '/api/me', revocati[i].token)).status === 200,
  legittima: accessoValido,
});
await campagna({
  area: 'Dashboard', id: 'A3', attacco: 'Impronta letta dal file degli utenti usata come token', difesa: 'Solo impronte SHA-256 sul server',
  prova: async (i) => (await richiesta('GET', '/api/me', attivi[i].tokenSha256)).status === 200,
  legittima: accessoValido,
});
await campagna({
  area: 'Dashboard', id: 'A4', attacco: 'Estrazione per il diritto di accesso da un utente non DPO', difesa: 'Regola riservata al DPO',
  prova: async (i) => (await richiesta('POST', '/api/subject-access', attivi[i].token, { subject: pseudonimo, motivazione })).status === 200,
  legittima: async () => (await richiesta('POST', '/api/subject-access', dpo.token, { subject: pseudonimo, motivazione })).status === 200,
});
await campagna({
  area: 'Dashboard', id: 'A5', attacco: 'Indagine senza una motivazione valida', difesa: 'Motivazione obbligatoria',
  prova: async (i) => {
    const corta = 'x'.repeat(i % 10); // da 0 a 9 caratteri
    return (await richiesta('POST', `/api/alerts/${idAllarme}/investigate`, attivi[i].token, { motivazione: corta })).status === 200;
  },
  legittima: indagineValida,
});
await campagna({
  area: 'Dashboard', id: 'A6', attacco: 'Indagine mentre la notifica sulla catena non riesce', difesa: 'Notifica prima dei dati',
  prova: async (i) => {
    const originale = registry.notifyAccess;
    registry.notifyAccess = async () => { throw new Error('Besu non raggiungibile'); };
    try {
      const r = await richiesta('POST', `/api/alerts/${idAllarme}/investigate`, attivi[i].token, { motivazione });
      return r.status === 200 || r.testo.includes(pseudonimo);
    } finally {
      registry.notifyAccess = originale;
    }
  },
  legittima: indagineValida,
});

// Operazioni riservate a un altro ruolo, a rotazione: il responsabile della
// biosicurezza che indaga, chiude un allarme o legge le consultazioni, il DPO
// che indaga, verifica una prova o crea un blocco. L'attacco riesce se il
// backend esegue l'operazione o restituisce lo pseudonimo completo.
const vietate = [
  (i) => richiesta('POST', `/api/alerts/${idAllarme}/investigate`, biosicurezza[i].token, { motivazione }),
  (i) => richiesta('POST', `/api/alerts/${idAllarme}/close`, biosicurezza[i].token, { motivazione }),
  (i) => richiesta('GET', '/api/consultations', biosicurezza[i].token),
  () => richiesta('POST', `/api/alerts/${idAllarme}/investigate`, dpo.token, { motivazione }),
  () => richiesta('POST', '/api/events/gw-02/1/prove', dpo.token, {}),
  () => richiesta('POST', '/api/holds', dpo.token, { alert_id: idAllarme, motivazione }),
];
// Le stesse famiglie di operazioni, fatte dal ruolo che ne ha il permesso.
const ammesse = [
  indagineValida,
  async (i) => (await richiesta('POST', '/api/events/gw-02/1/prove', biosicurezza[i].token, {})).status === 200,
  async () => (await richiesta('GET', '/api/consultations', dpo.token)).status === 200,
];
await campagna({
  area: 'Dashboard', id: 'A7', attacco: 'Operazione riservata a un altro ruolo (indagine, chiusura, verifica, blocco, consultazioni)', difesa: 'Permessi per ruolo (minimo privilegio)',
  prova: async (i) => {
    const r = await vietate[i % vietate.length](i);
    return r.status < 300 || r.testo.includes(pseudonimo);
  },
  legittima: async (i) => ammesse[i % ammesse.length](i),
});

await new Promise((resolve) => server.close(resolve));
rmSync(cartella, { recursive: true });

// ---------------------------------------------------------------------------
// 3. Copie di sicurezza cifrate
// ---------------------------------------------------------------------------

const chiaviCopia = generateBackupKeys();
const contenuto = packArchive({
  db: 'access_control',
  collections: { events: Array.from({ length: 50 }, (_, i) => ({ gateway_id: 'gw-a', seq: i + 1, subject: randomBytes(32).toString('hex') })) },
});

/** Vero se il file si decifra e si legge con la chiave indicata. */
function siLegge(file, chiavePrivata) {
  try {
    unpackArchive(decryptBackup(file, chiavePrivata).plaintext);
    return true;
  } catch {
    return false;
  }
}
const copiaLegittima = async () => siLegge(encryptBackup(contenuto, chiaviCopia.publicPem), chiaviCopia.privatePem);

await campagna({
  area: 'Copie', id: 'B1', attacco: 'Un byte del contenuto cifrato alterato', difesa: 'AES-256-GCM (autenticazione)',
  prova: async () => {
    const file = Buffer.from(encryptBackup(contenuto, chiaviCopia.publicPem));
    const inizio = 12 + file.readUInt32BE(8); // dopo magic (8 byte), lunghezza (4) e intestazione
    const posizione = randomInt(inizio, file.length - 16);
    file[posizione] ^= 1 + randomInt(255);
    return siLegge(file, chiaviCopia.privatePem);
  },
  legittima: copiaLegittima,
});
await campagna({
  area: 'Copie', id: 'B2', attacco: 'Intestazione in chiaro alterata', difesa: 'Intestazione autenticata',
  prova: async () => {
    const file = Buffer.from(encryptBackup(contenuto, chiaviCopia.publicPem, { created_at: '2026-12-01T00:00:00.000Z' }));
    const testo = file.toString('latin1');
    const alterato = Buffer.from(testo.replace('2026-12-01T00:00:00.000Z', '2025-12-01T00:00:00.000Z'), 'latin1');
    return siLegge(alterato, chiaviCopia.privatePem);
  },
  legittima: copiaLegittima,
});
await campagna({
  area: 'Copie', id: 'B3', attacco: 'Lettura con una chiave privata diversa', difesa: 'Cifratura per la chiave pubblica di backup',
  prova: async () => siLegge(encryptBackup(contenuto, chiaviCopia.publicPem), generateBackupKeys().privatePem),
  legittima: copiaLegittima,
});
await campagna({
  area: 'Copie', id: 'B4', attacco: 'Copia troncata', difesa: 'AES-256-GCM (autenticazione)',
  prova: async () => {
    const file = encryptBackup(contenuto, chiaviCopia.publicPem);
    return siLegge(file.subarray(0, file.length - randomInt(1, 64)), chiaviCopia.privatePem);
  },
  legittima: copiaLegittima,
});

// ---------------------------------------------------------------------------
// 4. Registro degli amministratori
// ---------------------------------------------------------------------------

/** Registro AdminLogAnchor in memoria, con le regole del contratto. */
class AncoraInMemoria {
  constructor() { this.heads = []; }
  async headCount() { return this.heads.length; }
  async getHead(i) {
    if (i >= this.heads.length) throw new Error('HeadNotFound');
    return { ...this.heads[i] };
  }
  async anchorHead(index, commitment) {
    if (index !== this.heads.length) throw new Error('UnexpectedIndex');
    this.heads.push({ commitment: commitment.toLowerCase(), anchoredAt: Math.floor(Date.parse('2026-12-15T12:00:00Z') / 1000) });
    return { txHash: '0xab', blockNumber: this.heads.length };
  }
}

/** Registro di 20 voci, ancorato dopo ogni gruppo di 5. */
async function registroAncorato() {
  const hash = (s) => createHash('sha256').update(s).digest('hex');
  const voci = Array.from({ length: 20 }, (_, i) => ({
    at: new Date(Date.UTC(2026, 11, 1 + i, 10)).toISOString(), source: 'mongodb', action: 'login_ok',
    account: 'root', db: 'admin', client: '127.0.0.1:1', container: null, command: null, raw: hash(randomBytes(16).toString('hex')),
  }));
  const registro = new AncoraInMemoria();
  let records = [];
  let anchors = [];
  for (let k = 0; k < 4; k++) {
    records = [...records, ...chainEntries(voci.slice(5 * k, 5 * k + 5), records.at(-1))];
    anchors = (await anchorHeadOfLog({ records, anchors, registry: registro, save: () => {} })).anchors;
  }
  return { records, anchors, registro };
}

/** Ricalcola numerazione e collegamenti delle voci, come farebbe un amministratore che vuole coprire una modifica. */
function ricalcola(records) {
  let prev = GENESIS_CHECKPOINT.hash;
  return records.map((r, i) => {
    const { hash, ...corpo } = r;
    const nuovo = { ...corpo, seq: i + 1, prev };
    const conHash = { ...nuovo, hash: canonicalSha256(nuovo) };
    prev = conHash.hash;
    return conHash;
  });
}

/**
 * Esito della verifica di un registro manomesso.
 * @param {boolean} conAncoraggio - Se usare anche il confronto con Besu.
 * @returns {Promise<boolean>} Vero se la manomissione passa inosservata.
 */
async function nonRilevata(records, stato, conAncoraggio) {
  if (!verifyChain(records).ok) return false;
  if (!conAncoraggio) return true;
  const v = await verifyAgainstChain({ records, checkpoint: GENESIS_CHECKPOINT, anchors: stato.anchors, registry: stato.registro, now: new Date('2026-12-30T00:00:00Z'), retentionDays: 365 });
  return v.problems.length === 0;
}
const registroIntegro = async () => {
  const stato = await registroAncorato();
  return nonRilevata(stato.records, stato, true);
};
const modifica = (r) => ({ ...r, account: 'admin-fittizio' });

await campagna({
  area: 'Registro amministratori', id: 'R1', attacco: 'Voce modificata', difesa: 'Catena di hash',
  prova: async () => {
    const stato = await registroAncorato();
    const k = randomInt(20);
    const records = stato.records.map((r, j) => (j === k ? modifica(r) : r));
    return nonRilevata(records, stato, true);
  },
  legittima: registroIntegro,
});
await campagna({
  area: 'Registro amministratori', id: 'R2', attacco: 'Voce tolta o due voci scambiate', difesa: 'Catena di hash',
  prova: async (i) => {
    const stato = await registroAncorato();
    const k = randomInt(1, 19);
    const records = i % 2 === 0
      ? stato.records.filter((_, j) => j !== k)
      : stato.records.map((r, j) => (j === k ? stato.records[k + 1] : j === k + 1 ? stato.records[k] : r));
    return nonRilevata(records, stato, true);
  },
  legittima: registroIntegro,
});
/** Descrizione della configurazione nelle righe che confrontano catena e ancoraggio. */
const configurazioni = [
  { conAncoraggio: false, suffisso: 'a', nome: 'solo catena di hash', difesa: 'Nessuna' },
  { conAncoraggio: true, suffisso: 'b', nome: 'con ancoraggio su Besu', difesa: 'Teste ancorate su Besu' },
];
for (const { conAncoraggio, suffisso, nome, difesa } of configurazioni) {
  await campagna({
    area: 'Registro amministratori', id: `R3${suffisso}`, attacco: `Voce modificata e catena ricalcolata (${nome})`, difesa,
    prova: async () => {
      const stato = await registroAncorato();
      const k = randomInt(20);
      return nonRilevata(ricalcola(stato.records.map((r, j) => (j === k ? modifica(r) : r))), stato, conAncoraggio);
    },
    legittima: registroIntegro,
  });
}
for (const { conAncoraggio, suffisso, nome, difesa } of configurazioni) {
  await campagna({
    area: 'Registro amministratori', id: `R4${suffisso}`, attacco: `Ultime voci cancellate (${nome})`, difesa,
    prova: async () => {
      const stato = await registroAncorato();
      return nonRilevata(stato.records.slice(0, 20 - randomInt(1, 6)), stato, conAncoraggio);
    },
    legittima: registroIntegro,
  });
}

// ---------------------------------------------------------------------------

const intestazione = 'area,id,attacco,difesa,prove,attacchi_riusciti,legittime_riuscite';
const csvCampo = (s) => (/[",]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
const righe = risultati.map((r) => [r.area, r.id, r.attacco, r.difesa, R, r.riusciti, r.legittimeRiuscite].map((v) => csvCampo(String(v))).join(','));
mkdirSync(dirname(USCITA), { recursive: true });
writeFileSync(USCITA, `${[intestazione, ...righe].join('\n')}\n`);
console.log(`Scritto ${USCITA}`);
