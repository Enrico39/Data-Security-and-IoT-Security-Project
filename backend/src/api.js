/**
 * @file API HTTP Express per la dashboard dell'auditor.
 *
 * Espone solo gli endpoint necessari alla consultazione e verifica:
 * - GET  /api/health                          stato del servizio (pubblico, senza dati)
 * - GET  /api/me                              utente collegato: identificativo, nome, ruolo e permessi
 * - POST /api/subject-access                  solo DPO: eventi di un interessato, per il diritto di accesso
 * - GET  /api/overview                        riepilogo contatori, gateway e stato Besu
 * - GET  /api/events                          eventi verificati con filtri
 * - GET  /api/batches                         lotti ancorati/cancellati (mai il nonce)
 * - GET  /api/alerts                          allarmi PIN_FAILURE_BURST
 * - POST /api/alerts/:alertId/investigate     indagine su un allarme: pseudonimo completo
 *                                             ed eventi, con motivazione e notifica on-chain
 * - POST /api/alerts/:alertId/close           chiusura motivata di un allarme aperto
 * - POST /api/events/:gatewayId/:seq/prove    verifica prova di inclusione contro Besu
 *                                             con notifica auditor (mai il nonce)
 * - GET  /api/consultations                   registro delle consultazioni
 * - GET  /api/holds                           blocchi di conservazione per indagini
 * - POST /api/holds                           sospende la cancellazione per un allarme o un periodo
 * - POST /api/holds/:holdId/release           revoca motivata di un blocco
 *
 * Tutte le rotte tranne /api/health richiedono `Authorization: Bearer <token>`.
 * Il token è personale (src/api-users.js): ogni consultazione registra chi
 * l'ha fatta e con quale ruolo, e il ruolo viene notificato anche on-chain.
 * Senza file degli utenti vale il token unico API_AUDITOR_TOKEN (ruolo AUDITOR).
 *
 * Minimo privilegio: ogni rotta richiede un permesso e ogni ruolo ha solo i
 * permessi che gli servono (PERMISSIONS). Una richiesta non ammessa riceve
 * 403 prima di leggere qualunque dato, e il rifiuto finisce nel log.
 *
 * Minimizzazione e accountability (art. 5 GDPR, registro dei trattamenti T2):
 * - gli elenchi mostrano solo uno pseudonimo abbreviato, sufficiente a
 *   distinguere a colpo d'occhio gli eventi dello stesso badge ma non a
 *   ricollegarli alla persona tramite l'elenco degli addetti;
 * - lo pseudonimo completo si ottiene solo con un'indagine su un allarme,
 *   che richiede una motivazione. Prima di restituire i dati, l'indagine è
 *   notificata sul contratto AuditAnchor (notifyAccess) per ogni lotto
 *   coinvolto: se la notifica fallisce, i dati non vengono restituiti;
 * - indagini, verifiche di prova e chiusure di allarmi sono annotate nel
 *   registro delle consultazioni (collezione `consultations`). La motivazione
 *   è testo libero e resta fuori dalla catena, che riceve solo la finalità
 *   codificata e il ruolo.
 */

import { randomUUID } from 'node:crypto';
import express from 'express';

import { buildEventProof, verifyEventProof } from './anchor/proof.js';
import { createAuthenticator } from './api-users.js';

/** Limite massimo di righe per singola richiesta di elenco. */
const MAX_LIMIT = 200;

/** Finalità registrata sul contratto: è l'unica ammessa da deploy-audit-anchor.ts. */
const PURPOSE = 'AUDIT_SICUREZZA';

/**
 * Finalità del diritto di accesso dell'interessato (art. 15 GDPR). È distinta
 * da AUDIT_SICUREZZA, così sulla catena si vede per quale motivo i dati sono
 * stati consultati; va ammessa sul contratto con setPurpose
 * (blockchain/scripts/allow-purpose.ts).
 */
const ACCESS_PURPOSE = 'DIRITTO_ACCESSO';

