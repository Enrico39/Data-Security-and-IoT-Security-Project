// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title AdminLogAnchor
 * @notice Ancoraggio della testa del registro degli accessi degli
 *         amministratori di sistema (backend/src/admin-log.js).
 *
 * Il registro sta off-chain, sul server, come catena di hash: ogni voce
 * contiene l'hash della precedente. La catena rileva voci modificate,
 * riordinate o tolte in mezzo, ma non la cancellazione delle ultime voci.
 * Per questo, dopo ogni raccolta, il registro ancora qui la propria testa
 * (numero e hash dell'ultima voce) sotto forma di commitment calcolato
 * off-chain:
 *
 *     commitment = SHA-256(0x03 || nonce || numero a 64 bit || hash della voce)
 *
 * con un nonce casuale di 32 byte conservato solo sul server. Il byte 0x03
 * distingue questo commitment da quello dei lotti di eventi (0x02, contratto
 * AuditAnchor). Se un amministratore cancella voci già ancorate, la verifica
 * non riesce più a ricalcolare i commitment registrati qui e lo segnala.
 *
 * @dev Scelte di protezione dei dati (art. 5 e 25 GDPR), come in AuditAnchor:
 * - on-chain va solo il commitment: né account, né orari, né numero di voci;
 * - senza il nonce il commitment non si ricollega al registro. Alla
 *   cancellazione delle voci scadute il server elimina anche i nonce delle
 *   teste corrispondenti, e il commitment resta solo come traccia tecnica.
 *
 * @dev Scelte di sicurezza:
 * - Pattern Access Restriction: solo PUBLISHER_ROLE registra teste; solo
 *   DEFAULT_ADMIN_ROLE gestisce i ruoli (AccessControl di OpenZeppelin).
 * - Pattern Guard Check: tutti i controlli precedono le scritture.
 * - Teste con indici consecutivi, che non si modificano né si cancellano:
 *   chi chiama indica l'indice atteso, così un nuovo invio dopo un errore di
 *   rete non crea un doppione. Un commitment non si registra due volte.
 * - Il contratto è separato da AuditAnchor, che resta invariato; non riceve
 *   ether e non chiama altri contratti, quindi non è esposto a rientranza.
 */
contract AdminLogAnchor is AccessControl {
    /// @notice Ruolo dell'account che registra le teste del registro.
    bytes32 public constant PUBLISHER_ROLE = keccak256("PUBLISHER_ROLE");

    /**
     * @notice Testa registrata.
     * @param commitment Commitment della testa, mai zero.
     * @param anchoredAt Istante del blocco di registrazione.
     */
    struct Head {
        bytes32 commitment;
        uint64 anchoredAt;
    }

    /// @notice Numero di teste registrate, cioè indice che deve avere la prossima.
    uint64 public headCount;

    /// @dev Teste registrate, per indice.
    mapping(uint64 index => Head) private _heads;

    /// @dev Commitment già registrati.
    mapping(bytes32 commitment => bool) private _seen;

    /**
     * @notice Emesso alla registrazione di una testa.
     * @param index Indice della testa.
     * @param commitment Commitment della testa.
     * @param publisher Account che l'ha registrata.
     */
    event HeadAnchored(uint64 indexed index, bytes32 indexed commitment, address indexed publisher);

    /// @notice Indirizzo zero non ammesso.
    error ZeroAddress();

    /// @notice Commitment zero non ammesso.
    error ZeroCommitment();

    /// @notice L'indice indicato non è quello della prossima testa.
    error UnexpectedIndex(uint64 expected, uint64 provided);

    /// @notice Commitment già registrato.
    error CommitmentAlreadyAnchored(bytes32 commitment);

    /// @notice Testa inesistente.
    error HeadNotFound(uint64 index);

    /**
     * @param admin Account che amministra i ruoli.
     * @param publisher Account che registra le teste.
     */
    constructor(address admin, address publisher) {
        if (admin == address(0) || publisher == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PUBLISHER_ROLE, publisher);
    }

    /**
     * @notice Registra la testa del registro degli amministratori.
     * @param index Indice atteso, uguale a headCount.
     * @param commitment Commitment della testa.
     */
    function anchorHead(uint64 index, bytes32 commitment) external onlyRole(PUBLISHER_ROLE) {
        if (index != headCount) revert UnexpectedIndex(headCount, index);
        if (commitment == bytes32(0)) revert ZeroCommitment();
        if (_seen[commitment]) revert CommitmentAlreadyAnchored(commitment);

        _heads[index] = Head({commitment: commitment, anchoredAt: uint64(block.timestamp)});
        _seen[commitment] = true;
        headCount = index + 1;

        emit HeadAnchored(index, commitment, msg.sender);
    }

    /**
     * @notice Restituisce una testa registrata.
     * @param index Indice della testa.
     * @return La testa, se esiste.
     */
    function getHead(uint64 index) external view returns (Head memory) {
        if (index >= headCount) revert HeadNotFound(index);
        return _heads[index];
    }
}
