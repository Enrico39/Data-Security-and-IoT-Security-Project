/**
 * Controlli prima della demo (funzioni pure, usate da scripts/preflight.js).
 *
 * Le funzioni non aprono connessioni e non leggono file: ricevono i dati
 * già raccolti e restituiscono esiti `{ level, message }`, con livello
 * `ok`, `warn` (attenzione: funziona, ma va sistemato presto) o `error`
 * (la demo fallirebbe). Così le regole si provano nei test senza servizi.
 */

import { X509Certificate, createPublicKey } from 'node:crypto';

/** Una policy con versione da questo valore in su è firmata dal backend (secondi Unix). */
export const BACKEND_POLICY_VERSION_MIN = 1_000_000_000;

/** Scarto massimo ammesso fra l'ora del Pi e quella del PC. */
export const MAX_CLOCK_SKEW_MS = 60_000;

/** Sotto questi giorni di validità residua un certificato o la CRL va rinnovato presto. */
export const WARN_DAYS = 30;

const DAY_MS = 24 * 3600 * 1000;

/**
 * Esito di un controllo.
 * @typedef {{ level: 'ok'|'warn'|'error', message: string }} Result
 */

/** @returns {Result} */
const ok = (message) => ({ level: 'ok', message });
/** @returns {Result} */
const warn = (message) => ({ level: 'warn', message });
/** @returns {Result} */
const error = (message) => ({ level: 'error', message });

/**
 * Legge un elemento DER (tag, lunghezza, contenuto) a partire da `offset`.
 * @param {Buffer} der
 * @param {number} offset
 * @returns {{ tag: number, start: number, end: number }}
 */
function readTlv(der, offset) {
  const tag = der[offset];
  let length = der[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const bytes = length & 0x7f;
    if (bytes === 0 || bytes > 4) throw new Error('lunghezza DER non valida');
    length = 0;
    for (let i = 0; i < bytes; i += 1) length = (length * 256) + der[start + i];
    start += bytes;
  }
  const end = start + length;
  if (tag === undefined || end > der.length) throw new Error('struttura DER troncata');
  return { tag, start, end };
}

/**
 * Converte un UTCTime o GeneralizedTime DER in data.
 * @param {number} tag 0x17 (UTCTime) o 0x18 (GeneralizedTime)
 * @param {string} text
 * @returns {Date}
 */
function derTime(tag, text) {
  const m = tag === 0x17
    ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text)
    : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (!m) throw new Error('data della CRL non valida');
  let year = Number(m[1]);
  if (tag === 0x17) year += year >= 50 ? 1900 : 2000; // RFC 5280, 4.1.2.5.1
  return new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])));
}

/**
 * Data di scadenza (nextUpdate) di una CRL in formato PEM (RFC 5280, 5.1).
 *
 * Legge solo la struttura TBSCertList: versione facoltativa, algoritmo di
 * firma, emittente, thisUpdate e nextUpdate.
 * @param {string} pem
 * @returns {Date|null} null se la CRL non indica nextUpdate
 * @throws {Error} Se il PEM non contiene una CRL leggibile.
 */
export function crlNextUpdate(pem) {
  const m = /-----BEGIN X509 CRL-----([\s\S]+?)-----END X509 CRL-----/.exec(pem);
  if (!m) throw new Error('il file non contiene una CRL in formato PEM');
  const der = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
  const list = readTlv(der, 0);
  const tbs = readTlv(der, list.start);
  let pos = tbs.start;
  let el = readTlv(der, pos);
  if (el.tag === 0x02) { // versione
    pos = el.end;
    el = readTlv(der, pos);
  }
  pos = el.end; // algoritmo di firma
  pos = readTlv(der, pos).end; // emittente
  pos = readTlv(der, pos).end; // thisUpdate
  if (pos >= tbs.end) return null;
  const next = readTlv(der, pos);
  if (next.tag !== 0x17 && next.tag !== 0x18) return null;
  return derTime(next.tag, der.subarray(next.start, next.end).toString('ascii'));
}

/**
 * Giorni (con decimali) che mancano a una data; negativi se è passata.
 * @param {Date} date
 * @param {number} now millisecondi
 * @returns {number}
 */
export function daysUntil(date, now) {
  return (date.getTime() - now) / DAY_MS;
}

/**
 * Valuta una scadenza: errore se passata, attenzione se vicina.
 * @param {string} what descrizione, per esempio "certificato del broker"
 * @param {Date} date
 * @param {number} now
 * @param {string} fix comando o azione per rinnovare
 * @returns {Result}
 */
export function checkExpiry(what, date, now, fix) {
  const days = daysUntil(date, now);
  const when = date.toISOString().slice(0, 10);
  if (days < 0) return error(`${what}: scadenza superata il ${when}: ${fix}`);
  if (days < WARN_DAYS) return warn(`${what}: scade fra ${Math.floor(days)} giorni (${when}): ${fix}`);
  return ok(`${what}: scade il ${when}`);
}

