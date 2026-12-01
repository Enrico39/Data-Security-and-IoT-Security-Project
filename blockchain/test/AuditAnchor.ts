/**
 * @file Test del contratto AuditAnchor.
 *
 * Ogni test parte da un registro appena distribuito sulla rete simulata di
 * Hardhat (fixture), con finestre di un'ora e tre account:
 * - admin: amministra ruoli e finalità;
 * - publisher: il backend, l'unico che registra lotti, cancellazioni e accessi;
 * - outsider: un account qualsiasi, senza ruoli.
 *
 * I test coprono: registrazione autorizzata, rifiuto delle scritture non
 * autorizzate, duplicati e ordine dei lotti, finestre temporali, stato di
 * conservazione, registro degli accessi con finalità dichiarate.
 */

import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

/** Durata delle finestre temporali usata nei test: un'ora. */
const WINDOW = 3600n;

/** Finalità e ruolo di esempio, codificati come stringhe brevi in bytes32. */
const AUDIT = ethers.encodeBytes32String("AUDIT_SICUREZZA");
const UNKNOWN_PURPOSE = ethers.encodeBytes32String("MARKETING");
const AUDITOR = ethers.encodeBytes32String("AUDITOR");

/**
 * Calcola il commitment di un lotto come farà il backend (docs/event-schema.md §8):
 * SHA-256(0x02 || nonce || radice || conteggio a 32 bit || finestra a 64 bit).
 * Il byte 0x02 separa il commitment da foglie (0x00) e nodi (0x01) dell'albero.
 */
function commitment(nonce: string, root: string, count: number, windowId: bigint): string {
  return ethers.sha256(
    ethers.solidityPacked(
      ["uint8", "bytes32", "bytes32", "uint32", "uint64"],
      [2, nonce, root, count, windowId],
    ),
  );
}

/** Radice di Merkle fittizia e nonce casuali di esempio. */
const ROOT = ethers.sha256(ethers.toUtf8Bytes("radice-fittizia"));
const NONCE_A = ethers.hexlify(ethers.randomBytes(32));
const NONCE_B = ethers.hexlify(ethers.randomBytes(32));

/** Indice della finestra che contiene l'ultimo blocco, quindi ancora aperta. */
async function currentWindow(): Promise<bigint> {
  return BigInt(await networkHelpers.time.latest()) / WINDOW;
}

/**
 * Distribuisce un registro nuovo, ammette la finalità di audit e porta il
 * tempo avanti di due ore, così esistono finestre già chiuse da registrare.
 */
async function deployFixture() {
  const [admin, publisher, outsider] = await ethers.getSigners();
  const anchor = await ethers.deployContract("AuditAnchor", [admin.address, publisher.address, WINDOW]);
  await anchor.connect(admin).setPurpose(AUDIT, true);
  await networkHelpers.time.increase(2n * WINDOW);
  const now = await currentWindow();
  const w1 = now - 2n;
  const w2 = now - 1n;
  const commitA = commitment(NONCE_A, ROOT, 42, w1);
  const commitB = commitment(NONCE_B, ROOT, 7, w2);
  const publisherRole = await anchor.PUBLISHER_ROLE();
  const adminRole = await anchor.DEFAULT_ADMIN_ROLE();
  return { anchor, admin, publisher, outsider, publisherRole, adminRole, w1, w2, commitA, commitB };
}

/** Come deployFixture, con il lotto 0 già registrato nella finestra w1. */
async function anchoredFixture() {
  const f = await deployFixture();
  await f.anchor.connect(f.publisher).anchorBatch(0, f.commitA, f.w1);
  return f;
}