/**
 * Permessi di ciascun ruolo della dashboard (minimo privilegio).
 *
 * - read: elenchi pseudonimizzati (riepilogo, eventi, lotti, allarmi, blocchi);
 * - investigate: indagine e chiusura degli allarmi, che l'informativa
 *   assegna all'auditor della sicurezza;
 * - prove: verifica della prova di un evento contro Besu;
 * - hold_create, hold_release: creazione e revoca dei blocchi di conservazione;
 * - consultations: registro delle consultazioni;
 * - subject_access: estrazione per il diritto di accesso (art. 15 GDPR).
 *
 * Il responsabile della biosicurezza ricostruisce le esposizioni (verifica
 * delle prove, blocchi) ma non indaga sugli allarmi. Il DPO non indaga e non
 * verifica prove, per non decidere sui trattamenti che sorveglia
 * (art. 38, par. 6 GDPR); risponde al diritto di accesso, vede il registro
 * delle consultazioni e può revocare un blocco, perché vigila sulla
 * cancellazione a scadenza.
 */
export const PERMISSIONS = Object.freeze({
  AUDITOR: Object.freeze(['read', 'investigate', 'prove', 'hold_create', 'hold_release', 'consultations']),
  BIOSICUREZZA: Object.freeze(['read', 'prove', 'hold_create', 'hold_release']),
  DPO: Object.freeze(['read', 'hold_release', 'consultations', 'subject_access']),
});

/**
 * Permessi di un ruolo; un ruolo sconosciuto non ha permessi.
 * @param {string} role
 * @returns {readonly string[]}
 */
export function permissionsOf(role) {
  return Object.hasOwn(PERMISSIONS, role) ? PERMISSIONS[role] : [];
}

/** Lunghezza minima e massima della motivazione di indagini e chiusure. */
const NOTE_MIN = 10;
const NOTE_MAX = 500;

/**
 * Abbreviazione dello pseudonimo per gli elenchi: primi 8 e ultimi 4
 * caratteri esadecimali.
 * @param {string | undefined} subject
 * @returns {string | null}
 */
export function pseudonymHint(subject) {
  if (typeof subject !== 'string' || subject.length < 12) return null;
  return `${subject.slice(0, 8)}…${subject.slice(-4)}`;
}

/**
 * Legge la motivazione dal corpo della richiesta.
 * @param {unknown} body
 * @returns {string | null} Motivazione ripulita, o null se assente o fuori dai limiti.
 */
function readNote(body) {
  const raw = body && typeof body === 'object' ? body.motivazione : undefined;
  if (typeof raw !== 'string') return null;
  // Si tolgono i caratteri di controllo, tranne gli a capo.
  const note = raw.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  return note.length >= NOTE_MIN && note.length <= NOTE_MAX ? note : null;
}

/** Durata massima di un blocco per periodo: poco più dei 12 mesi di conservazione. */
const MAX_HOLD_MS = 400 * 24 * 3600 * 1000;

/**
 * Rappresentazione JSON di un blocco di conservazione.
 * @param {object} h
 * @param {number} windowMs
 */
function holdJson(h, windowMs) {
  return {
    hold_id: h.holdId,
    status: h.status,
    note: h.note,
    alert_id: h.alertId ?? null,
    from: new Date(h.fromWindow * windowMs).toISOString(),
    to: new Date((h.toWindow + 1) * windowMs).toISOString(),
    created_at: h.createdAt,
    released_at: h.releasedAt ?? null,
    release_note: h.releaseNote ?? null,
  };
}

/** Messaggio d'errore per una motivazione mancante o non valida. */
const NOTE_ERROR = `Motivazione obbligatoria (da ${NOTE_MIN} a ${NOTE_MAX} caratteri)`;

/**
 * Analizza il parametro `limit` della query string, restando in [1, MAX_LIMIT].
 * @param {unknown} raw
 * @param {number} [fallback]
 * @returns {number}
 */
function parseLimit(raw, fallback = 50) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) return fallback;
  return Math.min(n, MAX_LIMIT);
}

