// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title AuditAnchor
 * @notice Registro notarile dei lotti di eventi di accesso del varco, secondo
 *         il principio "dati off-chain, prove on-chain".
 *
 * Il backend verifica e salva gli eventi firmati dai gateway, poi li raggruppa
 * in lotti per finestre temporali fisse. Per ogni lotto registra qui soltanto
 * un impegno crittografico (commitment) da 32 byte, calcolato off-chain come
 * descritto in docs/event-schema.md (§8):
 *
 *     commitment = SHA-256(0x02 || nonce || radice || conteggio || finestra)
 *
 * dove nonce è un valore casuale di 32 byte conservato solo nel database del
 * backend. Il registro tiene poi traccia di due cose:
 * - lo stato di conservazione del lotto: attivo oppure cancellato, quando
 *   allo scadere del periodo di conservazione il titolare elimina gli eventi
 *   e il nonce;
 * - gli accessi agli eventi del lotto, con finalità dichiarata e ruolo
 *   tecnico di chi accede.
 *
 * @dev Scelte di protezione dei dati (art. 5 e 25 GDPR):
 * - On-chain non arriva alcun dato personale, pseudonimo, chiave
 *   crittografica né orario dei singoli eventi: solo commitment, indice della
 *   finestra temporale e stato. Il conteggio degli eventi entra nel
 *   commitment invece di comparire in chiaro.
 * - Senza il nonce il commitment non si può ricollegare agli eventi, nemmeno
 *   da chi ne possiede una copia. Cancellato il nonce, l'ancora resta solo
 *   come traccia tecnica priva di capacità identificativa.
 * - Chi accede è indicato con un ruolo (per esempio "AUDITOR"), mai con
 *   l'identità della persona, che resta nei registri del titolare.
 * - Le finalità ammesse sono dichiarate dall'amministratore, in coerenza con
 *   il registro dei trattamenti (art. 30): un accesso con finalità non
 *   dichiarata viene rifiutato (limitazione della finalità).
 *
 * @dev Scelte di sicurezza:
 * - Pattern Access Restriction: solo PUBLISHER_ROLE (il backend) registra,
 *   cancella e notifica accessi; solo DEFAULT_ADMIN_ROLE gestisce ruoli e
 *   finalità. Ruoli delegati ad AccessControl di OpenZeppelin.
 * - Pattern Guard Check: tutti i controlli precedono le scritture.
 * - Lotti con identificativi consecutivi e finestre strettamente crescenti e
 *   già chiuse: un lotto non si salta, non si ripete e non si retrodata.
 * - Il commitment di un lotto non si modifica mai; la cancellazione cambia
 *   solo lo stato e non si può annullare.
 * - Il contratto non riceve ether e non chiama altri contratti, quindi non è
 *   esposto a rientranza.
 */
