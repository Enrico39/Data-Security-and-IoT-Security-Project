/**
 * Controllo prima della demo: dice in pochi secondi se tutto è pronto.
 *
 * Uso (dalla cartella backend/, con i servizi avviati da start-backend):
 *   npm run preflight
 *       Controlla questo PC: configurazione, MongoDB, broker MQTT, Besu,
 *       API e dashboard, certificati mTLS e CRL, chiave e file delle policy,
 *       utenti della dashboard.
 *   npm run preflight -- --pi <gateway_id> <utente@indirizzo_pi> [--dir <cartella gateway>] [--identity <chiave ssh>]
 *       In più controlla un Raspberry Pi via SSH: ora, servizio, broker a cui
 *       si collega, CA e certificato mTLS, chiave delle policy e policy attiva.
 *
 * Solo lettura: non scrive file, non pubblica messaggi e non cambia nulla, né
 * sul PC né sul Pi. Dal Pi legge solo dati pubblici (certificati, chiavi
 * pubbliche, versione e scadenza della policy), mai le chiavi private.
 * Esce con codice 1 se almeno un controllo è in errore.
 */

import { spawnSync } from 'node:child_process';
import { createPublicKey, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import mqtt from 'mqtt';
import { validateUsers } from '../src/api-users.js';
import { loadConfig } from '../src/config.js';
import { checkExpiry, crlNextUpdate, evaluatePi, samePublicKey } from '../src/preflight.js';
import { GATEWAY_ID_PATTERN, validatePolicyContent } from '../src/policy-renewer.js';

const CERTS_DIR = fileURLToPath(new URL('../infra/mosquitto/certs/', import.meta.url));
const DEFAULT_PI_DIR = '~/Data-Security-and-IoT-Security-Project/gateway';
const TIMEOUT_MS = 5000;

/**
 * Programma eseguito sul Pi con python3 (letto da stdin): riporta in JSON
 * solo dati pubblici. Un file che contiene una chiave privata non viene mai
 * inviato, anche se una variabile punta per errore a quello.
 */
const PI_REPORT_SCRIPT = String.raw`
import json, os, sqlite3, subprocess, time

def run(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception:
        return ''

env = {}
try:
    with open('.env', encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
except OSError:
    pass

def public_pem(var):
    p = env.get(var)
    if not p:
        return None
    if not os.path.isabs(p):
        p = os.path.join(os.getcwd(), p)
    try:
        with open(p, encoding='utf-8') as f:
            text = f.read()
    except OSError:
        return None
    return None if 'PRIVATE KEY' in text else text

out = {
    'epoch': time.time(),
    'ntp': run(['timedatectl', 'show', '-p', 'NTPSynchronized', '--value']),
    'service': run(['systemctl', 'is-active', 'ac-gateway.service']),
    'gateway_id': env.get('GATEWAY_ID'),
    'mqtt_host': env.get('MQTT_HOST'),
    'mqtt_port': env.get('MQTT_PORT'),
    'tls': env.get('MQTT_TLS_ENABLED', '').strip().lower() in ('1', 'true', 'yes', 'on'),
    'ca_pem': public_pem('MQTT_CA_CERT'),
    'client_cert_pem': public_pem('MQTT_CLIENT_CERT'),
    'policy_pub_pem': public_pem('POLICY_PUBLIC_KEY'),
}
try:
    db = os.path.join(env.get('DATA_DIR', 'data'), 'gateway.db')
    c = sqlite3.connect('file:' + db + '?mode=ro', uri=True)
    r = c.execute('SELECT version, expires_at FROM policy_state').fetchone()
    out['policy'] = {'version': r[0], 'expires_at': r[1]} if r else None
except Exception as e:
    out['policy'] = None
    out['db_error'] = str(e)
print(json.dumps(out))
`;

const LABELS = { ok: '[OK]        ', warn: '[ATTENZIONE]', error: '[ERRORE]    ' };
let errors = 0;
let warnings = 0;

/** Stampa un esito e lo conta. */
function report({ level, message }) {
  if (level === 'error') errors += 1;
  if (level === 'warn') warnings += 1;
  console.log(`${LABELS[level]} ${message}`);
}

/** Esegue un controllo asincrono con un limite di tempo; un'eccezione diventa un errore. */
async function check(promiseFactory, failMessage) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`nessuna risposta in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
    });
    const result = await Promise.race([promiseFactory(), timeout]);
    (Array.isArray(result) ? result : [result]).forEach(report);
  } catch (err) {
    report({ level: 'error', message: `${failMessage}: ${err.message}` });
  } finally {
    clearTimeout(timer);
  }
}

/** Legge le opzioni `--nome valore` da un elenco di argomenti. */
function options(args) {
  const out = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith('--')) {
      out[args[i].slice(2)] = args[i + 1];
      i += 1;
    }
  }
  return out;
}

/** Testo di un file, o null se non esiste. */
const readIfExists = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);

// ---------------------------------------------------------------------------
// Argomenti
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
let pi = null;
const piIndex = args.indexOf('--pi');
if (piIndex !== -1) {
  const gatewayId = args[piIndex + 1];
  const target = args[piIndex + 2];
  const o = options(args.slice(piIndex + 3));
  if (!GATEWAY_ID_PATTERN.test(gatewayId ?? '')) {
    console.error('Uso: npm run preflight -- --pi <gateway_id> <utente@indirizzo_pi> [--dir <cartella>] [--identity <chiave>]');
    process.exit(2);
  }
  if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9.:_-]+$/.test(target ?? '')) {
    console.error('Indicare il Pi come utente@indirizzo, per esempio pi@192.168.1.70');
    process.exit(2);
  }
  const dir = o.dir ?? DEFAULT_PI_DIR;
  // La cartella finisce in un comando della shell remota: solo caratteri sicuri.
  if (!/^~?[A-Za-z0-9._/-]+$/.test(dir)) {
    console.error('Cartella del gateway non valida');
    process.exit(2);
  }
  pi = { gatewayId, target, dir, identity: o.identity };
}

// ---------------------------------------------------------------------------
// Questo PC
// ---------------------------------------------------------------------------

console.log('== Questo PC');
let config;
try {
  config = loadConfig(process.env);
  report({ level: 'ok', message: 'configurazione .env valida' });
} catch (err) {
  report({ level: 'error', message: `configurazione .env: ${err.message}` });
  console.log(`\nEsito: ${errors} errori. Il backend non può partire.`);
  process.exit(1);
}

await check(async () => {
  const client = new MongoClient(config.mongo.uri, { serverSelectionTimeoutMS: TIMEOUT_MS - 500 });
  try {
    await client.connect();
    await client.db(config.mongo.dbName).command({ ping: 1 });
    return { level: 'ok', message: 'MongoDB risponde' };
  } finally {
    await client.close();
  }
}, 'MongoDB non raggiungibile (./start-backend.sh avviato?)');

await check(async () => {
  const opts = {
    username: config.mqtt.username,
    password: config.mqtt.password,
    // Identificativo diverso da quello del backend: non lo scollega.
    clientId: `ac-preflight-${randomBytes(4).toString('hex')}`,
    protocolVersion: 5,
    reconnectPeriod: 0,
    connectTimeout: TIMEOUT_MS - 500,
  };
  if (config.mqtt.tls) {
    opts.ca = readFileSync(config.mqtt.tls.caPath);
    opts.cert = readFileSync(config.mqtt.tls.certPath);
    opts.key = readFileSync(config.mqtt.tls.keyPath);
    opts.rejectUnauthorized = true;
    opts.minVersion = 'TLSv1.3';
  }
  const client = await mqtt.connectAsync(config.mqtt.url, opts);
  await client.endAsync();
  return config.mqtt.tls
    ? { level: 'ok', message: `broker MQTT raggiungibile con mTLS (${config.mqtt.url})` }
    : { level: 'warn', message: `broker MQTT raggiungibile ma SENZA mTLS (${config.mqtt.url}): per la demo usare la configurazione mTLS` };
}, 'broker MQTT non raggiungibile');

if (config.anchor) {
  const rpc = async (method, params = []) => {
    const res = await fetch(config.anchor.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const body = await res.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
  };
  await check(async () => {
    const block = Number.parseInt(await rpc('eth_blockNumber'), 16);
    const out = [{ level: 'ok', message: `Besu risponde, blocco ${block}` }];
    const contracts = [['AuditAnchor', config.anchor.address], ['AdminLogAnchor', process.env.ADMIN_LOG_ANCHOR_ADDRESS]];
    for (const [name, address] of contracts) {
      if (!address) {
        out.push({ level: 'warn', message: `${name}: indirizzo non configurato in .env` });
        continue;
      }
      const code = await rpc('eth_getCode', [address, 'latest']);
      out.push(code && code !== '0x'
        ? { level: 'ok', message: `contratto ${name} presente su Besu` }
        : { level: 'error', message: `nessun contratto ${name} all'indirizzo ${address}: rete Besu diversa da quella del deploy` });
    }
    return out;
  }, 'Besu non raggiungibile');
} else {
  report({ level: 'warn', message: 'ancoraggio su Besu non configurato (ANCHOR_ADDRESS assente in .env)' });
}

