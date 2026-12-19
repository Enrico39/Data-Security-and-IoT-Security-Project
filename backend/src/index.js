/**
 * @file Avvio del backend: collega broker MQTT, verifica e archivio.
 *
 * Il backend si iscrive al topic degli eventi di tutti i gateway, elabora ogni
 * messaggio con ingest.js e pubblica la conferma `acked_up_to` sul topic di
 * conferma del gateway (docs/event-schema.md §5.1). I messaggi sono elaborati
 * uno alla volta, nell'ordine di arrivo, così il calcolo del progressivo
 * confermabile non subisce interferenze.
 *
 * Se in .env è presente ANCHOR_ADDRESS, il backend forma anche i lotti di
 * eventi per finestre temporali e ne registra i commitment sul contratto
 * AuditAnchor della rete Besu (src/anchor/anchorer.js, event-schema.md §8).
 * Se è presente anche RETENTION_SECONDS, cancella i lotti scaduti e lo
 * dichiara nel registro (src/anchor/retention.js, §8.4).
 *
 * Ogni evento accettato passa anche al rilevatore di PIN errati ripetuti
 * (src/alerts.js), che crea o estende un allarme nella collezione `alerts`.
 *
 * Se esiste la chiave di firma delle policy, il backend pubblica e rinnova
 * le policy dei gateway che hanno un file in infra/policy/gateways/
 * (src/policy-renewer.js, event-schema.md §6).
 *
 * Avvio: `npm start` dalla cartella backend/, con Mosquitto, MongoDB e, se
 * l'ancoraggio è attivo, Besu in funzione.
 */

import { readFileSync } from 'node:fs';
import mqtt from 'mqtt';

import { PinFailureDetector } from './alerts.js';
import { createApiApp } from './api.js';
import { createAuthenticator } from './api-users.js';
import { BatchAnchorer } from './anchor/anchorer.js';
import { BesuAnchorRegistry } from './anchor/registry.js';
import { RetentionManager } from './anchor/retention.js';
import { loadConfig } from './config.js';
import { ingestMessage } from './ingest.js';
import { PolicyRenewer } from './policy-renewer.js';
import { loadGatewayKeys } from './signature.js';
import { MongoEventStore } from './store/mongo-store.js';

/** Topic a cui il backend si iscrive: eventi di qualunque gateway. */
const EVENTS_SUBSCRIPTION = 'ac/v1/+/events';

/** Intervallo fra due controlli delle finestre da ancorare. */
const ANCHOR_INTERVAL_MS = 15_000;

/** Intervallo fra due controlli dei file di policy (modifiche e rinnovi). */
const POLICY_CHECK_MS = 10_000;

/**
 * Scrive una riga di log in formato JSON.
 * I log contengono identificativi tecnici ed esiti, mai lo pseudonimo
 * dell'operatore né altri dati dell'evento.
 * @param {string} level - info, warn o error.
 * @param {string} msg - Descrizione breve.
 * @param {object} [fields] - Campi aggiuntivi.
 */
function log(level, msg, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }));
}

/**
 * Pubblica la conferma per un gateway come messaggio retained, così un
 * gateway che si riconnette la riceve subito.
 * @param {import('mqtt').MqttClient} client
 * @param {string} gatewayId
 * @param {number} ackedUpTo
 * @returns {Promise<void>}
 */
async function publishAck(client, gatewayId, ackedUpTo) {
  await client.publishAsync(
    `ac/v1/${gatewayId}/ack`,
    JSON.stringify({ acked_up_to: ackedUpTo }),
    { qos: 1, retain: true },
  );
}

/**
 * Avvia il backend e resta in attesa dei messaggi.
 * @returns {Promise<void>}
 */
