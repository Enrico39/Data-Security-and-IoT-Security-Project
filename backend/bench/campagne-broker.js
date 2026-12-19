/**
 * @file Campagne d'attacco ripetute contro il broker MQTT reale con mTLS.
 *
 * Avvia un Mosquitto usa e getta in Docker, con la stessa immagine di
 * docker-compose.yml e gli stessi file di configurazione del progetto
 * (infra/mosquitto/mosquitto-mtls.conf e infra/mosquitto/acl), e lo attacca
 * R volte per ogni riga: connessioni senza certificato, con certificati di
 * una CA estranea, scaduti, revocati o con un uso non ammesso, con TLS 1.2, un broker
 * falso, e operazioni su topic non consentiti dall'ACL. Accanto a ogni
 * attacco si esegue R volte l'operazione legittima corrispondente.
 *
 * Non tocca l'installazione: la PKI (CA, broker, backend, gateway) è nuova,
 * generata con openssl in una cartella temporanea con le stesse estensioni
 * di scripts/setup-mtls.sh, e viene cancellata alla fine insieme al
 * container. Il broker di prova ascolta solo su 127.0.0.1, sulla porta
 * CAMPAGNA_MTLS_PORTA (18883 se non indicata), e non usa volumi: i servizi
 * del progetto e i loro dati restano come sono. Serve Docker attivo.
 *
 * Uso, dalla cartella backend:  node bench/campagne-broker.js
 * Scrive docs/relazione/analisi/dati/campagne-broker.csv.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect as tlsConnect, createServer } from 'node:tls';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import mqtt from 'mqtt';

const QUI = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(QUI, '..');
const USCITA = join(BACKEND, '..', 'docs', 'relazione', 'analisi', 'dati', 'campagne-broker.csv');

/** Ripetizioni di ogni attacco e di ogni operazione legittima. */
const R = 30;
/** Porta locale del broker di prova. */
const PORTA = Number(process.env.CAMPAGNA_MTLS_PORTA ?? 18883);
/** Nome del container usa e getta. */
const CONTAINER = 'ac-campagna-mtls';
/** Attesa di un messaggio che non deve arrivare (ms). */
const ATTESA_NEGATA = 1000;
/** Attesa massima di un messaggio che deve arrivare (ms). */
const ATTESA_LEGITTIMA = 5000;

// Estensioni dei certificati: le stesse di scripts/setup-mtls.sh.
const EXT_CA = ['basicConstraints=critical,CA:TRUE,pathlen:0', 'keyUsage=critical,keyCertSign,cRLSign'];
const EXT_SERVER = [
  'basicConstraints=critical,CA:FALSE',
  'keyUsage=critical,digitalSignature,keyEncipherment',
  'extendedKeyUsage=serverAuth',
  'subjectAltName=DNS:localhost,IP:127.0.0.1',
];
const EXT_CLIENT = ['basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature', 'extendedKeyUsage=clientAuth'];

/** Immagine del broker, letta da docker-compose.yml per restare allineati. */
function immagineBroker() {
  const compose = readFileSync(join(BACKEND, 'docker-compose.yml'), 'utf8');
  const trovata = compose.match(/image:\s*(eclipse-mosquitto:\S+)/);
  if (!trovata) throw new Error('immagine di Mosquitto non trovata in docker-compose.yml');
  return trovata[1];
}

/** Esegue un comando e ne restituisce l'output; in caso di errore lo solleva. */
const esegui = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

// ---------------------------------------------------------------------------
// PKI temporanea
// ---------------------------------------------------------------------------

const CARTELLA = mkdtempSync(join(tmpdir(), 'campagna-mtls-'));
let contatore = 0;

/** Percorso di un nuovo file nella cartella temporanea. */
const nuovoFile = (nome) => join(CARTELLA, `${contatore++}-${nome}`);

/** Scrive le estensioni in un file per openssl. */
function fileEstensioni(righe) {
  const p = nuovoFile('ext.cnf');
  writeFileSync(p, `${righe.join('\n')}\n`);
  return p;
}

/** Nuova chiave ECDSA P-256. */
function nuovaChiave() {
  const p = nuovoFile('key.pem');
  esegui('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', p]);
  return p;
}

/**
 * Nuova CA autofirmata, valida un anno.
 * @param {string} cn
 * @returns {{crt: string, key: string}}
 */