if (config.api) {
  await check(async () => {
    const res = await fetch(`http://${config.api.host}:${config.api.port}/api/health`);
    if (!res.ok) throw new Error(`risposta ${res.status}`);
    return { level: 'ok', message: `API del backend attiva su ${config.api.host}:${config.api.port}` };
  }, 'API del backend non risponde (backend avviato?)');
  await check(async () => {
    const res = await fetch('http://127.0.0.1:5173/');
    if (!res.ok) throw new Error(`risposta ${res.status}`);
    return { level: 'ok', message: 'dashboard raggiungibile su http://127.0.0.1:5173' };
  }, 'dashboard non raggiungibile su http://127.0.0.1:5173');

  const usersText = readIfExists(config.api.usersFile);
  if (usersText) {
    try {
      const users = validateUsers(JSON.parse(usersText));
      const active = users.filter((u) => !u.revoked_at);
      const roles = [...new Set(active.map((u) => u.role))].sort();
      report(active.some((u) => u.role === 'AUDITOR')
        ? { level: 'ok', message: `utenti attivi della dashboard: ${active.length} (ruoli: ${roles.join(', ')})` }
        : { level: 'warn', message: 'nessun utente AUDITOR attivo: per la demo crearne uno con npm run api-user -- --add' });
    } catch (err) {
      report({ level: 'error', message: `file degli utenti della dashboard non valido: ${err.message}` });
    }
  } else {
    report({ level: 'ok', message: 'dashboard con il token unico API_AUDITOR_TOKEN (nessun utente nominativo)' });
  }
} else {
  report({ level: 'warn', message: 'API della dashboard non configurata' });
}

