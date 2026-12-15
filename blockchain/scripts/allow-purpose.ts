/**
 * @file Ammette una finalità di accesso su un contratto AuditAnchor già installato.
 *
 * Uso, dalla cartella blockchain, con la rete Besu avviata:
 *
 *     (set -a; . ../backend/.env; set +a; PURPOSE=DIRITTO_ACCESSO npx hardhat run scripts/allow-purpose.ts --network besu)
 *
 * Serve sui contratti installati prima che la finalità DIRITTO_ACCESSO fosse
 * fra quelle iniziali di deploy-audit-anchor.ts: senza, il backend rifiuta
 * le estrazioni per il diritto di accesso dell'interessato. Ammettere una
 * finalità è un atto dell'amministratore del contratto
 * (BESU_ADMIN_PRIVATE_KEY, primo account di hardhat.config.ts) e resta
 * registrato sulla catena con l'evento PurposeSet.
 *
 * Sono ammesse solo le finalità previste dal registro dei trattamenti.
 */

import { network } from "hardhat";

const { ethers } = await network.getOrCreate();

/** Finalità previste dal registro dei trattamenti: le sole che lo script accetta. */
const KNOWN_PURPOSES = ["AUDIT_SICUREZZA", "DIRITTO_ACCESSO"];

const purpose = process.env.PURPOSE ?? "";
if (!KNOWN_PURPOSES.includes(purpose)) {
  throw new Error(`PURPOSE deve essere una di: ${KNOWN_PURPOSES.join(", ")}`);
}
const address = process.env.ANCHOR_ADDRESS;
if (!address) throw new Error("manca ANCHOR_ADDRESS (backend/.env)");

const [admin] = await ethers.getSigners();
const anchor = await ethers.getContractAt("AuditAnchor", address, admin);
const encoded = ethers.encodeBytes32String(purpose);

if (await anchor.isPurposeAllowed(encoded)) {
  console.log(`La finalità ${purpose} è già ammessa su ${address}: nulla da fare.`);
} else {
  await (await anchor.setPurpose(encoded, true)).wait();
  console.log(`Finalità ${purpose} ammessa su ${address} (amministratore ${admin.address}).`);
}
