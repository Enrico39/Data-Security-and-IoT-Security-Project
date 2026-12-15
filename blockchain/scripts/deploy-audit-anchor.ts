/**
 * @file Installa il contratto AuditAnchor sulla rete indicata con --network.
 *
 * Uso, dalla cartella blockchain, con la rete Besu avviata:
 *
 *     (set -a; . ../backend/.env; set +a; npx hardhat run scripts/deploy-audit-anchor.ts --network besu)
 *
 * La subshell fra parentesi carica le variabili di backend/.env (URL della
 * rete e chiavi degli account) solo per questo comando.
 *
 * Account usati, nell'ordine di hardhat.config.ts:
 * - il primo (BESU_ADMIN_PRIVATE_KEY) installa il contratto, ne amministra
 *   ruoli e finalità e dichiara le finalità di accesso ammesse (audit di
 *   sicurezza e diritto di accesso dell'interessato);
 * - il secondo (BESU_PUBLISHER_PRIVATE_KEY) riceve PUBLISHER_ROLE: è
 *   l'account con cui il backend registrerà lotti, cancellazioni e accessi.
 *
 * La durata delle finestre si può cambiare con ANCHOR_WINDOW_SECONDS
 * (predefinita 3600, un'ora). L'indirizzo stampato va scritto in
 * backend/.env come ANCHOR_ADDRESS.
 */

import { network } from "hardhat";

const { ethers } = await network.getOrCreate();

/**
 * Finalità ammesse al momento dell'installazione (registro dei trattamenti,
 * art. 30): indagini di sicurezza e risposte al diritto di accesso (art. 15).
 * Su un contratto già installato si aggiungono con scripts/allow-purpose.ts.
 */
const INITIAL_PURPOSES = ["AUDIT_SICUREZZA", "DIRITTO_ACCESSO"];

const [admin, publisher] = await ethers.getSigners();
const windowSeconds = BigInt(process.env.ANCHOR_WINDOW_SECONDS ?? "3600");

const anchor = await ethers.deployContract("AuditAnchor", [
  admin.address,
  publisher.address,
  windowSeconds,
]);
await anchor.waitForDeployment();

for (const purpose of INITIAL_PURPOSES) {
  await (await anchor.connect(admin).setPurpose(ethers.encodeBytes32String(purpose), true)).wait();
}

console.log(`AuditAnchor installato: ${await anchor.getAddress()}`);
console.log(`Amministratore: ${admin.address}`);
console.log(`Publisher (backend): ${publisher.address}`);
console.log(`Finestra: ${windowSeconds} s; finalità ammesse: ${INITIAL_PURPOSES.join(", ")}`);