const now = Date.now();
let caPem = null;
if (config.mqtt.tls) {
  caPem = readIfExists(config.mqtt.tls.caPath);
  for (const [what, path] of [['certificato della CA', config.mqtt.tls.caPath], ['certificato del broker', `${CERTS_DIR}server.crt`], ['certificato del backend', config.mqtt.tls.certPath]]) {
    const pem = readIfExists(path);
    if (!pem) {
      report({ level: 'warn', message: `${what} non trovato (${path})` });
      continue;
    }
    report(checkExpiry(what, new Date(new X509Certificate(pem).validTo), now, 'rigenerare con scripts/setup-mtls.sh'));
  }
  const crl = readIfExists(`${CERTS_DIR}crl.pem`);
  if (!crl) {
    report({ level: 'error', message: 'CRL mancante: bash scripts/pki-mtls.sh crl' });
  } else {
    try {
      const next = crlNextUpdate(crl);
      report(next
        ? checkExpiry('CRL (lista dei certificati revocati)', next, now, 'bash scripts/pki-mtls.sh crl')
        : { level: 'warn', message: 'la CRL non indica una scadenza' });
    } catch (err) {
      report({ level: 'error', message: `CRL non leggibile: ${err.message}` });
    }
  }
}

let policyPublicPem = null;
const managed = new Set();
if (config.policy) {
  try {
    policyPublicPem = createPublicKey(readFileSync(config.policy.keyPath)).export({ type: 'spki', format: 'pem' });
    const publicFile = readIfExists(new URL('../infra/policy/policy_public.pem', import.meta.url));
    if (publicFile && !samePublicKey(publicFile, policyPublicPem)) {
      report({ level: 'error', message: 'policy_public.pem non corrisponde a policy.key: rigenerare con scripts/setup-policy-key.sh' });
    } else {
      report({ level: 'ok', message: 'chiave di firma delle policy presente' });
    }
  } catch (err) {
    report({ level: 'error', message: `chiave delle policy non leggibile: ${err.message}` });
  }
  const files = existsSync(config.policy.dir) ? readdirSync(config.policy.dir).filter((f) => f.endsWith('.json')) : [];
  for (const file of files) {
    const gw = file.slice(0, -5);
    managed.add(gw);
    try {
      validatePolicyContent(JSON.parse(readFileSync(`${config.policy.dir}/${file}`, 'utf8')));
      report({ level: 'ok', message: `policy di ${gw} gestita da questo PC` });
    } catch (err) {
      report({ level: 'error', message: `file della policy di ${gw} non valido: ${err.message}` });
    }
  }
  if (files.length === 0) report({ level: 'warn', message: 'nessuna policy gestita da questo PC: alla prova generale npm run policy -- import-from-pi' });
} else {
  report({ level: 'warn', message: 'policy gestite dal backend non attive (manca infra/policy/policy.key): scripts/setup-policy-key.sh' });
}

// ---------------------------------------------------------------------------
// Raspberry Pi
// ---------------------------------------------------------------------------

if (pi) {
  console.log(`\n== Raspberry Pi ${pi.gatewayId} (${pi.target})`);
  const ssh = ['-o', 'ConnectTimeout=10'];
  if (pi.identity) ssh.push('-i', pi.identity);
  ssh.push(pi.target, `cd ${pi.dir} && python3 -`);
  // Il programma arriva su stdin; errori e richieste di SSH restano sul terminale.
  const r = spawnSync('ssh', ssh, { input: PI_REPORT_SCRIPT, stdio: ['pipe', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (r.error || r.status !== 0) {
    report({ level: 'error', message: `lettura dal Pi non riuscita${r.error ? `: ${r.error.message}` : ` (ssh ha restituito ${r.status})`}: controllare indirizzo, utente e --dir` });
  } else {
    try {
      const piReport = JSON.parse(r.stdout);
      evaluatePi({ gatewayId: pi.gatewayId, report: piReport, caPem, policyPublicPem, managed: managed.has(pi.gatewayId), now: Date.now() }).forEach(report);
    } catch (err) {
      report({ level: 'error', message: `risposta del Pi non valida: ${err.message}` });
    }
  }
}

console.log(`\nEsito: ${errors} errori, ${warnings} avvisi.${errors === 0 ? ' Pronto per la demo.' : ' Risolvere gli errori prima della demo.'}`);
process.exit(errors > 0 ? 1 : 0);
