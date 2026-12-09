/**
 * @file API HTTP Express per la dashboard dell'auditor.
 *
 * Espone solo gli endpoint necessari alla consultazione e verifica:
 * - GET  /api/health                          stato del servizio (pubblico, senza dati)
 * - GET  /api/overview                        riepilogo contatori, gateway e stato Besu
 * - GET  /api/events                          eventi verificati con filtri
 * - GET  /api/batches                         lotti ancorati/cancellati (mai il nonce)
 * - GET  /api/alerts                          allarmi PIN_FAILURE_BURST
 * - POST /api/alerts/:alertId/close           chiusura di un allarme aperto
 * - POST /api/events/:gatewayId/:seq/prove    verifica prova di inclusione contro Besu
 *                                             con notifica auditor (mai il nonce)
 *
 * Tutte le rotte tranne /api/health richiedono `Authorization: Bearer <token>`
 * confrontato in tempo costante contro API_AUDITOR_TOKEN.
 */

import { timingSafeEqual } from 'node:crypto';
import express from 'express';

import { buildEventProof, verifyEventProof } from './anchor/proof.js';

/** Limite massimo di righe per singola richiesta di elenco. */
const MAX_LIMIT = 200;

/**
 * Confronta due stringhe in tempo costante rispetto ai byte UTF-8.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeEqual(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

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
 * @param {string} deps.auditorToken - Token segreto dell'auditor.
 * @param {object | null} [deps.registry] - BesuAnchorRegistry o FakeAnchorRegistry.
 * @param {number | null} [deps.windowMs] - Durata delle finestre in millisecondi.
 * @param {string | null} [deps.contractAddress] - Indirizzo del contratto AuditAnchor.
 * @param {Function} [deps.log]
 * @returns {import('express').Express}
 */
export function createApiApp({
  store,
  auditorToken,
  registry = null,
  windowMs = null,
  contractAddress = null,
  log = () => {},
}) {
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
    const candidate = header.slice('Bearer '.length);
    if (!constantTimeEqual(candidate, auditorToken)) {
      res.status(401).json({ error: 'Token non valido' });
      return;
    }
    next();
  });

  app.get('/api/overview', async (_req, res, next) => {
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

  app.get('/api/events', async (req, res, next) => {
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
          subject: ev.subject ?? null,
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

  app.get('/api/batches', async (req, res, next) => {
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

  app.get('/api/alerts', async (req, res, next) => {
    try {
      const rawStatus = req.query.status;
      const status = rawStatus === 'open' || rawStatus === 'closed' ? rawStatus : 'all';
      const limit = parseLimit(req.query.limit, 50);
      const records = await store.listAlerts({ status, limit });
      const items = records.map((a) => ({
        alert_id: a.alertId,
        type: a.type,
        subject: a.subject,
        status: a.status,
        count: a.count,
        first_ts: a.firstTs,
        last_ts: a.lastTs,
        events: a.events.map((e) => ({ gateway_id: e.gatewayId, seq: e.seq, ts: e.ts })),
        created_at: a.createdAt,
        updated_at: a.updatedAt,
        closed_at: a.closedAt ?? null,
      }));
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/alerts/:alertId/close', async (req, res, next) => {
    try {
      const { alertId } = req.params;
      if (!alertId || alertId.length > 100) {
        res.status(400).json({ error: 'Identificativo allarme non valido' });
        return;
      }
      const updated = await store.closeAlert(alertId, new Date());
      if (!updated) {
        res.status(404).json({ error: 'Allarme non trovato' });
        return;
      }
      log('info', 'allarme chiuso da auditor', { alert_id: alertId });
      res.json({
        alert_id: updated.alertId,
        status: updated.status,
        closed_at: updated.closedAt,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/events/:gatewayId/:seq/prove', async (req, res, next) => {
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

      const receipt = await registry.notifyAccess(BigInt(proof.batchId), 'AUDIT_SICUREZZA', 'AUDITOR');
      checks.push({
        label: `Accesso notificato al registro on-chain (blocco ${receipt.blockNumber})`,
        ok: true,
      });

      const ok = checks.every((c) => c.ok);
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
