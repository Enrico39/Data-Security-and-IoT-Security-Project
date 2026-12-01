/**
 * @file Collaudo del contratto AuditAnchor sulla rete Besu.
 *
 * Uso, dalla cartella blockchain, dopo deploy-audit-anchor.ts e dopo aver
 * scritto ANCHOR_ADDRESS in backend/.env:
 *
 *     (set -a; . ../backend/.env; set +a; npx hardhat run scripts/check-besu.ts --network besu)
 *
 * Con dati fittizi, esegue con l'account del backend il ciclo di vita di un
 * lotto: registrazione del commitment, notifica di un accesso con finalità e
 * ruolo, cancellazione. Infine prova a inviare una transazione da un account
 * creato al momento e verifica che il nodo la respinga, perché l'account non
 * è nella lista degli account ammessi (permissioning della rete Besu).
 *
 * Ogni esecuzione aggiunge un lotto di prova al registro: va usato solo sulla
 * rete di sviluppo.
 */

import { network } from "hardhat";

const { ethers } = await network.getOrCreate();

const address = process.env.ANCHOR_ADDRESS;
if (!address) throw new Error("ANCHOR_ADDRESS mancante in backend/.env");

const [, publisher] = await ethers.getSigners();
const anchor = await ethers.getContractAt("AuditAnchor", address, publisher);

/** Numero di controlli falliti. */
let failures = 0;

/**
 * Stampa l'esito di un controllo e annota un eventuale fallimento.
 * @param description Descrizione del controllo.
 * @param ok Esito.
 */
function check(description: string, ok: boolean): void {
  console.log(`${ok ? "OK    " : "ERRORE"} ${description}`);
  if (!ok) failures += 1;
}

// Finestra appena chiusa: quella precedente al blocco più recente.
const windowSeconds = await anchor.windowSeconds();
const latest = await ethers.provider.getBlock("latest");
const windowId = BigInt(latest!.timestamp) / windowSeconds - 1n;

// Commitment di prova calcolato come farà il backend (docs/event-schema.md §8).
const nonce = ethers.hexlify(ethers.randomBytes(32));
const root = ethers.sha256(ethers.toUtf8Bytes("radice-di-prova"));
const commitment = ethers.sha256(
  ethers.solidityPacked(["uint8", "bytes32", "bytes32", "uint32", "uint64"], [2, nonce, root, 3, windowId]),
);

const batchId = await anchor.nextBatchId();
await (await anchor.anchorBatch(batchId, commitment, windowId)).wait();
check(`lotto ${batchId} registrato nella finestra ${windowId}`, (await anchor.getBatch(batchId)).status === 1n);

const receipt = await (
  await anchor.notifyAccess(
    batchId,
    ethers.encodeBytes32String("AUDIT_SICUREZZA"),
    ethers.encodeBytes32String("AUDITOR"),
  )
).wait();
check("accesso notificato con finalità AUDIT_SICUREZZA e ruolo AUDITOR", receipt!.logs.length === 1);

await (await anchor.eraseBatch(batchId)).wait();
check("lotto dichiarato cancellato", (await anchor.getBatch(batchId)).status === 2n);

const intruder = ethers.Wallet.createRandom().connect(ethers.provider);
try {
  await intruder.sendTransaction({ to: intruder.address, value: 0n, gasPrice: 0n });
  check("transazione da un account non ammesso respinta", false);
} catch (error) {
  const message = (error as { shortMessage?: string; message: string });
  console.log(`       risposta del nodo: ${message.shortMessage ?? message.message}`);
  check("transazione da un account non ammesso respinta", true);
}

console.log(failures === 0 ? "\nCollaudo superato." : `\n${failures} controlli falliti.`);
process.exitCode = failures === 0 ? 0 : 1;
