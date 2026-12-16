/**
 * @file Misura il gas consumato dalle funzioni di AuditAnchor e AdminLogAnchor.
 *
 * Gira sulla rete simulata di Hardhat, senza Besu: il gas è una misura del
 * calcolo eseguito dalla macchina virtuale e dipende solo dal codice del
 * contratto e dai dati della transazione, quindi vale anche per Besu (dove il
 * prezzo del gas è zero e il gas serve solo a limitare il calcolo).
 *
 * Che cosa misura:
 * - l'installazione dei due contratti;
 * - setPurpose (ammissione di una finalità);
 * - anchorBatch per N lotti consecutivi, per vedere se il costo cresce con il
 *   numero di lotti già registrati (non deve: niente cicli né elenchi che
 *   crescono, quindi nessun rischio di esaurire il gas col passare del tempo);
 * - notifyAccess sul primo, sul lotto centrale e sull'ultimo lotto;
 * - eraseBatch per gli N lotti;
 * - anchorHead per N teste del registro degli amministratori.
 *
 * Commitment e nonce sono casuali: il gas non dipende dal loro valore.
 *
 * Uso, dalla cartella blockchain:
 *     npx hardhat run scripts/misura-gas.ts
 * Numero di lotti (predefinito 200): variabile d'ambiente MISURE_LOTTI.
 *
 * Scrive docs/relazione/analisi/dati/gas.csv con le colonne
 * contratto, funzione, indice, gas.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { network } from "hardhat";

const connessione = await network.create();
const { ethers, networkHelpers } = connessione;

// Besu (backend/scripts/setup-besu.sh) attiva tutte le regole fino a Osaka:
// la rete simulata deve usare le stesse, perché il costo in gas dipende da esse.
const HARDFORK_BESU = "osaka";
const hardfork = String((connessione.networkConfig as { hardfork?: string }).hardfork ?? "");
if (hardfork !== HARDFORK_BESU) {
  throw new Error(`la rete simulata usa le regole ${hardfork}, Besu usa ${HARDFORK_BESU}: aggiornare lo script`);
}

/** Numero di lotti e di teste da registrare. */
const N = Number(process.env.MISURE_LOTTI ?? 200);
if (!Number.isInteger(N) || N < 3) throw new Error("MISURE_LOTTI deve essere un intero >= 3");

/** Durata delle finestre: un'ora, come in esercizio. */
const WINDOW = 3600n;
const AUDIT = ethers.encodeBytes32String("AUDIT_SICUREZZA");
const AUDITOR = ethers.encodeBytes32String("AUDITOR");

const QUI = dirname(fileURLToPath(import.meta.url));
const USCITA = join(QUI, "..", "..", "docs", "relazione", "analisi", "dati", "gas.csv");

/** Righe del file CSV: [contratto, funzione, indice, gas]. */
const righe: Array<[string, string, number, bigint]> = [];

/**
 * Attende la conferma di una transazione e ne annota il gas usato.
 * @param contratto nome del contratto
 * @param funzione nome della funzione chiamata
 * @param indice indice del lotto o della testa (0 se non applicabile)
 * @param tx transazione inviata
 */
async function annota(contratto: string, funzione: string, indice: number, tx: { wait: () => Promise<unknown> }) {
  const ricevuta = (await tx.wait()) as { gasUsed: bigint } | null;
  if (ricevuta === null) throw new Error(`${funzione}: nessuna ricevuta`);
  righe.push([contratto, funzione, indice, ricevuta.gasUsed]);
}

/** Commitment casuale di 32 byte, diverso da zero. */
function commitmentCasuale(): string {
  return ethers.sha256(ethers.randomBytes(32));
}

const [admin, publisher] = await ethers.getSigners();

// --- AuditAnchor ---------------------------------------------------------
const audit = await ethers.deployContract("AuditAnchor", [admin.address, publisher.address, WINDOW]);
await annota("AuditAnchor", "installazione", 0, audit.deploymentTransaction()!);
await annota("AuditAnchor", "setPurpose", 0, await audit.connect(admin).setPurpose(AUDIT, true));

// Porta il tempo avanti di N + 2 finestre, così esistono N finestre già chiuse.
await networkHelpers.time.increase(BigInt(N + 2) * WINDOW);
const finestraCorrente = BigInt(await networkHelpers.time.latest()) / WINDOW;
const primaFinestra = finestraCorrente - BigInt(N) - 1n;

for (let i = 0; i < N; i++) {
  const tx = await audit.connect(publisher).anchorBatch(i, commitmentCasuale(), primaFinestra + BigInt(i));
  await annota("AuditAnchor", "anchorBatch", i, tx);
}
for (const i of [0, Math.floor(N / 2), N - 1]) {
  await annota("AuditAnchor", "notifyAccess", i, await audit.connect(publisher).notifyAccess(i, AUDIT, AUDITOR));
}
for (let i = 0; i < N; i++) {
  await annota("AuditAnchor", "eraseBatch", i, await audit.connect(publisher).eraseBatch(i));
}

// --- AdminLogAnchor ------------------------------------------------------
const adminLog = await ethers.deployContract("AdminLogAnchor", [admin.address, publisher.address]);
await annota("AdminLogAnchor", "installazione", 0, adminLog.deploymentTransaction()!);
for (let i = 0; i < N; i++) {
  await annota("AdminLogAnchor", "anchorHead", i, await adminLog.connect(publisher).anchorHead(i, commitmentCasuale()));
}

// --- Uscita --------------------------------------------------------------
mkdirSync(dirname(USCITA), { recursive: true });
const csv = ["contratto,funzione,indice,gas", ...righe.map((r) => r.join(","))].join("\n") + "\n";
writeFileSync(USCITA, csv);

// Riepilogo a schermo: minimo e massimo per funzione.
const gruppi = new Map<string, bigint[]>();
for (const [contratto, funzione, , gas] of righe) {
  const chiave = `${contratto}.${funzione}`;
  gruppi.set(chiave, [...(gruppi.get(chiave) ?? []), gas]);
}
console.log(`Regole del gas: ${hardfork}, come la genesi di Besu. Lotti e teste registrati: ${N}`);
for (const [chiave, valori] of gruppi) {
  const min = valori.reduce((a, b) => (b < a ? b : a));
  const max = valori.reduce((a, b) => (b > a ? b : a));
  console.log(`${chiave.padEnd(32)} chiamate ${String(valori.length).padStart(4)}  gas min ${min}  max ${max}`);
}
console.log(`Scritto ${USCITA}`);