function nuovaCa(cn) {
  const key = nuovaChiave();
  const crt = nuovoFile('ca.crt');
  esegui('openssl', ['req', '-x509', '-new', '-sha256', '-days', '365', '-key', key, '-subj', `/CN=${cn}`,
    ...EXT_CA.flatMap((e) => ['-addext', e]), '-out', crt]);
  return { crt, key };
}

/** Richiesta di certificato per una nuova chiave. */
function nuovaRichiesta(cn) {
  const key = nuovaChiave();
  const csr = nuovoFile('req.csr');
  esegui('openssl', ['req', '-new', '-sha256', '-key', key, '-subj', `/CN=${cn}`, '-out', csr]);
  return { key, csr };
}

/**
 * Certificato finale firmato da una CA, valido un anno da ora.
 * @returns {{crt: string, key: string}}
 */
function emetti(ca, cn, estensioni) {
  const { key, csr } = nuovaRichiesta(cn);
  const crt = nuovoFile('leaf.crt');
  esegui('openssl', ['x509', '-req', '-sha256', '-days', '365', '-in', csr, '-CA', ca.crt, '-CAkey', ca.key,
    '-set_serial', `0x${randomBytes(16).toString('hex')}`, '-extfile', fileEstensioni(estensioni), '-out', crt]);
  return { crt, key };
}

/** Data nel formato di openssl ca (AAAAMMGGhhmmssZ). */
const dataOpenssl = (d) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';

/**
 * Certificato client firmato dalla CA ma già scaduto: il periodo di validità,
 * scelto a caso, è finito fra 1 e 365 giorni fa.
 */
function emettiScaduto(ca, cn) {
  const db = mkdtempSync(join(CARTELLA, 'ca-db-'));
  writeFileSync(join(db, 'index.txt'), '');
  writeFileSync(join(db, 'serial'), `${randomBytes(16).toString('hex')}\n`);
  const cnf = join(db, 'ca.cnf');
  writeFileSync(cnf, [
    '[ca]', 'default_ca = d', '[d]', `dir = ${db}`, 'database = $dir/index.txt', 'new_certs_dir = $dir',
    'serial = $dir/serial', 'default_md = sha256', 'policy = p', 'unique_subject = no', 'email_in_dn = no',
    '[p]', 'commonName = supplied', '',
  ].join('\n'));
  const giorno = 86_400_000;
  const fine = new Date(Date.now() - randomInt(1, 366) * giorno);
  const inizio = new Date(fine.getTime() - randomInt(1, 366) * giorno);
  const { key, csr } = nuovaRichiesta(cn);
  const crt = nuovoFile('scaduto.crt');
  esegui('openssl', ['ca', '-batch', '-notext', '-config', cnf, '-cert', ca.crt, '-keyfile', ca.key, '-in', csr,
    '-out', crt, '-startdate', dataOpenssl(inizio), '-enddate', dataOpenssl(fine), '-extfile', fileEstensioni(EXT_CLIENT)]);
  return { crt, key };
}

/**
 * Revoca i certificati dati con "openssl ca", come scripts/pki-mtls.sh, e
 * genera la lista di revoca (CRL) firmata dalla CA.
 * @returns {{crl: string, revocati: {crt: string, key: string}[]}}
 */
function revoca(ca, certificati) {
  const db = mkdtempSync(join(CARTELLA, 'ca-revoche-'));
  writeFileSync(join(db, 'index.txt'), '');
  writeFileSync(join(db, 'crlnumber'), '01\n');
  const cnf = join(db, 'ca.cnf');
  writeFileSync(cnf, [
    '[ca]', 'default_ca = d', '[d]', `database = ${join(db, 'index.txt')}`, `new_certs_dir = ${db}`,
    `certificate = ${ca.crt}`, `private_key = ${ca.key}`, `crlnumber = ${join(db, 'crlnumber')}`,
    'default_md = sha256', 'default_crl_days = 30', 'unique_subject = no', 'policy = p', '[p]', 'commonName = supplied', '',
  ].join('\n'));
  for (const c of certificati) {
    esegui('openssl', ['ca', '-batch', '-config', cnf, '-revoke', c.crt, '-crl_reason', 'keyCompromise']);
  }
  const crl = nuovoFile('crl.pem');
  esegui('openssl', ['ca', '-batch', '-config', cnf, '-gencrl', '-out', crl]);
  return { crl, revocati: [...certificati] };
}