async function main() {
  const config = loadConfig(process.env);
  const keys = loadGatewayKeys(config.gatewayKeysFile);
  const { store, client: mongoClient } = await MongoEventStore.connect(config.mongo.uri, config.mongo.dbName);
  log('info', 'connesso a MongoDB', { db: config.mongo.dbName, gateway_keys: keys.size });
  const pinDetector = new PinFailureDetector({ store, ...config.pinAlert });
  log('info', 'allarme PIN errati attivo', {
    threshold: config.pinAlert.threshold,
    window_seconds: config.pinAlert.windowMs / 1000,
  });

  // Ancoraggio e cancellazione dei lotti: un giro subito e poi a intervalli
  // regolari. Nello stesso giro la cancellazione segue l'ancoraggio, così le
  // due attività non lavorano mai contemporaneamente.
  let anchorTimer = null;
  let anchorRun = Promise.resolve();
  let registry = null;
  let windowMs = null;
  if (config.anchor) {
    registry = new BesuAnchorRegistry(config.anchor);
    if (!(await registry.isPublisher())) {
      throw new Error(`l'account ${registry.publisherAddress} non ha PUBLISHER_ROLE sul contratto ${config.anchor.address}`);
    }
    const anchorer = new BatchAnchorer({ store, registry, log });
    const windowSeconds = await anchorer.init();
    windowMs = anchorer.windowMs;
    log('info', 'ancoraggio attivo', {
      contract: config.anchor.address,
      publisher: registry.publisherAddress,
      window_seconds: windowSeconds,
    });

    let retention = null;
    if (config.retentionMs) {
      retention = new RetentionManager({
        store, registry, windowMs: anchorer.windowMs, retentionMs: config.retentionMs, log,
      });
      log('info', 'cancellazione a scadenza attiva', { retention_seconds: config.retentionMs / 1000 });
    } else {
      log('warn', 'cancellazione a scadenza disattivata: RETENTION_SECONDS assente in .env');
    }

    let busy = false;
    const tick = () => {
      if (busy) return;
      busy = true;
      anchorRun = (async () => {
        await anchorer.runOnce();
        if (retention) await retention.runOnce();
      })().finally(() => { busy = false; });
    };
    tick();
    anchorTimer = setInterval(tick, ANCHOR_INTERVAL_MS);
  } else {
    log('warn', 'ancoraggio disattivato: ANCHOR_ADDRESS assente in .env');
  }

  const mqttOptions = {
    username: config.mqtt.username,
    password: config.mqtt.password,
    clientId: 'ac-backend',
    protocolVersion: 5,
    // Sessione persistente: se il backend è spento, il broker conserva i
    // messaggi QoS 1 e li consegna alla riconnessione.
    clean: false,
    properties: { sessionExpiryInterval: 7 * 24 * 3600 },
  };
  if (config.mqtt.tls) {
    mqttOptions.ca = readFileSync(config.mqtt.tls.caPath);
    mqttOptions.cert = readFileSync(config.mqtt.tls.certPath);
    mqttOptions.key = readFileSync(config.mqtt.tls.keyPath);
    mqttOptions.rejectUnauthorized = true;
    mqttOptions.minVersion = 'TLSv1.3';
  }
  const client = await mqtt.connectAsync(config.mqtt.url, mqttOptions);
  await client.subscribeAsync(EVENTS_SUBSCRIPTION, { qos: 1 });
  log('info', 'connesso al broker MQTT', { subscription: EVENTS_SUBSCRIPTION });

  // Coda di elaborazione: ogni messaggio attende la fine del precedente.
  let queue = Promise.resolve();
  client.on('message', (topic, payload) => {
    queue = queue.then(async () => {
      try {
        const result = await ingestMessage({ topic, payload }, {
          keys,
          store,
          maxClockSkewMs: config.maxClockSkewMs,
        });
        const level = { accepted: 'info', duplicate: 'info', rejected: 'warn', conflict: 'error' }[result.status];
        log(level, result.reason, {
          status: result.status,
          gateway_id: result.gatewayId,
          seq: result.seq,
          acked_up_to: result.ackedUpTo,
          gap: result.gap,
        });
        if (result.ackedUpTo !== undefined) await publishAck(client, result.gatewayId, result.ackedUpTo);
        if (result.status === 'accepted') {
          const alarm = await pinDetector.onAcceptedEvent(result.event, result.receivedAt);
          // Nel log non compare lo pseudonimo: chi indaga lo legge
          // dalla collezione alerts.
          if (alarm) {
            log('warn', alarm.created ? 'ALLARME: PIN errati ripetuti sullo stesso badge' : 'allarme PIN errati esteso', {
              alert_id: alarm.alert.alertId,
              attempts: alarm.alert.count,
              gateways: [...new Set(alarm.alert.events.map((e) => e.gatewayId))],
              first_ts: alarm.alert.firstTs,
              last_ts: alarm.alert.lastTs,
            });
          }
        }
      } catch (err) {
        log('error', 'errore durante l\'elaborazione', { topic, error: err.message });
      }
    });
  });

  client.on('error', (err) => log('error', 'errore MQTT', { error: err.message }));

  // Policy dei gateway: pubblicate subito e poi controllate ogni 10 secondi.
  let policyTimer = null;
  let policyRun = Promise.resolve();
  if (config.policy) {
    const renewer = new PolicyRenewer({
      dir: config.policy.dir,
      privateKeyPem: readFileSync(config.policy.keyPath),
      kid: config.policy.kid,
      validityMs: config.policy.validityMs,
      renewMs: config.policy.renewMs,
      publish: (gatewayId, envelope) => client.publishAsync(
        `ac/v1/${gatewayId}/policy`,
        JSON.stringify(envelope),
        { qos: 1, retain: true },
      ),
      log,
    });
    log('info', 'policy gestite dal backend', {
      gateways: renewer.gateways(),
      valid_hours: config.policy.validityMs / 3_600_000,
      renew_hours: config.policy.renewMs / 3_600_000,
    });
    let policyBusy = false;
    const policyTick = () => {
      if (policyBusy) return;
      policyBusy = true;
      policyRun = renewer.runOnce()
        .catch((err) => log('error', 'errore nella gestione delle policy', { error: err.message }))
        .finally(() => { policyBusy = false; });
    };
    policyTick();
    policyTimer = setInterval(policyTick, POLICY_CHECK_MS);
  } else {
    log('warn', 'policy gestite dal backend disattivate: manca la chiave di firma (scripts/setup-policy-key.sh)');
  }

  let httpServer = null;
  if (config.api) {
    const authenticator = createAuthenticator({
      usersFile: config.api.usersFile,
      legacyToken: config.api.auditorToken,
    });
    const app = createApiApp({
      store,
      authenticator,
      registry,
      windowMs,
      contractAddress: config.anchor?.address ?? null,
      log,
    });
    await new Promise((resolve, reject) => {
      const server = app.listen(config.api.port, config.api.host, () => {
        httpServer = server;
        resolve();
      });
      server.on('error', reject);
    });
    log('info', 'API HTTP auditor attiva', {
      url: `http://${config.api.host}:${config.api.port}`,
      // users: token personali dal file degli utenti; token: token unico del .env.
      auth: authenticator.mode(),
    });
  } else {
    log('warn', 'API HTTP disattivata: nessun utente (npm run api-user) e API_AUDITOR_TOKEN assente in .env');
  }

  /** Chiude le connessioni in modo ordinato. */
  const shutdown = async () => {
    log('info', 'arresto in corso');
    clearInterval(anchorTimer);
    clearInterval(policyTimer);
    if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
    await anchorRun;
    await policyRun;
    await queue;
    await client.endAsync();
    await mongoClient.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  log('error', 'avvio non riuscito', { error: err.message });
  process.exit(1);
});