contract AuditAnchor is AccessControl {
    /// @notice Ruolo dell'account del backend che registra lotti, cancellazioni e accessi.
    bytes32 public constant PUBLISHER_ROLE = keccak256("PUBLISHER_ROLE");

    /// @notice Durata massima ammessa per una finestra temporale (7 giorni).
    uint64 public constant MAX_WINDOW_SECONDS = 7 days;

    /**
     * @notice Stato di conservazione di un lotto.
     * @dev None: lotto mai registrato. Active: eventi conservati off-chain.
     *      Erased: eventi e nonce cancellati off-chain dal titolare.
     */
    enum BatchStatus {
        None,
        Active,
        Erased
    }

    /**
     * @notice Dati registrati per un lotto.
     * @param commitment Impegno crittografico del lotto, mai zero.
     * @param windowId Indice della finestra temporale: il lotto contiene gli
     *        eventi ricevuti dal backend fra windowId * windowSeconds e
     *        (windowId + 1) * windowSeconds, in secondi Unix.
     * @param anchoredAt Istante del blocco di registrazione.
     * @param erasedAt Istante del blocco di cancellazione, 0 se attivo.
     * @param status Stato di conservazione.
     */
    struct Batch {
        bytes32 commitment;
        uint64 windowId;
        uint64 anchoredAt;
        uint64 erasedAt;
        BatchStatus status;
    }

    /// @notice Durata di una finestra temporale in secondi, fissata alla distribuzione.
    uint64 public immutable windowSeconds;

    /// @notice Identificativo che deve avere il prossimo lotto (= lotti registrati).
    uint64 public nextBatchId;

    /// @dev Indice dell'ultima finestra registrata + 1; 0 se nessun lotto.
    uint64 private _lastWindowIdPlusOne;

    /// @dev Lotti registrati, per identificativo.
    mapping(uint64 batchId => Batch) private _batches;

    /// @dev Identificativo del lotto + 1 per ogni commitment registrato (0 = assente).
    mapping(bytes32 commitment => uint64) private _batchIdPlusOneByCommitment;

    /// @notice Finalità di accesso ammesse, codificate come stringhe brevi in bytes32.
    mapping(bytes32 purpose => bool) public isPurposeAllowed;

    /**
     * @notice Emesso alla registrazione di un lotto.
     * @param batchId Identificativo del lotto.
     * @param commitment Impegno crittografico del lotto.
     * @param windowId Indice della finestra temporale.
     * @param publisher Account del backend che ha registrato il lotto.
     */
    event BatchAnchored(
        uint64 indexed batchId,
        bytes32 indexed commitment,
        uint64 windowId,
        address indexed publisher
    );

    /**
     * @notice Emesso quando il titolare dichiara cancellati gli eventi di un lotto.
     * @param batchId Identificativo del lotto.
     * @param erasedAt Istante del blocco di cancellazione.
     * @param publisher Account del backend che ha registrato la cancellazione.
     */
    event BatchErased(uint64 indexed batchId, uint64 erasedAt, address indexed publisher);

    /**
     * @notice Emesso quando l'amministratore ammette o ritira una finalità.
     * @param purpose Finalità, stringa breve in bytes32.
     * @param allowed Vero se ammessa.
     */
    event PurposeSet(bytes32 indexed purpose, bool allowed);

    /**
     * @notice Emesso a ogni accesso agli eventi di un lotto. Non modifica lo stato.
     * @param batchId Lotto consultato.
     * @param purpose Finalità dichiarata.
     * @param actorRole Ruolo tecnico di chi accede, mai l'identità della persona.
     * @param afterErasure Vero se il lotto risultava già cancellato: è
     *        un'anomalia, resa visibile invece di essere nascosta.
     * @param accessedAt Istante del blocco.
     */
    event BatchAccessed(
        uint64 indexed batchId,
        bytes32 indexed purpose,
        bytes32 actorRole,
        bool afterErasure,
        uint64 accessedAt
    );

    /// @notice Un indirizzo obbligatorio è l'indirizzo zero.
    error ZeroAddress();

    /// @notice La durata della finestra è zero o supera MAX_WINDOW_SECONDS.
    error InvalidWindowLength(uint64 windowSeconds);

    /// @notice L'identificativo non è quello atteso (lotto saltato o ripetuto).
    error UnexpectedBatchId(uint64 expected, uint64 provided);

    /// @notice Il commitment è zero, valore non ammesso.
    error ZeroCommitment();

    /// @notice Il commitment è già registrato per un altro lotto.
    error CommitmentAlreadyAnchored(bytes32 commitment, uint64 existingBatchId);

    /// @notice La finestra non è successiva all'ultima registrata.
    error WindowNotIncreasing(uint64 lastWindowId, uint64 providedWindowId);

    /// @notice La finestra non è ancora chiusa: si chiude all'istante closesAt.
    error WindowNotClosed(uint64 windowId, uint64 closesAt);

    /// @notice Il lotto richiesto non esiste.
    error BatchNotFound(uint64 batchId);

    /// @notice Il lotto è già stato dichiarato cancellato.
    error BatchAlreadyErased(uint64 batchId);

    /// @notice La finalità è zero, valore non ammesso.
    error ZeroPurpose();

    /// @notice La finalità non è fra quelle ammesse.
    error PurposeNotAllowed(bytes32 purpose);

    /// @notice Il ruolo di chi accede è zero, valore non ammesso.
    error ZeroActorRole();

    /**
     * @notice Crea il registro e assegna i ruoli iniziali.
     * @param admin Account che amministra ruoli e finalità.
     * @param publisher Account del backend.
     * @param windowSeconds_ Durata delle finestre temporali in secondi
     *        (per esempio 3600), fra 1 e MAX_WINDOW_SECONDS.
     */
    constructor(address admin, address publisher, uint64 windowSeconds_) {
        if (admin == address(0) || publisher == address(0)) revert ZeroAddress();
        if (windowSeconds_ == 0 || windowSeconds_ > MAX_WINDOW_SECONDS) {
            revert InvalidWindowLength(windowSeconds_);
        }
        windowSeconds = windowSeconds_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PUBLISHER_ROLE, publisher);
    }

    /**
     * @notice Registra il commitment di un nuovo lotto.
     * @dev L'identificativo deve essere nextBatchId, così un nuovo tentativo
     *      dopo un errore di rete non crea un doppione. La finestra deve
     *      essere successiva all'ultima registrata e già chiusa. Il backend
     *      registra un lotto per ogni finestra, anche vuota (event-schema.md
     *      §8.1); una finestra può mancare solo se il backend era spento.
     * @param batchId Identificativo del lotto, uguale a nextBatchId.
     * @param commitment Impegno del lotto, diverso da zero e mai registrato.
     * @param windowId Indice della finestra temporale del lotto.
     */
    function anchorBatch(uint64 batchId, bytes32 commitment, uint64 windowId)
        external
        onlyRole(PUBLISHER_ROLE)
    {
        if (batchId != nextBatchId) revert UnexpectedBatchId(nextBatchId, batchId);
        if (commitment == bytes32(0)) revert ZeroCommitment();
        uint64 existing = _batchIdPlusOneByCommitment[commitment];
        if (existing != 0) revert CommitmentAlreadyAnchored(commitment, existing - 1);
        if (_lastWindowIdPlusOne != 0 && windowId < _lastWindowIdPlusOne) {
            revert WindowNotIncreasing(_lastWindowIdPlusOne - 1, windowId);
        }
        // Calcolo in uint256 per escludere overflow con indici di finestra enormi.
        uint256 closesAt = (uint256(windowId) + 1) * windowSeconds;
        if (closesAt > block.timestamp) {
            revert WindowNotClosed(windowId, closesAt > type(uint64).max ? type(uint64).max : uint64(closesAt));
        }

        _batches[batchId] = Batch({
            commitment: commitment,
            windowId: windowId,
            anchoredAt: uint64(block.timestamp),
            erasedAt: 0,
            status: BatchStatus.Active
        });
        _batchIdPlusOneByCommitment[commitment] = batchId + 1;
        _lastWindowIdPlusOne = windowId + 1;
        nextBatchId = batchId + 1;

        emit BatchAnchored(batchId, commitment, windowId, msg.sender);
    }

    /**
     * @notice Dichiara cancellati gli eventi di un lotto.
     * @dev Va chiamata dopo che il backend ha eliminato eventi e nonce allo
     *      scadere del periodo di conservazione. Il commitment resta, ma senza
     *      il nonce non è più ricollegabile ad alcun dato. L'operazione non si
     *      può annullare.
     * @param batchId Lotto da dichiarare cancellato.
     */
    function eraseBatch(uint64 batchId) external onlyRole(PUBLISHER_ROLE) {
        Batch storage batch = _existingBatch(batchId);
        if (batch.status == BatchStatus.Erased) revert BatchAlreadyErased(batchId);

        batch.status = BatchStatus.Erased;
        batch.erasedAt = uint64(block.timestamp);

        emit BatchErased(batchId, uint64(block.timestamp), msg.sender);
    }

    /**
     * @notice Ammette o ritira una finalità di accesso.
     * @param purpose Finalità come stringa breve in bytes32 (per esempio
     *        "AUDIT_SICUREZZA"), diversa da zero.
     * @param allowed Vero per ammetterla, falso per ritirarla.
     */
    function setPurpose(bytes32 purpose, bool allowed) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (purpose == bytes32(0)) revert ZeroPurpose();
        isPurposeAllowed[purpose] = allowed;
        emit PurposeSet(purpose, allowed);
    }

    /**
     * @notice Registra un accesso agli eventi di un lotto, senza modificare lo stato.
     * @dev Il backend la chiama quando un auditor consulta o esporta gli eventi
     *      di un lotto. Un accesso a un lotto già cancellato non viene
     *      rifiutato ma segnalato con afterErasure = true, così l'anomalia
     *      resta visibile nel registro.
     * @param batchId Lotto consultato.
     * @param purpose Finalità dichiarata, fra quelle ammesse.
     * @param actorRole Ruolo tecnico di chi accede (per esempio "AUDITOR").
     */
    function notifyAccess(uint64 batchId, bytes32 purpose, bytes32 actorRole)
        external
        onlyRole(PUBLISHER_ROLE)
    {
        Batch storage batch = _existingBatch(batchId);
        if (!isPurposeAllowed[purpose]) revert PurposeNotAllowed(purpose);
        if (actorRole == bytes32(0)) revert ZeroActorRole();

        emit BatchAccessed(
            batchId,
            purpose,
            actorRole,
            batch.status == BatchStatus.Erased,
            uint64(block.timestamp)
        );
    }

    /**
     * @notice Restituisce i dati di un lotto registrato.
     * @param batchId Identificativo del lotto.
     * @return Il lotto, se esiste.
     */
    function getBatch(uint64 batchId) external view returns (Batch memory) {
        return _existingBatch(batchId);
    }

    /**
     * @notice Indica se un commitment è registrato e in quale lotto.
     * @param commitment Commitment da cercare.
     * @return found Vero se registrato.
     * @return batchId Identificativo del lotto (0 se found è falso).
     */
    function findCommitment(bytes32 commitment) external view returns (bool found, uint64 batchId) {
        uint64 stored = _batchIdPlusOneByCommitment[commitment];
        if (stored == 0) return (false, 0);
        return (true, stored - 1);
    }

    /**
     * @dev Restituisce un riferimento al lotto, oppure annulla se non esiste.
     * @param batchId Identificativo del lotto.
     */
    function _existingBatch(uint64 batchId) private view returns (Batch storage) {
        if (batchId >= nextBatchId) revert BatchNotFound(batchId);
        return _batches[batchId];
    }
}
