/**
 * @file Ancoraggio su Besu della testa del registro degli amministratori.
 *
 * La catena di hash del registro (src/admin-log.js) rileva voci modificate,
 * riordinate o tolte all'inizio e in mezzo, ma non la cancellazione delle
 * ultime voci. Per chiudere questo punto, dopo ogni raccolta la testa del
 * registro (numero e hash dell'ultima voce) viene registrata sul contratto
 * AdminLogAnchor (blockchain/contracts/AdminLogAnchor.sol) come commitment:
 *
 *     commitment = SHA-256(0x03 || nonce || numero a 64 bit || hash della voce)
 *
 * Il nonce (32 byte casuali) resta solo sul server, nello stato della
 * raccolta: on-chain non va nulla di ricollegabile agli accessi. Il byte 0x03
 * distingue questo commitment da quello dei lotti di eventi (0x02).
 *
 * Ogni testa registrata è annotata nello stato locale (`anchors`). La
 * verifica controlla che:
 * - le teste su Besu e quelle annotate siano le stesse, una per una;
 * - ogni testa non ancora scaduta si ricalcoli dalla voce del registro con
 *   lo stesso numero: se la voce manca, qualcuno ha cancellato voci già
 *   ancorate;
 * - le teste dichiarate scadute siano davvero vecchie.
 *
 * Alla cancellazione a scadenza delle voci si cancellano anche i nonce
 * delle teste corrispondenti (come per i lotti di eventi).
 *
 * Restano scoperte solo le voci aggiunte dopo l'ultima testa ancorata, cioè
 * al massimo quelle di un intervallo di raccolta.
 */

import { createHash, randomBytes } from 'node:crypto';

import { Contract, JsonRpcProvider, Wallet } from 'ethers';

/**
 * ABI del contratto, solo con le funzioni usate. Deve restare coerente con
 * blockchain/contracts/AdminLogAnchor.sol.
 */
const ADMIN_LOG_ANCHOR_ABI = [
  'function PUBLISHER_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function headCount() view returns (uint64)',
  'function getHead(uint64 index) view returns (tuple(bytes32 commitment, uint64 anchoredAt))',
  'function anchorHead(uint64 index, bytes32 commitment)',
];

/** Margine per le teste scadute: la testa si ancora dopo la voce, al più un giorno dopo. */
const PRUNE_MARGIN_S = 24 * 3600;

/**
 * Attesa massima della conferma di una transazione. Senza limite, una
 * transazione scavalcata (stesso account usato dal backend nello stesso
 * istante) terrebbe ferma la raccolta per sempre.
 */
const TX_TIMEOUT_MS = 60_000;

/**
 * Commitment di una testa del registro.
 * @param {string} nonceHex - 32 byte in esadecimale.
 * @param {number} seq - Numero della voce.
 * @param {string} entryHash - Hash della voce, 32 byte in esadecimale.
 * @returns {string} Esadecimale con prefisso 0x.
 */
export function headCommitment(nonceHex, seq, entryHash) {
  const nonce = Buffer.from(nonceHex, 'hex');
  const hash = Buffer.from(entryHash, 'hex');
  if (nonce.length !== 32 || hash.length !== 32) throw new Error('nonce e hash devono essere di 32 byte');
  const seqBytes = Buffer.alloc(8);
  seqBytes.writeBigUInt64BE(BigInt(seq));
  const digest = createHash('sha256').update(Buffer.concat([Buffer.from([0x03]), nonce, seqBytes, hash])).digest();
  return `0x${digest.toString('hex')}`;
}

/**
 * Collegamento al contratto AdminLogAnchor con l'account publisher.
 */
export class BesuAdminLogAnchor {
  /**
   * @param {{ rpcUrl: string, publisherKey: string, address: string }} options
   */
  constructor({ rpcUrl, publisherKey, address }) {
    this.provider = new JsonRpcProvider(rpcUrl, undefined, { staticNetwork: true });
    this.wallet = new Wallet(publisherKey, this.provider);
    this.contract = new Contract(address, ADMIN_LOG_ANCHOR_ABI, this.wallet);
  }

  /**
   * Chiude la connessione: senza, se Besu non risponde, il provider
   * continuerebbe a riprovare e il processo non terminerebbe.
   */
  close() {
    this.provider.destroy();
  }