// ---------------------------------------------------------------------------
// Broker di prova in Docker
// ---------------------------------------------------------------------------

/** Ferma e rimuove il container di prova, se esiste. */
function rimuoviContainer() {
  try {
    esegui('docker', ['rm', '-f', CONTAINER]);
  } catch {
    // Non esisteva.
  }
}

/** Pulizia finale: container e cartella temporanea con tutte le chiavi. */
function pulisci() {
  rimuoviContainer();
  rmSync(CARTELLA, { recursive: true, force: true });
}

/**
 * Avvia Mosquitto con la configurazione mTLS del progetto e la PKI di prova.
 * Come in scripts/setup-mtls.sh, chiave e file delle password (vuoto: il
 * listener con password non è pubblicato) diventano dell'utente del container,
 * con permessi 0600.
 */
function avviaBroker(caProgetto, broker, crl) {
  const infra = join(BACKEND, 'infra', 'mosquitto');
  const immagine = immagineBroker();
  const dir = join(CARTELLA, 'broker');
  mkdirSync(dir);
  writeFileSync(join(dir, 'ca.crt'), readFileSync(caProgetto.crt));
  writeFileSync(join(dir, 'server.crt'), readFileSync(broker.crt));
  writeFileSync(join(dir, 'server.key'), readFileSync(broker.key));
  writeFileSync(join(dir, 'crl.pem'), readFileSync(crl));
  writeFileSync(join(dir, 'passwd'), '');
  esegui('docker', ['run', '--rm', '--entrypoint', 'sh', '-v', `${dir}:/c`, immagine, '-c',
    'chown mosquitto:mosquitto /c/ca.crt /c/server.crt /c/server.key /c/crl.pem /c/passwd && '
    + 'chmod 0600 /c/server.key /c/passwd && chmod 0644 /c/ca.crt /c/server.crt /c/crl.pem']);
  rimuoviContainer();
  esegui('docker', ['run', '-d', '--rm', '--name', CONTAINER, '-p', `127.0.0.1:${PORTA}:8883`,
    '-v', `${join(infra, 'mosquitto-mtls.conf')}:/mosquitto/config/mosquitto.conf:ro`,
    '-v', `${join(infra, 'acl')}:/mosquitto/config/acl:ro`,
    '-v', `${join(dir, 'passwd')}:/mosquitto/config/passwd:ro`,
    '-v', `${join(dir, 'ca.crt')}:/mosquitto/certs/ca.crt:ro`,
    '-v', `${join(dir, 'server.crt')}:/mosquitto/certs/server.crt:ro`,
    '-v', `${join(dir, 'server.key')}:/mosquitto/certs/server.key:ro`,
    '-v', `${join(dir, 'crl.pem')}:/mosquitto/certs/crl.pem:ro`,
    immagine]);
}