/**
 * Crea l'applicazione Express della dashboard auditor.
 * @param {object} deps
 * @param {object} deps.store - MongoEventStore o MemoryEventStore.
 * @param {string} [deps.auditorToken] - Token unico dell'auditor, usato se non si passa `authenticator`.
 * @param {{ authenticate(token: string): object|null }} [deps.authenticator] - Autenticazione dei token personali.
 * @param {object | null} [deps.registry] - BesuAnchorRegistry o FakeAnchorRegistry.
 * @param {number | null} [deps.windowMs] - Durata delle finestre in millisecondi.
 * @param {string | null} [deps.contractAddress] - Indirizzo del contratto AuditAnchor.
 * @param {Function} [deps.log]
 * @returns {import('express').Express}
 */
export function createApiApp({
  store,
  auditorToken = null,
  authenticator = null,
  registry = null,
  windowMs = null,
  contractAddress = null,
  log = () => {},
}) {
  // Senza autenticatore esplicito si usa il solo token unico (file degli
  // utenti inesistente).
  const auth = authenticator ?? createAuthenticator({ usersFile: null, legacyToken: auditorToken });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4kb' }));

  // Intestazioni di sicurezza di base su tutte le risposte API.
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      anchor_enabled: Boolean(registry && windowMs),
    });
  });

  // Autenticazione Bearer obbligatoria su tutte le altre rotte /api/*.
  app.use('/api', (req, res, next) => {
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Autenticazione richiesta' });
      return;
    }
    let actor;
    try {
      actor = auth.authenticate(header.slice('Bearer '.length));
    } catch (err) {
      // File degli utenti illeggibile o non valido: si rifiuta tutti.
      log('error', 'elenco degli utenti della dashboard non valido', { error: err.message });
      res.status(503).json({ error: 'Configurazione degli utenti non valida' });
      return;
    }
    if (!actor) {
      res.status(401).json({ error: 'Token non valido' });
      return;
    }
    res.locals.actor = actor;
    next();
  });

  /**
   * Middleware che ammette la richiesta solo se il ruolo ha il permesso.
   * @param {string} permission
   */
  const allow = (permission) => (req, res, next) => {
    const { id, role } = res.locals.actor;
    if (permissionsOf(role).includes(permission)) {
      next();
      return;
    }
    log('warn', 'operazione non consentita al ruolo', { user: id, role, permission, method: req.method, path: req.path });
    res.status(403).json({ error: `Operazione non consentita al ruolo ${role}` });
  };

  app.get('/api/me', (_req, res) => {
    const { id, name, role } = res.locals.actor;
    res.json({ id, name, role, permissions: permissionsOf(role) });
  });

  app.get('/api/overview', allow('read'), async (_req, res, next) => {
    try {
      const [stats, gateways] = await Promise.all([store.getStats(), store.listGateways()]);
      res.json({
        stats,
        gateways,
        anchor: {
          enabled: Boolean(registry && windowMs),
          contract_address: contractAddress,
          window_seconds: windowMs ? Math.round(windowMs / 1000) : null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/events', allow('read'), async (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit, 50);
      const gatewayId = typeof req.query.gateway_id === 'string' && req.query.gateway_id ? req.query.gateway_id : undefined;
      const type = typeof req.query.type === 'string' && req.query.type ? req.query.type : undefined;
      const records = await store.listEvents({ limit, gatewayId, type });
      const items = records.map((r) => {
        const ev = r.envelope.event;
        return {
          gateway_id: r.gatewayId,
          seq: r.seq,
          type: ev.type,
          reason: ev.reason ?? null,
          factors: ev.factors ?? null,
          policy_version: ev.policy_version ?? null,
          subject_hint: pseudonymHint(ev.subject),
          online: ev.online,
          ts: ev.ts,
          received_at: r.receivedAt,
          batch_id: r.batchId,
          anchored_at: r.anchoredAt,
          kid: r.envelope.sig?.kid ?? null,
        };
      });
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/batches', allow('read'), async (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit, 50);
      const onlyWithEvents = req.query.only_with_events === 'true' || req.query.only_with_events === '1';
      const records = await store.listBatches({ limit, onlyWithEvents });
      // Il nonce non esce mai dal database: qui si espongono solo metadati e commitment.
      const items = records.map((b) => ({
        batch_id: b.batchId,
        window_id: b.windowId,
        event_count: b.eventCount,
        commitment: b.commitment,
        status: b.status,
        tx_hash: b.txHash,
        block_number: b.blockNumber,
        anchored_at: b.anchoredAt,
        erased_at: b.erasedAt ?? null,
      }));
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/alerts', allow('read'), async (req, res, next) => {
    try {
      const rawStatus = req.query.status;
      const status = rawStatus === 'open' || rawStatus === 'closed' ? rawStatus : 'all';
      const limit = parseLimit(req.query.limit, 50);
      const records = await store.listAlerts({ status, limit });
      const items = records.map((a) => ({
        alert_id: a.alertId,
        type: a.type,
        subject_hint: pseudonymHint(a.subject),
        status: a.status,
        count: a.count,
        first_ts: a.firstTs,
        last_ts: a.lastTs,
        events: a.events.map((e) => ({ gateway_id: e.gatewayId, seq: e.seq, ts: e.ts })),
        created_at: a.createdAt,
        updated_at: a.updatedAt,
        closed_at: a.closedAt ?? null,
        close_note: a.closeNote ?? null,
      }));
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/alerts/:alertId/investigate', allow('investigate'), async (req, res, next) => {
    try {
      const { alertId } = req.params;
      const note = readNote(req.body);
      if (!note) {
        res.status(400).json({ error: NOTE_ERROR });
        return;
      }
      const alert = await store.getAlert(alertId);
      if (!alert) {
        res.status(404).json({ error: 'Allarme non trovato' });
        return;
      }

      // Eventi dell'allarme ancora conservati (gli scaduti sono già cancellati).
      const records = (await Promise.all(alert.events.map((e) => store.findEvent(e.gatewayId, e.seq))))
        .filter(Boolean);
      const batches = [...new Set(records.map((r) => r.batchId).filter((b) => b !== null && b !== undefined))]
        .sort((a, b) => a - b);

      // La consultazione si notifica sulla catena PRIMA di restituire i dati:
      // se una notifica fallisce, l'errore interrompe la richiesta.
      const accessBlocks = [];
      if (registry) {
        for (const batchId of batches) {
          const receipt = await registry.notifyAccess(BigInt(batchId), PURPOSE, res.locals.actor.role);
          accessBlocks.push(receipt.blockNumber);
        }
      }
      await store.logConsultation({
        at: new Date(),
        action: 'investigate_alert',
        purpose: PURPOSE,
        role: res.locals.actor.role,
        actorId: res.locals.actor.id,
        note,
        alertId,
        batches,
        accessBlocks,
      });
      log('info', 'indagine su allarme', { alert_id: alertId, batches, access_blocks: accessBlocks });

      res.json({
        alert_id: alert.alertId,
        subject: alert.subject,
        status: alert.status,
        events: records.map((r) => ({
          gateway_id: r.gatewayId,
          seq: r.seq,
          ts: r.envelope.event.ts,
          type: r.envelope.event.type,
          reason: r.envelope.event.reason ?? null,
          factors: r.envelope.event.factors ?? null,
          online: r.envelope.event.online,
          batch_id: r.batchId ?? null,
        })),
        // Eventi ricevuti ma non ancora ancorati: la loro consultazione resta
        // nel registro locale, ma non può essere notificata su un lotto.
        unanchored_events: records.filter((r) => r.batchId === null || r.batchId === undefined).length,
        expired_events: alert.events.length - records.length,
        batches,
        access_blocks: accessBlocks,
        notified_on_chain: Boolean(registry),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/alerts/:alertId/close', allow('investigate'), async (req, res, next) => {
    try {
      const { alertId } = req.params;
      const note = readNote(req.body);
      if (!note) {
        res.status(400).json({ error: NOTE_ERROR });
        return;
      }
      const existing = await store.getAlert(alertId);
      if (!existing) {
        res.status(404).json({ error: 'Allarme non trovato' });
        return;
      }
      const updated = await store.closeAlert(alertId, new Date(), note);
      if (!updated) {
        res.status(409).json({ error: 'Allarme già chiuso' });
        return;
      }
      await store.logConsultation({
        at: updated.closedAt,
        action: 'close_alert',
        purpose: PURPOSE,
        role: res.locals.actor.role,
        actorId: res.locals.actor.id,
        note,
        alertId,
        batches: [],
        accessBlocks: [],
      });
      log('info', 'allarme chiuso', { alert_id: alertId, actor: res.locals.actor.id });
      res.json({
        alert_id: updated.alertId,
        status: updated.status,
        closed_at: updated.closedAt,
        close_note: updated.closeNote,
      });
    } catch (err) {
      next(err);
    }
  });

  // Blocchi di conservazione (art. 17, par. 3, lett. e, GDPR): sospendono la
  // cancellazione a scadenza dei lotti e degli allarmi di un intervallo,
  // finché un'indagine su un incidente è in corso. Richiedono l'ancoraggio,
  // perché la cancellazione lavora per finestre.
  app.get('/api/holds', allow('read'), async (req, res, next) => {
    try {
      if (!windowMs) {
        res.json({ items: [] });
        return;
      }
      const status = ['active', 'released', 'all'].includes(req.query.status) ? req.query.status : 'all';
      const holds = await store.listHolds({ status });
      res.json({ items: holds.map((h) => holdJson(h, windowMs)) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/holds', allow('hold_create'), async (req, res, next) => {
    try {
      if (!windowMs) {
        res.status(503).json({ error: 'Ancoraggio disattivato: i blocchi richiedono le finestre dei lotti' });
        return;
      }
      const note = readNote(req.body);
      if (!note) {
        res.status(400).json({ error: NOTE_ERROR });
        return;
      }
      const body = req.body ?? {};
      let fromMs;
      let toMs;
      let alertId = null;
      if (typeof body.alert_id === 'string' && body.alert_id !== '') {
        // Blocco per un allarme: le finestre in cui sono stati ricevuti i suoi eventi.
        const alert = await store.getAlert(body.alert_id);
        if (!alert) {
          res.status(404).json({ error: 'Allarme non trovato' });
          return;
        }
        const records = (await Promise.all(alert.events.map((e) => store.findEvent(e.gatewayId, e.seq))))
          .filter(Boolean);
        if (records.length === 0) {
          res.status(409).json({ error: 'Gli eventi dell\'allarme sono già stati cancellati' });
          return;
        }
        const times = records.map((r) => new Date(r.receivedAt).getTime());
        fromMs = Math.min(...times);
        toMs = Math.max(...times) + 1;
        alertId = alert.alertId;
      } else {
        // Blocco per un periodo, per esempio fra due inventari degli agenti.
        fromMs = Date.parse(body.from);
        toMs = Date.parse(body.to);
        if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
          res.status(400).json({ error: 'Indicare alert_id oppure un periodo valido (from < to)' });
          return;
        }
        if (toMs - fromMs > MAX_HOLD_MS) {
          res.status(400).json({ error: 'Periodo troppo lungo: al massimo 400 giorni' });
          return;
        }
      }
      const hold = {
        holdId: randomUUID(),
        status: 'active',
        note,
        alertId,
        fromWindow: Math.floor(fromMs / windowMs),
        toWindow: Math.floor((toMs - 1) / windowMs),
        createdAt: new Date(),
        releasedAt: null,
        releaseNote: null,
      };
      await store.insertHold(hold);
      await store.logConsultation({
        at: hold.createdAt,
        action: 'create_hold',
        purpose: PURPOSE,
        role: res.locals.actor.role,
        actorId: res.locals.actor.id,
        note,
        alertId,
        holdId: hold.holdId,
        batches: [],
        accessBlocks: [],
      });
      log('info', 'cancellazione sospesa per indagine', {
        hold_id: hold.holdId,
        from_window: hold.fromWindow,
        to_window: hold.toWindow,
      });
      res.status(201).json(holdJson(hold, windowMs));
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/holds/:holdId/release', allow('hold_release'), async (req, res, next) => {
    try {
      if (!windowMs) {
        res.status(503).json({ error: 'Ancoraggio disattivato' });
        return;
      }
      const { holdId } = req.params;
      const note = readNote(req.body);
      if (!note) {
        res.status(400).json({ error: NOTE_ERROR });
        return;
      }
      if (!(await store.getHold(holdId))) {
        res.status(404).json({ error: 'Blocco non trovato' });
        return;
      }
      const released = await store.releaseHold(holdId, new Date(), note);
      if (!released) {
        res.status(409).json({ error: 'Blocco già revocato' });
        return;
      }
      await store.logConsultation({
        at: released.releasedAt,
        action: 'release_hold',
        purpose: PURPOSE,
        role: res.locals.actor.role,
        actorId: res.locals.actor.id,
        note,
        alertId: released.alertId,
        holdId,
        batches: [],
        accessBlocks: [],
      });
      log('info', 'blocco di conservazione revocato', { hold_id: holdId });
      res.json(holdJson(released, windowMs));
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/consultations', allow('consultations'), async (req, res, next) => {
    try {
      const limit = parseLimit(req.query.limit, 50);
      const records = await store.listConsultations({ limit });
      res.json({
        items: records.map((c) => ({
          at: c.at,
          action: c.action,
          purpose: c.purpose,
          role: c.role,
          actor_id: c.actorId ?? null,
          note: c.note,
          alert_id: c.alertId,
          hold_id: c.holdId ?? null,
          subject_hint: c.subjectHint ?? null,
          gateway_id: c.gatewayId,
          seq: c.seq,
          batches: c.batches,
          access_blocks: c.accessBlocks,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Diritto di accesso (art. 15 GDPR): il DPO estrae tutti gli eventi
  // conservati di un addetto, a partire dal suo pseudonimo, per consegnarli
  // all'interessato. È l'unica operazione riservata a un ruolo.
  app.post('/api/subject-access', allow('subject_access'), async (req, res, next) => {
    try {
      const note = readNote(req.body);
      if (!note) {
        res.status(400).json({ error: NOTE_ERROR });
        return;
      }
      const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim().toLowerCase() : '';
      if (!/^[0-9a-f]{64}$/.test(subject)) {
        res.status(400).json({ error: 'Pseudonimo non valido: servono 64 caratteri esadecimali' });
        return;
      }

      const records = await store.eventsBySubject(subject);
      const batches = [...new Set(records.map((r) => r.batchId).filter((b) => b !== null && b !== undefined))]
        .sort((a, b) => a - b);

      // Come per le indagini, la consultazione si notifica sulla catena prima
      // di restituire i dati, con la finalità del diritto di accesso.
      const accessBlocks = [];
      if (registry && batches.length > 0) {
        if (!(await registry.isPurposeAllowed(ACCESS_PURPOSE))) {
          res.status(503).json({
            error: `La finalità ${ACCESS_PURPOSE} non è ammessa sul contratto: va abilitata con blockchain/scripts/allow-purpose.ts`,
          });
          return;
        }
        for (const batchId of batches) {
          const receipt = await registry.notifyAccess(BigInt(batchId), ACCESS_PURPOSE, res.locals.actor.role);
          accessBlocks.push(receipt.blockNumber);
        }
      }
      await store.logConsultation({
        at: new Date(),
        action: 'subject_access',
        purpose: ACCESS_PURPOSE,
        role: res.locals.actor.role,
        actorId: res.locals.actor.id,
        note,
        subjectHint: pseudonymHint(subject),
        batches,
        accessBlocks,
      });
      log('info', 'estrazione per diritto di accesso', {
        subject_hint: pseudonymHint(subject), events: records.length, batches, access_blocks: accessBlocks,
      });

      res.json({
        generated_at: new Date().toISOString(),
        subject,
        notice: 'Eventi di accesso al laboratorio registrati con il tuo pseudonimo e ancora conservati. '
          + 'Gli eventi si cancellano automaticamente 12 mesi dopo la ricezione.',
        events: records.map((r) => ({
          ts: r.envelope.event.ts,
          gateway_id: r.gatewayId,
          type: r.envelope.event.type,
          reason: r.envelope.event.reason ?? null,
          factors: r.envelope.event.factors ?? null,
          online: r.envelope.event.online,
          batch_id: r.batchId ?? null,
        })),
        batches,
        access_blocks: accessBlocks,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/events/:gatewayId/:seq/prove', allow('prove'), async (req, res, next) => {
    try {
      if (!registry || !windowMs) {
        res.status(503).json({ error: 'Ancoraggio su Besu non attivo' });
        return;
      }
      const { gatewayId } = req.params;
      const seq = Number(req.params.seq);
      if (!gatewayId || !Number.isSafeInteger(seq) || seq < 1) {
        res.status(400).json({ error: 'Parametri gateway_id o seq non validi' });
        return;
      }
      const tamperCheck = req.body?.tamper !== false;

      let proof;
      try {
        proof = await buildEventProof(store, windowMs, gatewayId, seq);
      } catch (err) {
        res.status(404).json({ error: err.message });
        return;
      }

      const checks = [];
      const local = verifyEventProof(proof);
      checks.push({
        label: 'Prova di inclusione verificata (foglia → radice → commitment)',
        ok: local.ok,
      });

      const onChain = await registry.getBatch(BigInt(proof.batchId));
      const commitmentMatches = onChain.commitment.toLowerCase() === local.commitment;
      checks.push({
        label: 'Commitment uguale a quello registrato su Besu',
        ok: commitmentMatches,
      });
      checks.push({
        label: `Stato lotto sul registro: ${onChain.status === 'active' ? 'attivo' : onChain.status}`,
        ok: onChain.status === 'active',
      });

      if (tamperCheck) {
        const altered = structuredClone(proof);
        altered.envelope.event.type = proof.envelope.event.type === 'ACCESS_GRANTED' ? 'ACCESS_DENIED' : 'ACCESS_GRANTED';
        const tampered = verifyEventProof(altered);
        checks.push({
          label: `Evento alterato (type → ${altered.envelope.event.type}) respinto dalla verifica`,
          ok: !tampered.ok,
        });
      }

      const receipt = await registry.notifyAccess(BigInt(proof.batchId), PURPOSE, res.locals.actor.role);
      checks.push({
        label: `Accesso notificato al registro on-chain (blocco ${receipt.blockNumber})`,
        ok: true,
      });

      const ok = checks.every((c) => c.ok);
      await store.logConsultation({
        at: new Date(),
        action: 'prove_event',
        purpose: PURPOSE,
        role: res.locals.actor.role,
        actorId: res.locals.actor.id,
        gatewayId,
        seq,
        batches: [proof.batchId],
        accessBlocks: [receipt.blockNumber],
      });
      log('info', 'prova di inclusione verificata via API', {
        gateway_id: gatewayId,
        seq,
        batch_id: proof.batchId,
        ok,
        access_block: receipt.blockNumber,
      });

      // Il nonce non viene mai restituito nella risposta HTTP.
      res.json({
        ok,
        gateway_id: gatewayId,
        seq,
        batch_id: proof.batchId,
        window_id: proof.windowId,
        leaf_index: proof.leafIndex,
        event_count: proof.eventCount,
        proof_hashes_count: proof.path.length,
        commitment: proof.commitment,
        access_block: receipt.blockNumber,
        checks,
      });
    } catch (err) {
      next(err);
    }
  });

  app.use((err, _req, res, _next) => {
    log('error', 'errore API HTTP', { error: err.message });
    res.status(500).json({ error: 'Errore interno del server' });
  });

  return app;
}
