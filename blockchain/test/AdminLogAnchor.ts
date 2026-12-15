/**
 * @file Test del contratto AdminLogAnchor.
 *
 * Ogni test parte da un contratto appena distribuito sulla rete simulata di
 * Hardhat, con tre account:
 * - admin: amministra i ruoli;
 * - publisher: la raccolta del registro degli amministratori, l'unica che
 *   registra teste;
 * - outsider: un account qualsiasi, senza ruoli.
 *
 * I test coprono: registrazione autorizzata, rifiuto delle scritture non
 * autorizzate, indici consecutivi, commitment duplicati o nulli, lettura.
 */

import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

/**
 * Calcola il commitment di una testa come la raccolta del registro
 * (backend/src/admin-log-anchor.js):
 * SHA-256(0x03 || nonce || numero della voce a 64 bit || hash della voce).
 */
function headCommitment(nonce: string, seq: bigint, entryHash: string): string {
  return ethers.sha256(ethers.solidityPacked(["uint8", "bytes32", "uint64", "bytes32"], [3, nonce, seq, entryHash]));
}

const HASH_A = ethers.sha256(ethers.toUtf8Bytes("voce-fittizia-a"));
const HASH_B = ethers.sha256(ethers.toUtf8Bytes("voce-fittizia-b"));
const C1 = headCommitment(ethers.hexlify(ethers.randomBytes(32)), 5n, HASH_A);
const C2 = headCommitment(ethers.hexlify(ethers.randomBytes(32)), 9n, HASH_B);

async function deployFixture() {
  const [admin, publisher, outsider] = await ethers.getSigners();
  const anchor = await ethers.deployContract("AdminLogAnchor", [admin.address, publisher.address]);
  return { anchor, admin, publisher, outsider };
}

describe("AdminLogAnchor", function () {
  it("assegna i ruoli e rifiuta l'indirizzo zero", async function () {
    const { anchor, admin, publisher } = await networkHelpers.loadFixture(deployFixture);
    expect(await anchor.hasRole(await anchor.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(true);
    expect(await anchor.hasRole(await anchor.PUBLISHER_ROLE(), publisher.address)).to.equal(true);
    expect(await anchor.hasRole(await anchor.PUBLISHER_ROLE(), admin.address)).to.equal(false);
    await expect(ethers.deployContract("AdminLogAnchor", [ethers.ZeroAddress, publisher.address]))
      .to.be.revertedWithCustomError(anchor, "ZeroAddress");
  });

  it("registra teste consecutive e le restituisce", async function () {
    const { anchor, publisher } = await networkHelpers.loadFixture(deployFixture);
    await expect(anchor.connect(publisher).anchorHead(0, C1))
      .to.emit(anchor, "HeadAnchored")
      .withArgs(0, C1, publisher.address);
    await anchor.connect(publisher).anchorHead(1, C2);
    expect(await anchor.headCount()).to.equal(2n);
    expect((await anchor.getHead(0)).commitment).to.equal(C1);
    expect((await anchor.getHead(1)).commitment).to.equal(C2);
    expect((await anchor.getHead(1)).anchoredAt).to.equal(BigInt(await networkHelpers.time.latest()));
  });

  it("rifiuta chi non ha PUBLISHER_ROLE", async function () {
    const { anchor, admin, outsider } = await networkHelpers.loadFixture(deployFixture);
    for (const who of [admin, outsider]) {
      await expect(anchor.connect(who).anchorHead(0, C1))
        .to.be.revertedWithCustomError(anchor, "AccessControlUnauthorizedAccount");
    }
  });

  it("rifiuta indici fuori sequenza, commitment nulli e duplicati", async function () {
    const { anchor, publisher } = await networkHelpers.loadFixture(deployFixture);
    await expect(anchor.connect(publisher).anchorHead(1, C1))
      .to.be.revertedWithCustomError(anchor, "UnexpectedIndex").withArgs(0, 1);
    await expect(anchor.connect(publisher).anchorHead(0, ethers.ZeroHash))
      .to.be.revertedWithCustomError(anchor, "ZeroCommitment");
    await anchor.connect(publisher).anchorHead(0, C1);
    // Un nuovo invio della stessa testa, per esempio dopo un errore di rete.
    await expect(anchor.connect(publisher).anchorHead(0, C1))
      .to.be.revertedWithCustomError(anchor, "UnexpectedIndex").withArgs(1, 0);
    await expect(anchor.connect(publisher).anchorHead(1, C1))
      .to.be.revertedWithCustomError(anchor, "CommitmentAlreadyAnchored").withArgs(C1);
  });

  it("segnala le teste inesistenti", async function () {
    const { anchor } = await networkHelpers.loadFixture(deployFixture);
    await expect(anchor.getHead(0)).to.be.revertedWithCustomError(anchor, "HeadNotFound").withArgs(0);
  });

  it("non accetta ether", async function () {
    const { anchor, outsider } = await networkHelpers.loadFixture(deployFixture);
    await expect(outsider.sendTransaction({ to: await anchor.getAddress(), value: 1n })).to.be.revert(ethers);
  });
});
