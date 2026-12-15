/**
 * @file Collegamento al contratto AuditAnchor sulla rete Besu.
 *
 * Il backend usa solo l'account publisher (BESU_PUBLISHER_PRIVATE_KEY): non
 * conosce la chiave dell'amministratore, quindi non può cambiare ruoli né
 * finalità del registro (privilegio minimo).
 *
 * L'ABI è scritta qui in forma leggibile e contiene solo le funzioni usate,
 * così il backend non dipende dai file compilati della cartella blockchain/.
 * Deve restare coerente con blockchain/contracts/AuditAnchor.sol.
 */

import { Contract, JsonRpcProvider, Wallet, encodeBytes32String } from 'ethers';

const AUDIT_ANCHOR_ABI = [
  'function PUBLISHER_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function windowSeconds() view returns (uint64)',
  'function nextBatchId() view returns (uint64)',
  'function getBatch(uint64 batchId) view returns (tuple(bytes32 commitment, uint64 windowId, uint64 anchoredAt, uint64 erasedAt, uint8 status))',
  'function anchorBatch(uint64 batchId, bytes32 commitment, uint64 windowId)',
  'function eraseBatch(uint64 batchId)',
  'function notifyAccess(uint64 batchId, bytes32 purpose, bytes32 actorRole)',
  'function isPurposeAllowed(bytes32 purpose) view returns (bool)',
];

/** Stato di un lotto nel contratto (enum BatchStatus). */
export const BATCH_STATUS = { 0: 'none', 1: 'active', 2: 'erased' };

/**
 * Lotto letto dal registro.
 * @typedef {object} OnChainBatch
 * @property {string} commitment - Hex con prefisso 0x.
 * @property {bigint} windowId
 * @property {bigint} anchoredAt - Secondi Unix.
 * @property {string} status - active o erased.
 */

/**
 * Esito di una transazione confermata.
 * @typedef {object} TxReceipt
 * @property {string} txHash
 * @property {number} blockNumber
 */

/**
 * Interfaccia del registro usata dal backend; nei test è sostituita da una
 * versione in memoria.
 * @typedef {object} AnchorRegistry
 * @property {() => Promise<bigint>} windowSeconds
 * @property {() => Promise<bigint>} nextBatchId
 * @property {(batchId: bigint) => Promise<OnChainBatch>} getBatch
 * @property {(batchId: bigint, commitment: string, windowId: bigint) => Promise<TxReceipt>} anchorBatch
 * @property {(batchId: bigint) => Promise<TxReceipt>} eraseBatch
 * @property {(batchId: bigint, purpose: string, actorRole: string) => Promise<TxReceipt>} notifyAccess
 */

/** @implements {AnchorRegistry} */
export class BesuAnchorRegistry {
  /**
   * @param {{ rpcUrl: string, publisherKey: string, address: string }} options
   */
  constructor({ rpcUrl, publisherKey, address }) {
    // staticNetwork evita richieste ripetute di identificazione della rete.
    this.provider = new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true });
    this.wallet = new Wallet(publisherKey, this.provider);
    this.contract = new Contract(address, AUDIT_ANCHOR_ABI, this.wallet);
  }

  /** Indirizzo pubblico dell'account publisher. */
  get publisherAddress() {
    return this.wallet.address;
  }

  /**
   * Controlla che l'account configurato abbia PUBLISHER_ROLE.
   * @returns {Promise<boolean>}
   */
  async isPublisher() {
    const role = await this.contract.PUBLISHER_ROLE();
    return this.contract.hasRole(role, this.wallet.address);
  }

  /** @returns {Promise<bigint>} */
  async windowSeconds() {
    return this.contract.windowSeconds();
  }

  /** @returns {Promise<bigint>} */
  async nextBatchId() {
    return this.contract.nextBatchId();
  }

  /**
   * @param {bigint} batchId
   * @returns {Promise<OnChainBatch>}
   */
  async getBatch(batchId) {
    const b = await this.contract.getBatch(batchId);
    return {
      commitment: b.commitment,
      windowId: b.windowId,
      anchoredAt: b.anchoredAt,
      status: BATCH_STATUS[Number(b.status)],
    };
  }

  /**
   * Invia una transazione e ne attende la conferma. Sulla rete privata il
   * gas costa zero (genesis con zeroBaseFee e nodo con --min-gas-price=0).
   * @param {string} method
   * @param {unknown[]} args
   * @returns {Promise<TxReceipt>}
   */
  async #send(method, args) {
    const tx = await this.contract[method](...args, { gasPrice: 0n });
    const receipt = await tx.wait(1);
    if (receipt?.status !== 1) throw new Error(`transazione ${method} non riuscita`);
    return { txHash: receipt.hash, blockNumber: receipt.blockNumber };
  }

  /**
   * @param {bigint} batchId
   * @param {string} commitment - Hex con prefisso 0x.
   * @param {bigint} windowId
   * @returns {Promise<TxReceipt>}
   */
  async anchorBatch(batchId, commitment, windowId) {
    return this.#send('anchorBatch', [batchId, commitment, windowId]);
  }

  /**
   * Dichiara cancellato un lotto: da chiamare solo dopo aver eliminato
   * eventi e nonce dal database.
   * @param {bigint} batchId
   * @returns {Promise<TxReceipt>}
   */
  async eraseBatch(batchId) {
    return this.#send('eraseBatch', [batchId]);
  }

  /**
   * @param {bigint} batchId
   * @param {string} purpose - Stringa breve, per esempio AUDIT_SICUREZZA.
   * @param {string} actorRole - Stringa breve, per esempio AUDITOR.
   * @returns {Promise<TxReceipt>}
   */
  async notifyAccess(batchId, purpose, actorRole) {
    return this.#send('notifyAccess', [batchId, encodeBytes32String(purpose), encodeBytes32String(actorRole)]);
  }

  /**
   * Vero se la finalità è ammessa dal contratto (setPurpose dell'amministratore).
   * @param {string} purpose
   * @returns {Promise<boolean>}
   */
  async isPurposeAllowed(purpose) {
    return this.contract.isPurposeAllowed(encodeBytes32String(purpose));
  }
}
