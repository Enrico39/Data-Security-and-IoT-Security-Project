/**
 * @file Lettura e controllo della configurazione dalle variabili d'ambiente.
 *
 * Le variabili arrivano dal file .env (escluso da Git) tramite l'opzione
 * `--env-file` di Node.js. Se manca un valore obbligatorio il backend si
 * rifiuta di partire: nessun valore predefinito per credenziali o indirizzi,
 * per non avviare per errore un servizio configurato male.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Variabili obbligatorie. */
const REQUIRED = [
  'MONGO_APP_DB',
  'MONGO_APP_USER',
  'MONGO_APP_PASSWORD',
  'MQTT_URL',
  'MQTT_BACKEND_USER',
  'MQTT_BACKEND_PASSWORD',
];

/**
 * Configurazione del backend.
 * @typedef {object} BackendConfig
 * @property {{ uri: string, dbName: string }} mongo
 * @property {{ url: string, username: string, password: string }} mqtt
 * @property {string} gatewayKeysFile - Percorso del registro delle chiavi dei gateway.
 * @property {number} maxClockSkewMs - Anticipo massimo ammesso per l'istante di un evento.
 * @property {{ rpcUrl: string, publisherKey: string, address: string } | null} anchor
 *   Collegamento al contratto AuditAnchor; null se l'ancoraggio è disattivato.
 * @property {number|null} retentionMs - Periodo di conservazione degli eventi;
 *   null se la cancellazione a scadenza è disattivata.
 * @property {{ threshold: number, windowMs: number }} pinAlert - Soglia e
 *   intervallo dell'allarme per PIN errati ripetuti (src/alerts.js).
 * @property {{ keyPath: string, kid: string, dir: string, validityMs: number, renewMs: number } | null} policy
 *   Policy dei gateway gestite dal backend (src/policy-renewer.js); null se
 *   manca la chiave di firma delle policy.
 */

/** Variabili richieste quando l'ancoraggio è attivo (ANCHOR_ADDRESS presente). */
const REQUIRED_FOR_ANCHOR = ['BESU_RPC_URL', 'BESU_PUBLISHER_PRIVATE_KEY'];

/**
 * Costruisce la configurazione a partire dalle variabili d'ambiente.
 *
 * @param {NodeJS.ProcessEnv} env - Variabili d'ambiente (di norma process.env).
 * @returns {BackendConfig}
 * @throws {Error} Se manca una variabile obbligatoria. Il messaggio indica
 *         solo il nome della variabile, mai un valore.
 */
