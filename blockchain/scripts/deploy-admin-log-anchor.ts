/**
 * @file Installa il contratto AdminLogAnchor sulla rete indicata con --network.
 *
 * Uso, dalla cartella blockchain, con la rete Besu avviata:
 *
 *     (set -a; . ../backend/.env; set +a; npx hardhat run scripts/deploy-admin-log-anchor.ts --network besu)
 *
 * La subshell fra parentesi carica le variabili di backend/.env (URL della
 * rete e chiavi degli account) solo per questo comando.
 *
 * Account usati, nell'ordine di hardhat.config.ts, come per AuditAnchor:
 * - il primo (BESU_ADMIN_PRIVATE_KEY) installa il contratto e ne amministra i ruoli;
 * - il secondo (BESU_PUBLISHER_PRIVATE_KEY) riceve PUBLISHER_ROLE: è
 *   l'account con cui la raccolta del registro degli amministratori
 *   (npm run admin-log) registrerà le teste.
 *
 * Il contratto è facoltativo e separato da AuditAnchor, che non cambia.
 * L'indirizzo stampato va scritto in backend/.env come ADMIN_LOG_ANCHOR_ADDRESS.
 */

import { network } from "hardhat";

const { ethers } = await network.getOrCreate();

const [admin, publisher] = await ethers.getSigners();

const anchor = await ethers.deployContract("AdminLogAnchor", [admin.address, publisher.address]);
await anchor.waitForDeployment();

console.log(`AdminLogAnchor installato: ${await anchor.getAddress()}`);
console.log(`Amministratore: ${admin.address}`);
console.log(`Publisher (raccolta del registro degli amministratori): ${publisher.address}`);
console.log("Aggiungere a backend/.env la riga:");
console.log(`ADMIN_LOG_ANCHOR_ADDRESS=${await anchor.getAddress()}`);