  /** @returns {Promise<boolean>} Vero se l'account ha PUBLISHER_ROLE. */
  async isPublisher() {
    return this.contract.hasRole(await this.contract.PUBLISHER_ROLE(), this.wallet.address);
  }

  /** @returns {Promise<number>} Teste registrate. */
  async headCount() {
    return Number(await this.contract.headCount());
  }

  /**
   * @param {number} index
   * @returns {Promise<{ commitment: string, anchoredAt: number }>}
   */
  async getHead(index) {
    const h = await this.contract.getHead(BigInt(index));
    return { commitment: h.commitment.toLowerCase(), anchoredAt: Number(h.anchoredAt) };
  }

  /**
   * Registra una testa e ne attende la conferma, al più TX_TIMEOUT_MS. Il
   * backend usa lo stesso account per i lotti di eventi: se le due
   * transazioni partono insieme, una può essere rifiutata o scavalcata; in
   * quel caso si riprova fino a tre volte con la stessa testa. Se una
   * transazione precedente viene inclusa più tardi, la nuova è rifiutata
   * dal contratto come doppione e la testa risulta comunque registrata.
   * @param {number} index
   * @param {string} commitment
   * @returns {Promise<{ txHash: string, blockNumber: number }>}
   */
  async anchorHead(index, commitment) {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const tx = await this.contract.anchorHead(BigInt(index), commitment, { gasPrice: 0n });
        const receipt = await tx.wait(1, TX_TIMEOUT_MS);
        if (receipt?.status !== 1) throw new Error('transazione anchorHead non riuscita');
        return { txHash: receipt.hash, blockNumber: receipt.blockNumber };
      } catch (err) {
        lastError = err;
        // Se nel frattempo la testa risulta registrata, l'invio era andato a buon fine.
        if (await this.headCount() > index) {
          const head = await this.getHead(index);
          if (head.commitment === commitment.toLowerCase()) return { txHash: null, blockNumber: null };
          throw new Error(`la testa ${index} su Besu ha un commitment diverso da quello inviato`);
        }
        await new Promise((r) => { setTimeout(r, 2000 * attempt); });
      }
    }
    throw lastError;
  }
}

/**
 * Teste annotate nello stato locale.
 * @typedef {{ index: number, seq: number, nonce: string|null, commitment: string, status: 'pending'|'confirmed' }} Anchor
 */

/**
 * Cancella i nonce delle teste le cui voci sono state cancellate a scadenza.
 * @param {Anchor[]} anchors
 * @param {{ seq: number }} checkpoint - Ultima voce cancellata.
 * @returns {Anchor[]}
 */
export function shredPrunedAnchors(anchors, checkpoint) {
  return anchors.map((a) => (a.seq <= checkpoint.seq && a.nonce !== null ? { ...a, nonce: null } : a));
}

/**
 * Completa le teste rimaste in sospeso dopo un'interruzione o un invio non
 * confermato: se su Besu c'è la stessa testa, la conferma; se non c'è, la
 * lascia in sospeso, da inviare di nuovo identica; se c'è una testa
 * diversa, si ferma.
 * @param {Anchor[]} anchors
 * @param {BesuAdminLogAnchor} registry
 * @returns {Promise<Anchor[]>}
 */
export async function reconcilePending(anchors, registry) {
  const count = await registry.headCount();
  const out = [];
  for (const a of anchors) {
    if (a.status !== 'pending') {
      out.push(a);
    } else if (a.index < count) {
      const head = await registry.getHead(a.index);
      if (head.commitment !== a.commitment.toLowerCase()) {
        throw new Error(`la testa ${a.index} su Besu non è quella annotata localmente: ancoraggio sospeso`);
      }
      out.push({ ...a, status: 'confirmed' });
    } else {
      out.push(a);
    }
  }
  return out;
}

/**
 * Ancora la testa del registro, se ci sono voci nuove dopo l'ultima testa.
 * Prima annota la testa come in sospeso (save), poi la invia, poi la
 * conferma (save): un'interruzione in mezzo si risolve con reconcilePending.
 * @param {{ records: object[], anchors: Anchor[], registry: BesuAdminLogAnchor,
 *   save: (anchors: Anchor[]) => void, nonce?: () => string }} opts
 * @returns {Promise<{ anchors: Anchor[], anchored: Anchor|null }>}
 */