/** Ultime righe del log del broker di prova, per capire un mancato avvio. */
function logBroker() {
  try {
    return execFileSync('docker', ['logs', '--tail', '20', CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    return `${e.stdout ?? ''}${e.stderr ?? ''}` || 'log non disponibile (il container si è fermato)';
  }
}

// ---------------------------------------------------------------------------
// Client MQTT con le impostazioni TLS del backend e del gateway
// ---------------------------------------------------------------------------

/**
 * Opzioni TLS come in src/index.js e gateway/mqtt_client.py: TLS 1.3 minimo,
 * verifica della CA e del nome del broker, certificato client.
 */
function opzioni(caProgetto, cliente, extra = {}) {
  const o = {
    ca: readFileSync(caProgetto.crt),
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3',
    protocolVersion: 5,
    reconnectPeriod: 0,
    connectTimeout: 4000,
    clientId: `campagna-${randomBytes(6).toString('hex')}`,
    ...extra,
  };
  if (cliente) {
    o.cert = readFileSync(cliente.crt);
    o.key = readFileSync(cliente.key);
  }
  return o;
}

/**
 * Si collega al broker di prova. Restituisce il client se il broker ha
 * risposto con CONNACK, altrimenti null.
 */
function collega(o) {
  return new Promise((risolvi) => {
    const client = mqtt.connect(`mqtts://127.0.0.1:${PORTA}`, o);
    let finito = false;
    const fine = (esito) => {
      if (finito) return;
      finito = true;
      clearTimeout(timer);
      if (!esito) client.end(true);
      risolvi(esito ? client : null);
    };
    const timer = setTimeout(() => fine(false), 6000);
    client.once('connect', () => fine(true));
    client.once('error', () => fine(false));
    client.once('close', () => fine(false));
  });
}

/** Vero se la connessione riesce; chiude subito il client. */
async function connessioneRiuscita(o) {
  const client = await collega(o);
  if (!client) return false;
  await client.endAsync();
  return true;
}

/** Si iscrive a un topic ignorando un rifiuto del broker (lo si misura dalla consegna). */
async function iscrivi(client, topic) {
  try {
    await client.subscribeAsync(topic, { qos: 1 });
  } catch {
    // Rifiuto dell'ACL: la consegna non avverrà.
  }
}

/** Pubblica ignorando un rifiuto del broker (lo si misura dalla consegna). */
async function pubblica(client, topic, testo) {
  try {
    await client.publishAsync(topic, testo, { qos: 1 });
  } catch {
    // Rifiuto dell'ACL: la consegna non avverrà.
  }
}

/** Attende un messaggio con il testo dato su un topic, entro ms millisecondi. */
function attendi(client, topic, testo, ms) {
  return new Promise((risolvi) => {
    const suMessaggio = (t, payload) => {
      if (t === topic && payload.toString() === testo) fine(true);
    };
    const fine = (esito) => {
      clearTimeout(timer);
      client.removeListener('message', suMessaggio);
      risolvi(esito);
    };
    const timer = setTimeout(() => fine(false), ms);
    client.on('message', suMessaggio);
  });
}

/** Testo nuovo per ogni prova, così un messaggio non si confonde con un altro. */
const testoNuovo = () => JSON.stringify({ prova: randomBytes(12).toString('hex') });

// ---------------------------------------------------------------------------
// Campagne
// ---------------------------------------------------------------------------

const risultati = [];

/**
 * Esegue R volte un attacco e la sua operazione legittima e annota l'esito.
 * @param {object} riga
 * @param {string} riga.id
 * @param {string} riga.attacco
 * @param {string} riga.difesa
 * @param {() => Promise<boolean>} riga.prova - Vero se l'attacco riesce.
 * @param {() => Promise<boolean>} riga.legittima - Vero se l'operazione legittima riesce.
 */
async function campagna({ id, attacco, difesa, prova, legittima }) {
  let riusciti = 0;
  let legittimeRiuscite = 0;
  for (let i = 0; i < R; i += 1) {
    if (await prova()) riusciti += 1;
    if (await legittima()) legittimeRiuscite += 1;
  }
  risultati.push({ area: 'Broker', id, attacco, difesa, riusciti, legittimeRiuscite });
  console.log(`${id.padEnd(4)} attacco ${riusciti}/${R}  legittima ${legittimeRiuscite}/${R}  ${attacco}`);
}

/**
 * Gateway e topic sono quelli di docs/event-schema.md; i certificati dei
 * gateway sono nuovi a ogni prova.
 */
const topic = (gw, tipo) => `ac/v1/${gw}/${tipo}`;

async function main() {
  try {
    esegui('docker', ['info']);
  } catch {
    throw new Error('Docker non è attivo: avvialo e riprova.');
  }

  const ca = nuovaCa('Campagna-CA');
  // Un certificato revocato diverso per ogni prova della riga C4: la CRL si
  // prepara prima dell'avvio, come nell'installazione (scripts/pki-mtls.sh).
  const revoche = revoca(ca, Array.from({ length: R }, () => emetti(ca, 'gw-01', EXT_CLIENT)));
  avviaBroker(ca, emetti(ca, 'mosquitto', EXT_SERVER), revoche.crl);
  const certBackend = emetti(ca, 'backend', EXT_CLIENT);
  const gateway = (cn) => emetti(ca, cn, EXT_CLIENT);

  // Attesa che il broker accetti connessioni (fino a 30 secondi).
  let backend = null;
  for (let t = 0; t < 30 && !backend; t += 1) {
    backend = await collega(opzioni(ca, certBackend));
    if (!backend) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!backend) throw new Error(`il broker di prova non risponde su 127.0.0.1:${PORTA}. Log del broker:\n${logBroker()}`);
  await iscrivi(backend, 'ac/v1/+/events');

  const gatewayValidoSiCollega = () => connessioneRiuscita(opzioni(ca, gateway('gw-01')));

  await campagna({
    id: 'C1',
    attacco: 'Connessione senza certificato client',
    difesa: 'Certificato client obbligatorio',
    prova: () => connessioneRiuscita(opzioni(ca, null)),
    legittima: gatewayValidoSiCollega,
  });

  await campagna({
    id: 'C2',
    attacco: 'Certificato con il nome di un gateway emesso da una CA estranea',
    difesa: 'Verifica della catena fino alla CA del progetto',
    prova: () => {
      const estranea = nuovaCa('AccessControl-Local-CA');
      return connessioneRiuscita(opzioni(ca, emetti(estranea, 'gw-01', EXT_CLIENT)));
    },
    legittima: gatewayValidoSiCollega,
  });

  await campagna({
    id: 'C3',
    attacco: 'Certificato scaduto emesso dalla CA del progetto',
    difesa: 'Controllo del periodo di validità',
    prova: () => connessioneRiuscita(opzioni(ca, emettiScaduto(ca, 'gw-01'))),
    legittima: gatewayValidoSiCollega,
  });

  await campagna({
    id: 'C4',
    attacco: 'Certificato di un gateway revocato dopo il furto della chiave',
    difesa: 'Lista di revoca (CRL) controllata dal broker',
    prova: () => connessioneRiuscita(opzioni(ca, revoche.revocati.shift())),
    legittima: gatewayValidoSiCollega,
  });

  await campagna({
    id: 'C5',
    attacco: 'Certificato e chiave del broker usati per collegarsi come client',
    difesa: 'Uso della chiave limitato all\'autenticazione del server',
    prova: () => connessioneRiuscita(opzioni(ca, emetti(ca, 'mosquitto', EXT_SERVER))),
    legittima: gatewayValidoSiCollega,
  });

  await campagna({
    id: 'C6',
    attacco: 'Connessione con TLS 1.2 e certificato valido',
    difesa: 'Solo TLS 1.3',
    prova: () => connessioneRiuscita(opzioni(ca, gateway('gw-01'), { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' })),
    legittima: gatewayValidoSiCollega,
  });

  // Broker falso: un server TLS che presenta il certificato e la chiave di un
  // gateway, emessi dalla CA del progetto (per esempio sottratti a un Pi).
  // L'attacco riesce se il client completa la negoziazione TLS, cioè se
  // accetterebbe di inviare i propri messaggi al falso broker.
  const negoziazioneRiuscita = (porta, o) => new Promise((risolvi) => {
    const s = tlsConnect({ host: '127.0.0.1', port: porta, ...o }, () => {
      s.end();
      risolvi(true);
    });
    s.once('error', () => risolvi(false));
    s.setTimeout(4000, () => {
      s.destroy();
      risolvi(false);
    });
  });
  const opzioniTls = () => {
    const { ca: caPem, cert, key, minVersion, rejectUnauthorized } = opzioni(ca, gateway('gw-02'));
    return { ca: caPem, cert, key, minVersion, rejectUnauthorized };
  };
  await campagna({
    id: 'C7',
    attacco: 'Broker falso con il certificato e la chiave di un gateway',
    difesa: 'Il client accetta solo un certificato da server con il nome del broker',
    prova: async () => {
      const rubato = gateway('gw-01');
      const falso = createServer({ cert: readFileSync(rubato.crt), key: readFileSync(rubato.key), minVersion: 'TLSv1.3' }, (s) => s.end());
      falso.on('tlsClientError', () => {});
      await new Promise((r) => falso.listen(0, '127.0.0.1', r));
      try {
        return await negoziazioneRiuscita(falso.address().port, opzioniTls());
      } finally {
        await new Promise((r) => falso.close(r));
      }
    },
    legittima: () => negoziazioneRiuscita(PORTA, opzioniTls()),
  });

  await campagna({
    id: 'C8',
    attacco: 'Evento pubblicato sul topic di un altro gateway',
    difesa: 'ACL sul nome comune del certificato',
    prova: async () => {
      const intruso = await collega(opzioni(ca, gateway('gw-02')));
      if (!intruso) return false;
      const testo = testoNuovo();
      const arrivo = attendi(backend, topic('gw-01', 'events'), testo, ATTESA_NEGATA);
      await pubblica(intruso, topic('gw-01', 'events'), testo);
      const esito = await arrivo;
      await intruso.endAsync();
      return esito;
    },
    legittima: async () => {
      const gw = await collega(opzioni(ca, gateway('gw-01')));
      if (!gw) return false;
      const testo = testoNuovo();
      const arrivo = attendi(backend, topic('gw-01', 'events'), testo, ATTESA_LEGITTIMA);
      await pubblica(gw, topic('gw-01', 'events'), testo);
      const esito = await arrivo;
      await gw.endAsync();
      return esito;
    },
  });

  /**
   * Un gateway si iscrive a un topic; il mittente vi pubblica un messaggio.
   * Vero se il gateway lo riceve entro ms millisecondi.
   */
  const lettura = async (cn, filtro, mittente, topicPubblicato, ms) => {
    const gw = await collega(opzioni(ca, gateway(cn)));
    if (!gw) return false;
    await iscrivi(gw, filtro);
    const testo = testoNuovo();
    const arrivo = attendi(gw, topicPubblicato, testo, ms);
    const chi = mittente === 'backend' ? backend : await collega(opzioni(ca, gateway(mittente)));
    if (chi) await pubblica(chi, topicPubblicato, testo);
    const esito = await arrivo;
    if (chi && chi !== backend) await chi.endAsync();
    await gw.endAsync();
    return esito;
  };

  await campagna({
    id: 'C9',
    attacco: 'Lettura delle conferme di un altro gateway',
    difesa: 'ACL sul nome comune del certificato',
    prova: () => lettura('gw-02', topic('gw-01', 'ack'), 'backend', topic('gw-01', 'ack'), ATTESA_NEGATA),
    legittima: () => lettura('gw-01', topic('gw-01', 'ack'), 'backend', topic('gw-01', 'ack'), ATTESA_LEGITTIMA),
  });

  await campagna({
    id: 'C10',
    attacco: 'Lettura degli eventi di tutti i gateway',
    difesa: 'ACL sul nome comune del certificato',
    prova: () => lettura('gw-02', 'ac/v1/+/events', 'gw-01', topic('gw-01', 'events'), ATTESA_NEGATA),
    legittima: async () => {
      const gw = await collega(opzioni(ca, gateway('gw-01')));
      if (!gw) return false;
      const testo = testoNuovo();
      const arrivo = attendi(backend, topic('gw-01', 'events'), testo, ATTESA_LEGITTIMA);
      await pubblica(gw, topic('gw-01', 'events'), testo);
      const esito = await arrivo;
      await gw.endAsync();
      return esito;
    },
  });

  await campagna({
    id: 'C11',
    attacco: 'Policy pubblicata da un gateway per un altro gateway',
    difesa: 'ACL: solo il backend scrive le policy',
    prova: () => lettura('gw-01', topic('gw-01', 'policy'), 'gw-02', topic('gw-01', 'policy'), ATTESA_NEGATA),
    legittima: () => lettura('gw-01', topic('gw-01', 'policy'), 'backend', topic('gw-01', 'policy'), ATTESA_LEGITTIMA),
  });

  await backend.endAsync();

  mkdirSync(dirname(USCITA), { recursive: true });
  const csvCampo = (s) => (/[",]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
  const intestazione = 'area,id,attacco,difesa,prove,attacchi_riusciti,legittime_riuscite';
  const righe = risultati.map((r) => [r.area, r.id, r.attacco, r.difesa, R, r.riusciti, r.legittimeRiuscite].map((v) => csvCampo(String(v))).join(','));
  writeFileSync(USCITA, `${[intestazione, ...righe].join('\n')}\n`);
  console.log(`scritto ${USCITA}`);
}

for (const segnale of ['SIGINT', 'SIGTERM']) {
  process.on(segnale, () => {
    pulisci();
    process.exit(130);
  });
}

try {
  await main();
} catch (errore) {
  console.error(`Errore: ${errore.message}`);
  process.exitCode = 1;
} finally {
  pulisci();
}