/**
 * Confronta due chiavi pubbliche in PEM (stessa chiave anche con formattazione diversa).
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function samePublicKey(a, b) {
  const der = (pem) => createPublicKey(pem).export({ type: 'spki', format: 'der' });
  return der(a).equals(der(b));
}

/**
 * Controlli sul Raspberry Pi, a partire da ciò che il Pi ha riportato via SSH.
 *
 * @param {object} args
 * @param {string} args.gatewayId gateway atteso
 * @param {object} args.report risposta del Pi (vedi PI_REPORT_SCRIPT in scripts/preflight.js)
 * @param {string|null} args.caPem certificato della CA mTLS di questo PC, se c'è
 * @param {string|null} args.policyPublicPem chiave pubblica delle policy di questo PC, se c'è
 * @param {boolean} args.managed true se questo PC gestisce la policy del gateway
 * @param {number} args.now millisecondi
 * @returns {Result[]}
 */
export function evaluatePi({ gatewayId, report, caPem, policyPublicPem, managed, now }) {
  const results = [];

  if (report.gateway_id !== gatewayId) {
    results.push(error(`il Pi dichiara GATEWAY_ID=${report.gateway_id ?? '(assente)'}, non ${gatewayId}: indirizzo o cartella sbagliati`));
  } else {
    results.push(ok(`il Pi è ${gatewayId}`));
  }

  const skew = Math.round(Number(report.epoch) * 1000 - now);
  if (!Number.isFinite(skew) || Math.abs(skew) > MAX_CLOCK_SKEW_MS) {
    results.push(error(`l'ora del Pi differisce da quella del PC di ${Math.round(skew / 1000)} s: collegare il Pi alla rete e attendere la sincronizzazione (con l'ora sbagliata il varco nega l'accesso)`));
  } else if (report.ntp !== 'yes') {
    results.push(warn(`ora del Pi corretta (scarto ${Math.round(skew / 1000)} s) ma non sincronizzata via rete: dopo un riavvio senza rete potrebbe essere sbagliata`));
  } else {
    results.push(ok(`ora del Pi sincronizzata (scarto ${Math.round(skew / 1000)} s)`));
  }

  if (report.service === 'active') results.push(ok('servizio ac-gateway attivo'));
  else results.push(error(`servizio ac-gateway non attivo (${report.service || 'stato sconosciuto'}): sudo systemctl start ac-gateway.service`));

  results.push(ok(`il Pi si collega al broker ${report.mqtt_host ?? '?'}:${report.mqtt_port ?? '?'} (deve essere l'indirizzo di questo PC)`));

  if (!report.tls) {
    results.push(warn('il Pi si collega senza mTLS (MQTT_TLS_ENABLED non attivo)'));
  } else {
    if (caPem && report.ca_pem) {
      const caPi = new X509Certificate(report.ca_pem);
      const caPc = new X509Certificate(caPem);
      if (caPi.fingerprint256 !== caPc.fingerprint256) {
        results.push(error('la CA mTLS del Pi non è quella di questo PC: il broker di questo PC non accetterà il Pi'));
      } else {
        results.push(ok('CA mTLS del Pi uguale a quella di questo PC'));
      }
    } else {
      results.push(warn('CA mTLS non confrontabile (manca sul Pi o su questo PC)'));
    }
    if (report.client_cert_pem) {
      const cert = new X509Certificate(report.client_cert_pem);
      if (caPem && !cert.verify(new X509Certificate(caPem).publicKey)) {
        results.push(error('il certificato mTLS del Pi non è firmato dalla CA di questo PC'));
      }
      results.push(checkExpiry(`certificato mTLS di ${gatewayId}`, new Date(cert.validTo), now, `bash scripts/pki-mtls.sh issue ${gatewayId} e copiarlo sul Pi`));
    } else {
      results.push(warn('certificato mTLS del Pi non leggibile'));
    }
  }

  if (!report.policy_pub_pem) {
    results.push(managed
      ? error('il Pi non ha POLICY_PUBLIC_KEY: rifiuterà le policy firmate da questo PC')
      : warn('il Pi non ha POLICY_PUBLIC_KEY: accetta solo la policy locale'));
  } else if (policyPublicPem && !samePublicKey(report.policy_pub_pem, policyPublicPem)) {
    results.push(error('la chiave pubblica delle policy sul Pi non è quella di questo PC: il Pi rifiuterà le policy (firma ES256 non valida)'));
  } else if (policyPublicPem) {
    results.push(ok('chiave pubblica delle policy del Pi uguale a quella di questo PC'));
  }

  const policy = report.policy;
  if (!policy) {
    results.push(error(`nessuna policy nel database del Pi${report.db_error ? ` (${report.db_error})` : ''}`));
  } else {
    const expires = new Date(policy.expires_at);
    const hours = (expires.getTime() - now) / 3_600_000;
    if (!(hours > 0)) {
      results.push(error(`policy del Pi scaduta il ${policy.expires_at}: il varco nega ogni accesso`));
    } else if (policy.version >= BACKEND_POLICY_VERSION_MIN) {
      results.push(ok(`policy firmata dal backend, versione ${policy.version}, valida ancora ${Math.floor(hours)} ore`));
    } else if (managed) {
      results.push(warn(`il Pi usa ancora la policy locale (versione ${policy.version}): il backend non l'ha ancora consegnata; con il backend acceso arriva entro 10 secondi`));
    } else {
      const fix = 'npm run policy -- import-from-pi per il rinnovo automatico';
      results.push(hours < 24
        ? warn(`policy locale (versione ${policy.version}) scade fra ${Math.floor(hours)} ore: ${fix}`)
        : ok(`policy locale (versione ${policy.version}), valida ancora ${Math.floor(hours)} ore; ${fix}`));
    }
  }

  return results;
}