export async function anchorHeadOfLog({ records, anchors, registry, save, nonce = () => randomBytes(32).toString('hex') }) {
  let current = await reconcilePending(anchors, registry);
  save(current);
  // Il controllo si fa a ogni giro, anche senza voci nuove: uno stato locale
  // vecchio o sostituito va segnalato subito.
  const index = await registry.headCount();
  const confirmed = current.filter((a) => a.status === 'confirmed').length;
  const pending = current.filter((a) => a.status === 'pending');
  if (index !== confirmed || pending.length > 1 || (pending.length === 1 && pending[0].index !== index)) {
    throw new Error(`su Besu ci sono ${index} teste, nello stato locale ${confirmed}: ancoraggio sospeso, lanciare --verify`);
  }
  // Una testa rimasta in sospeso si invia di nuovo identica.
  if (pending.length === 1) {
    await registry.anchorHead(index, pending[0].commitment);
    current = current.map((a) => (a.index === index ? { ...a, status: 'confirmed' } : a));
    save(current);
    return { anchors: current, anchored: { ...pending[0], status: 'confirmed' } };
  }
  const last = records.at(-1);
  const lastAnchoredSeq = current.reduce((m, a) => Math.max(m, a.seq), 0);
  if (!last || last.seq <= lastAnchoredSeq) return { anchors: current, anchored: null };

  const n = nonce();
  const anchor = { index, seq: last.seq, nonce: n, commitment: headCommitment(n, last.seq, last.hash), status: 'pending' };
  current = [...current, anchor];
  save(current);
  await registry.anchorHead(index, anchor.commitment);
  current = current.map((a) => (a.index === index ? { ...a, status: 'confirmed' } : a));
  save(current);
  return { anchors: current, anchored: { ...anchor, status: 'confirmed' } };
}

/**
 * Verifica il registro contro le teste registrate su Besu.
 * @param {{ records: object[], checkpoint: { seq: number }, anchors: Anchor[],
 *   registry: BesuAdminLogAnchor, now?: Date, retentionDays: number }} opts
 * @returns {Promise<{ chainHeads: number, checked: number, problems: string[] }>}
 */
export async function verifyAgainstChain({ records, checkpoint, anchors, registry, now = new Date(), retentionDays }) {
  const problems = [];
  const chainHeads = await registry.headCount();
  // Le teste in sospeso contano solo se risultano davvero su Besu.
  const known = [];
  for (const a of anchors) {
    if (a.status === 'confirmed') known.push(a);
    else if (a.index < chainHeads && (await registry.getHead(a.index)).commitment === a.commitment.toLowerCase()) known.push(a);
  }
  if (chainHeads !== known.length) {
    problems.push(`su Besu ci sono ${chainHeads} teste, nello stato locale ${known.length}: stato della raccolta perso o sostituito`);
  }
  const bySeq = new Map(records.map((r) => [r.seq, r]));
  const recentLimit = now.getTime() / 1000 - retentionDays * 24 * 3600 + PRUNE_MARGIN_S;
  let checked = 0;
  for (const a of known) {
    if (a.index >= chainHeads) continue;
    const head = await registry.getHead(a.index);
    if (head.commitment !== a.commitment.toLowerCase()) {
      problems.push(`testa ${a.index}: il commitment su Besu è diverso da quello annotato`);
      continue;
    }
    if (a.seq <= checkpoint.seq) {
      // Testa di voci cancellate a scadenza: dev'essere davvero vecchia.
      if (head.anchoredAt > recentLimit) {
        problems.push(`testa ${a.index}: le sue voci risultano cancellate a scadenza, ma è stata ancorata da meno di ${retentionDays} giorni`);
      }
      continue;
    }
    const record = bySeq.get(a.seq);
    if (!record) {
      problems.push(`la voce ${a.seq}, ancorata su Besu (testa ${a.index}), manca nel registro: voci cancellate`);
      continue;
    }
    if (a.nonce === null || headCommitment(a.nonce, a.seq, record.hash) !== head.commitment) {
      problems.push(`la voce ${a.seq} non corrisponde alla testa ${a.index} registrata su Besu`);
      continue;
    }
    checked += 1;
  }
  return { chainHeads, checked, problems };
}