describe("AuditAnchor", function () {
  describe("Distribuzione", function () {
    it("assegna ruoli e durata della finestra e parte dal lotto 0", async function () {
      const { anchor, admin, publisher, publisherRole, adminRole } =
        await networkHelpers.loadFixture(deployFixture);

      expect(await anchor.hasRole(adminRole, admin.address)).to.equal(true);
      expect(await anchor.hasRole(publisherRole, publisher.address)).to.equal(true);
      expect(await anchor.hasRole(publisherRole, admin.address)).to.equal(false);
      expect(await anchor.windowSeconds()).to.equal(WINDOW);
      expect(await anchor.nextBatchId()).to.equal(0n);
    });

    it("rifiuta l'indirizzo zero e durate della finestra non valide", async function () {
      const [admin] = await ethers.getSigners();
      const factory = await ethers.getContractFactory("AuditAnchor");

      await expect(factory.deploy(ethers.ZeroAddress, admin.address, WINDOW))
        .to.be.revertedWithCustomError(factory, "ZeroAddress");
      await expect(factory.deploy(admin.address, ethers.ZeroAddress, WINDOW))
        .to.be.revertedWithCustomError(factory, "ZeroAddress");
      await expect(factory.deploy(admin.address, admin.address, 0))
        .to.be.revertedWithCustomError(factory, "InvalidWindowLength");
      await expect(factory.deploy(admin.address, admin.address, 7n * 86400n + 1n))
        .to.be.revertedWithCustomError(factory, "InvalidWindowLength");
    });
  });

  describe("Registrazione dei lotti", function () {
    it("registra un lotto, emette l'evento e conserva solo commitment e finestra", async function () {
      const { anchor, publisher, w1, commitA } = await networkHelpers.loadFixture(deployFixture);

      await expect(anchor.connect(publisher).anchorBatch(0, commitA, w1))
        .to.emit(anchor, "BatchAnchored")
        .withArgs(0n, commitA, w1, publisher.address);

      const batch = await anchor.getBatch(0);
      expect(batch.commitment).to.equal(commitA);
      expect(batch.windowId).to.equal(w1);
      expect(batch.anchoredAt).to.equal(BigInt(await networkHelpers.time.latest()));
      expect(batch.erasedAt).to.equal(0n);
      expect(batch.status).to.equal(1n); // Active
      expect(await anchor.nextBatchId()).to.equal(1n);
      expect(await anchor.findCommitment(commitA)).to.deep.equal([true, 0n]);
      expect(await anchor.findCommitment(ethers.ZeroHash)).to.deep.equal([false, 0n]);
    });

    it("produce commitment diversi per lo stesso contenuto con nonce diversi", async function () {
      const { w1 } = await networkHelpers.loadFixture(deployFixture);
      // Chi possiede gli eventi ma non il nonce non può ricalcolare l'ancora.
      expect(commitment(NONCE_A, ROOT, 42, w1)).to.not.equal(commitment(NONCE_B, ROOT, 42, w1));
    });

    it("rifiuta un commitment nullo", async function () {
      const { anchor, publisher, w1 } = await networkHelpers.loadFixture(deployFixture);
      await expect(anchor.connect(publisher).anchorBatch(0, ethers.ZeroHash, w1))
        .to.be.revertedWithCustomError(anchor, "ZeroCommitment");
    });

    it("segnala un lotto inesistente in lettura", async function () {
      const { anchor } = await networkHelpers.loadFixture(deployFixture);
      await expect(anchor.getBatch(0))
        .to.be.revertedWithCustomError(anchor, "BatchNotFound")
        .withArgs(0n);
    });
  });

  describe("Scritture non autorizzate", function () {
    it("rifiuta registrazione, cancellazione e accessi da un account senza ruolo", async function () {
      const { anchor, outsider, publisherRole, w2, commitB } =
        await networkHelpers.loadFixture(anchoredFixture);

      await expect(anchor.connect(outsider).anchorBatch(1, commitB, w2))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount")
        .withArgs(outsider.address, publisherRole);
      await expect(anchor.connect(outsider).eraseBatch(0))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount");
      await expect(anchor.connect(outsider).notifyAccess(0, AUDIT, AUDITOR))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount");
    });

    it("non permette all'amministratore di registrare lotti (separazione dei compiti)", async function () {
      const { anchor, admin, w1, commitA } = await networkHelpers.loadFixture(deployFixture);
      await expect(anchor.connect(admin).anchorBatch(0, commitA, w1))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount");
    });

    it("non permette al publisher di gestire le finalità", async function () {
      const { anchor, publisher, adminRole } = await networkHelpers.loadFixture(deployFixture);
      await expect(anchor.connect(publisher).setPurpose(UNKNOWN_PURPOSE, true))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount")
        .withArgs(publisher.address, adminRole);
    });

    it("rifiuta un publisher revocato (sostituzione della chiave del backend)", async function () {
      const { anchor, admin, publisher, outsider, publisherRole, w1, commitA } =
        await networkHelpers.loadFixture(deployFixture);

      await anchor.connect(admin).revokeRole(publisherRole, publisher.address);
      await expect(anchor.connect(publisher).anchorBatch(0, commitA, w1))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount");

      await anchor.connect(admin).grantRole(publisherRole, outsider.address);
      await expect(anchor.connect(outsider).anchorBatch(0, commitA, w1))
        .to.emit(anchor, "BatchAnchored");
    });

    it("impedisce a un account senza ruolo di assegnarsi il ruolo di publisher", async function () {
      const { anchor, outsider, publisherRole, adminRole } =
        await networkHelpers.loadFixture(deployFixture);
      await expect(anchor.connect(outsider).grantRole(publisherRole, outsider.address))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount")
        .withArgs(outsider.address, adminRole);
    });
  });

  describe("Duplicati, ordine e finestre temporali", function () {
    it("registra lotti consecutivi in finestre crescenti", async function () {
      const { anchor, publisher, w2, commitB } = await networkHelpers.loadFixture(anchoredFixture);
      await anchor.connect(publisher).anchorBatch(1, commitB, w2);
      expect(await anchor.nextBatchId()).to.equal(2n);
      expect(await anchor.findCommitment(commitB)).to.deep.equal([true, 1n]);
    });

    it("rifiuta di registrare due volte lo stesso lotto", async function () {
      const { anchor, publisher, w1, commitA } = await networkHelpers.loadFixture(anchoredFixture);
      await expect(anchor.connect(publisher).anchorBatch(0, commitA, w1))
        .to.be.revertedWithCustomError(anchor, "UnexpectedBatchId")
        .withArgs(1n, 0n);
    });

    it("rifiuta lo stesso commitment in un lotto successivo", async function () {
      const { anchor, publisher, w2, commitA } = await networkHelpers.loadFixture(anchoredFixture);
      await expect(anchor.connect(publisher).anchorBatch(1, commitA, w2))
        .to.be.revertedWithCustomError(anchor, "CommitmentAlreadyAnchored")
        .withArgs(commitA, 0n);
    });

    it("rifiuta un lotto che ne salta un altro", async function () {
      const { anchor, publisher, w2, commitB } = await networkHelpers.loadFixture(anchoredFixture);
      await expect(anchor.connect(publisher).anchorBatch(2, commitB, w2))
        .to.be.revertedWithCustomError(anchor, "UnexpectedBatchId")
        .withArgs(1n, 2n);
    });

    it("rifiuta una finestra uguale o precedente all'ultima (nessuna retrodatazione)", async function () {
      const { anchor, publisher, w1, commitB } = await networkHelpers.loadFixture(anchoredFixture);
      await expect(anchor.connect(publisher).anchorBatch(1, commitB, w1))
        .to.be.revertedWithCustomError(anchor, "WindowNotIncreasing")
        .withArgs(w1, w1);
      await expect(anchor.connect(publisher).anchorBatch(1, commitB, w1 - 1n))
        .to.be.revertedWithCustomError(anchor, "WindowNotIncreasing");
    });

    it("rifiuta una finestra non ancora chiusa", async function () {
      const { anchor, publisher, commitA } = await networkHelpers.loadFixture(deployFixture);
      const open = await currentWindow();
      await expect(anchor.connect(publisher).anchorBatch(0, commitA, open))
        .to.be.revertedWithCustomError(anchor, "WindowNotClosed")
        .withArgs(open, (open + 1n) * WINDOW);
    });

    it("rifiuta un indice di finestra enorme senza overflow", async function () {
      const { anchor, publisher, commitA } = await networkHelpers.loadFixture(deployFixture);
      await expect(anchor.connect(publisher).anchorBatch(0, commitA, 2n ** 64n - 1n))
        .to.be.revertedWithCustomError(anchor, "WindowNotClosed");
    });
  });

  describe("Stato di conservazione", function () {
    it("dichiara cancellato un lotto e conserva il commitment", async function () {
      const { anchor, publisher, commitA } = await networkHelpers.loadFixture(anchoredFixture);

      await expect(anchor.connect(publisher).eraseBatch(0))
        .to.emit(anchor, "BatchErased");

      const batch = await anchor.getBatch(0);
      expect(batch.status).to.equal(2n); // Erased
      expect(batch.erasedAt).to.equal(BigInt(await networkHelpers.time.latest()));
      expect(batch.commitment).to.equal(commitA);
    });

    it("rifiuta una seconda cancellazione e i lotti inesistenti", async function () {
      const { anchor, publisher } = await networkHelpers.loadFixture(anchoredFixture);
      await anchor.connect(publisher).eraseBatch(0);
      await expect(anchor.connect(publisher).eraseBatch(0))
        .to.be.revertedWithCustomError(anchor, "BatchAlreadyErased")
        .withArgs(0n);
      await expect(anchor.connect(publisher).eraseBatch(1))
        .to.be.revertedWithCustomError(anchor, "BatchNotFound");
    });
  });

  describe("Finalità e registro degli accessi", function () {
    it("l'amministratore ammette e ritira finalità", async function () {
      const { anchor, admin } = await networkHelpers.loadFixture(deployFixture);
      expect(await anchor.isPurposeAllowed(AUDIT)).to.equal(true);

      await expect(anchor.connect(admin).setPurpose(AUDIT, false))
        .to.emit(anchor, "PurposeSet")
        .withArgs(AUDIT, false);
      expect(await anchor.isPurposeAllowed(AUDIT)).to.equal(false);
      await expect(anchor.connect(admin).setPurpose(ethers.ZeroHash, true))
        .to.be.revertedWithCustomError(anchor, "ZeroPurpose");
    });

    it("registra un accesso con finalità e ruolo senza modificare il lotto", async function () {
      const { anchor, publisher } = await networkHelpers.loadFixture(anchoredFixture);
      const before = await anchor.getBatch(0);

      const tx = await anchor.connect(publisher).notifyAccess(0, AUDIT, AUDITOR);
      const latest = BigInt(await networkHelpers.time.latest());
      await expect(tx)
        .to.emit(anchor, "BatchAccessed")
        .withArgs(0n, AUDIT, AUDITOR, false, latest);

      expect(await anchor.getBatch(0)).to.deep.equal(before);
    });

    it("rifiuta finalità non dichiarate, ruolo nullo e lotti inesistenti", async function () {
      const { anchor, publisher } = await networkHelpers.loadFixture(anchoredFixture);
      await expect(anchor.connect(publisher).notifyAccess(0, UNKNOWN_PURPOSE, AUDITOR))
        .to.be.revertedWithCustomError(anchor, "PurposeNotAllowed")
        .withArgs(UNKNOWN_PURPOSE);
      await expect(anchor.connect(publisher).notifyAccess(0, AUDIT, ethers.ZeroHash))
        .to.be.revertedWithCustomError(anchor, "ZeroActorRole");
      await expect(anchor.connect(publisher).notifyAccess(5, AUDIT, AUDITOR))
        .to.be.revertedWithCustomError(anchor, "BatchNotFound");
    });

    it("rende visibile un accesso a un lotto già cancellato", async function () {
      const { anchor, publisher } = await networkHelpers.loadFixture(anchoredFixture);
      await anchor.connect(publisher).eraseBatch(0);

      const tx = await anchor.connect(publisher).notifyAccess(0, AUDIT, AUDITOR);
      const latest = BigInt(await networkHelpers.time.latest());
      await expect(tx)
        .to.emit(anchor, "BatchAccessed")
        .withArgs(0n, AUDIT, AUDITOR, true, latest);
    });
  });
});