export function loadConfig(env) {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new Error(`Configurazione incompleta, mancano nel file .env: ${missing.join(', ')}`);
  }

  // Le credenziali possono contenere caratteri speciali: vanno codificate
  // nell'URI. L'utente applicativo è definito nel database dell'applicazione.
  const user = encodeURIComponent(env.MONGO_APP_USER);
  const password = encodeURIComponent(env.MONGO_APP_PASSWORD);
  const host = env.MONGO_HOST ?? '127.0.0.1:27018';
  const uri = `mongodb://${user}:${password}@${host}/${env.MONGO_APP_DB}?authSource=${env.MONGO_APP_DB}`;

  // L'ancoraggio si attiva solo dopo aver installato il contratto e scritto
  // ANCHOR_ADDRESS in .env. Il backend usa la chiave del publisher, mai
  // quella dell'amministratore del contratto.
  let anchor = null;
  if (env.ANCHOR_ADDRESS) {
    const missingAnchor = REQUIRED_FOR_ANCHOR.filter((name) => !env[name]);
    if (missingAnchor.length > 0) {
      throw new Error(`ANCHOR_ADDRESS presente ma mancano nel file .env: ${missingAnchor.join(', ')}`);
    }
    anchor = {
      rpcUrl: env.BESU_RPC_URL,
      publisherKey: env.BESU_PUBLISHER_PRIVATE_KEY,
      address: env.ANCHOR_ADDRESS,
    };
  }

  // Periodo di conservazione in secondi: la cancellazione agisce sui lotti
  // ancorati, quindi richiede l'ancoraggio attivo.
  let retentionMs = null;
  if (env.RETENTION_SECONDS !== undefined && env.RETENTION_SECONDS !== '') {
    const seconds = Number(env.RETENTION_SECONDS);
    if (!Number.isSafeInteger(seconds) || seconds <= 0) {
      throw new Error('RETENTION_SECONDS deve essere un numero intero di secondi maggiore di zero');
    }
    if (!anchor) throw new Error('RETENTION_SECONDS richiede l\'ancoraggio attivo (ANCHOR_ADDRESS)');
    retentionMs = seconds * 1000;
  }

  // Allarme per PIN errati ripetuti: valori predefiniti 3 tentativi in 10
  // minuti, come la soglia di blocco del gateway ma contati su tutti i
  // gateway e senza azzerarsi con un PIN corretto. Non sono segreti, quindi
  // un valore predefinito è ammesso.
  const pinAlert = {
    threshold: positiveInteger(env, 'ALERT_PIN_FAILURES', 3),
    windowMs: positiveInteger(env, 'ALERT_PIN_WINDOW_SECONDS', 600) * 1000,
  };
  if (pinAlert.threshold < 2) throw new Error('ALERT_PIN_FAILURES deve essere almeno 2');

  // API HTTP Express per la dashboard dell'auditor: ascolta solo su localhost
  // e si attiva se esiste il file degli utenti nominativi (npm run api-user)
  // oppure, in sua assenza, se in .env è presente il token unico
  // API_AUDITOR_TOKEN. Il token unico è un segreto casuale (non una password
  // scelta da una persona): almeno 32 caratteri, cioè 128 bit se generato
  // con `openssl rand -hex 32`.
  const usersFile = env.API_USERS_FILE
    || fileURLToPath(new URL('../infra/api-users.json', import.meta.url));
  const hasToken = env.API_AUDITOR_TOKEN !== undefined && env.API_AUDITOR_TOKEN !== '';
  if (hasToken && env.API_AUDITOR_TOKEN.length < 32) {
    throw new Error('API_AUDITOR_TOKEN deve contenere almeno 32 caratteri: generarlo con openssl rand -hex 32');
  }
  let api = null;
  if (hasToken || existsSync(usersFile)) {
    const port = positiveInteger(env, 'API_PORT', 3001);
    if (port > 65535) throw new Error('API_PORT deve essere compreso fra 1 e 65535');
    api = {
      host: '127.0.0.1',
      port,
      auditorToken: hasToken ? env.API_AUDITOR_TOKEN : null,
      usersFile,
    };
  }

  // Policy dei gateway gestite dal backend (src/policy-renewer.js): attive se
  // esiste la chiave di firma (scripts/setup-policy-key.sh). Ogni policy vale
  // POLICY_VALID_HOURS (72) e si ripubblica ogni POLICY_RENEW_HOURS (6): la
  // validità limita per quanto tempo un gateway isolato dalla rete applica
  // una policy vecchia, ignorando revoche avvenute nel frattempo.
  const policyKey = env.POLICY_SIGNING_KEY
    || fileURLToPath(new URL('../infra/policy/policy.key', import.meta.url));
  let policy = null;
  if (existsSync(policyKey)) {
    const validityHours = positiveInteger(env, 'POLICY_VALID_HOURS', 72);
    const renewHours = positiveInteger(env, 'POLICY_RENEW_HOURS', 6);
    if (renewHours >= validityHours) {
      throw new Error('POLICY_RENEW_HOURS deve essere minore di POLICY_VALID_HOURS');
    }
    policy = {
      keyPath: policyKey,
      kid: env.POLICY_KEY_ID || 'policy-2026-01',
      dir: env.POLICY_DIR || fileURLToPath(new URL('../infra/policy/gateways', import.meta.url)),
      validityMs: validityHours * 3600 * 1000,
      renewMs: renewHours * 3600 * 1000,
    };
  }

  // Configurazione mTLS facoltativa per MQTT (obbligatoria se MQTT_URL usa mqtts://).
  const tlsVars = [env.MQTT_CA_CERT, env.MQTT_CLIENT_CERT, env.MQTT_CLIENT_KEY];
  const anyTlsVar = tlsVars.some((v) => v !== undefined && v !== '');
  const isMqtts = env.MQTT_URL.startsWith('mqtts://');
  let mqttTls = null;
  if (isMqtts || anyTlsVar) {
    const missingTls = ['MQTT_CA_CERT', 'MQTT_CLIENT_CERT', 'MQTT_CLIENT_KEY'].filter((k) => !env[k]);
    if (missingTls.length > 0) {
      throw new Error(`MQTT TLS richiede nel file .env: ${missingTls.join(', ')}`);
    }
    mqttTls = {
      caPath: env.MQTT_CA_CERT,
      certPath: env.MQTT_CLIENT_CERT,
      keyPath: env.MQTT_CLIENT_KEY,
    };
  }

  return {
    mongo: { uri, dbName: env.MONGO_APP_DB },
    mqtt: {
      url: env.MQTT_URL,
      username: env.MQTT_BACKEND_USER,
      password: env.MQTT_BACKEND_PASSWORD,
      tls: mqttTls,
    },
    gatewayKeysFile: env.GATEWAY_KEYS_FILE
      ?? fileURLToPath(new URL('../config/gateways.json', import.meta.url)),
    maxClockSkewMs: 2 * 60 * 1000,
    anchor,
    retentionMs,
    pinAlert,
    api,
    policy,
  };
}

/**
 * Legge una variabile intera positiva, con valore predefinito se assente.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 * @throws {Error} Se il valore presente non è un intero maggiore di zero.
 */
function positiveInteger(env, name, fallback) {
  if (env[name] === undefined || env[name] === '') return fallback;
  const value = Number(env[name]);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} deve essere un numero intero maggiore di zero`);
  return value;
}
