// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @dev The parts of a Safe (1.4.1) that the guard reads or names.
interface IOysBioGuardedSafe {
    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 _nonce
    ) external view returns (bytes32);
    function nonce() external view returns (uint256);
    function getModulesPaginated(address start, uint256 pageSize) external view returns (address[] memory array, address next);
    function setGuard(address guard) external;
    function getStorageAt(uint256 offset, uint256 length) external view returns (bytes memory);
    function checkSignatures(bytes32 dataHash, bytes memory data, bytes memory signatures) external view;
    function isOwner(address owner) external view returns (bool);
}

/// @title OysBio quantum guard
/// @notice A transaction guard for Safe 1.4.1: a Safe that sets it runs a transaction only after the Safe's quantum
///         vault (an OysBioQuantumVault, opened only by hash-based one-time signatures) has approved that very
///         transaction. The Safe's owners and threshold stay as they are and still sign as before; the vault's
///         approval comes on top, so someone who breaks the owners' ECDSA keys (for example with a quantum computer)
///         still cannot move anything.
///
///         Escape hatch, for a vault whose secret is lost: the owners (the Safe's threshold of signatures, checked by
///         the Safe) announce to the guard that the Safe will remove it; `removalDelay` later the Safe may remove the
///         guard without the vault. The announcement is not a Safe transaction, so it never uses the Safe nonce and
///         cannot push the vault's approvals out of date. The vault can cancel an announcement at any time, and any
///         transaction it approves cancels it too; an announcement is allowed once per `removalDelay`. A removal by
///         someone who holds only the owners' keys therefore never completes while the vault is watched.
///
///         The Safe transactions that run without the vault (naming the first vault, removing the guard while no vault
///         is named, removing it after an announcement's delay) must be bare: no value, a plain call, and no gas
///         refund settings (safeTxGas, baseGas, gasPrice, gasToken, refundReceiver all zero), because Safe 1.4.1 pays
///         a gas refund from the Safe after the guard has run, and safeTxGas 0 makes a failing call revert the whole
///         Safe transaction.
/// @dev One guard serves many Safes; each Safe names its vault itself (setVault, as a Safe transaction). Name the vault
///      and set the guard in one Safe transaction (MultiSendCallOnly) or right after each other. While the guard is set
///      but no vault is named, the Safe can only name one or remove the guard (fail closed).
///      Two things in Safe 1.4.1 act without a Safe transaction, so the guard never sees them: modules
///      (execTransactionFromModule) and the fallback handler (CompatibilityFallbackHandler answers EIP-1271
///      isValidSignature with the owners' ECDSA signatures alone, which Permit2 and other signature-based approvals
///      accept). setVault refuses a Safe with a module or a fallback handler, and after each transaction the vault
///      approved the Safe must still have neither, and must still run on the core contract (singleton, slot 0) it had
///      when its vault was named. A delegatecall runs in the Safe's own storage and could write a module straight into
///      the module mapping (Safe 1.4.1 checks only modules[msg.sender], not the list) or replace the singleton, so an
///      approved transaction may delegatecall only the pinned MultiSendCallOnly 1.4.1, which makes plain calls only
///      (0.2.0, continuous audit 22 December 2026, SC1). When the guard is removed the Safe's vault is forgotten, so setting
///      the guard again needs setVault again (and its checks). Approvals belong to an era of the Safe that ends when
///      the vault changes or the guard is removed, so an old approval never comes back. No owner, no upgrade.
contract OysBioQuantumGuard {
    string public constant VERSION = "0.2.0";
    address private constant SENTINEL = address(0x1);
    /// @dev Safe 1.4.1: keccak256("guard_manager.guard.address")
    uint256 private constant GUARD_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8;
    /// @dev Safe 1.4.1: keccak256("fallback_manager.handler.address")
    uint256 private constant FALLBACK_HANDLER_SLOT = 0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5;
    /// @dev The runtime code of Safe 1.4.1 MultiSendCallOnly (keccak256; the canonical deployment, and the OysBio one).
    bytes32 private constant MULTI_SEND_CALL_ONLY_CODEHASH = 0xecd5bd14a08c5d2122379900b2f272bdf107a7e92423c10dd5fe3254386c9939;
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(uint256 chainId,address verifyingContract)");
    /// @notice The owners sign this (EIP-712, domain: chain id and this guard) to announce a removal.
    bytes32 public constant ANNOUNCE_TYPEHASH = keccak256("AnnounceRemoval(address safe,uint256 count)");

    /// @notice How long an announced removal waits before the Safe may remove the guard without its vault; also the
    ///         least time between two announcements.
    uint256 public immutable removalDelay;
    /// @notice The only contract an approved Safe transaction may delegatecall: a Safe 1.4.1 MultiSendCallOnly.
    address public immutable multiSendCallOnly;
    /// @notice The quantum vault of each Safe (forgotten when the Safe removes the guard).
    mapping(address safe => address vault) public vaultOf;
    /// @notice The current era of each Safe: it grows when the Safe names a vault and when it removes this guard.
    mapping(address safe => uint256) public era;
    /// @notice The era in which the vault approved a Safe transaction hash that has not run yet (0: none). An approval
    ///         counts only in its own era.
    mapping(address safe => mapping(bytes32 safeTxHash => uint256 era)) public approvedIn;
    /// @notice The Safe's core contract (singleton, slot 0) when it named its vault; it must not change while guarded.
    mapping(address safe => address singleton) public singletonOf;
    /// @notice When an announced removal may run (0: none announced).
    mapping(address safe => uint256 time) public removalAt;
    /// @notice When the owners last announced a removal.
    mapping(address safe => uint256 time) public lastAnnouncedAt;
    /// @notice How many announcements the owners have made (part of the signed message: no replay).
    mapping(address safe => uint256) public announcements;
    /// @dev The approved Safe transactions running now, so checkAfterExecution checks what each one left behind.
    mapping(address safe => mapping(bytes32 safeTxHash => bool)) private approvedRunning;

    event VaultSet(address indexed safe, address indexed vault, uint256 era);
    event Approved(address indexed safe, bytes32 indexed safeTxHash);
    event Revoked(address indexed safe, bytes32 indexed safeTxHash);
    event Used(address indexed safe, bytes32 indexed safeTxHash);
    event RemovalAnnounced(address indexed safe, uint256 readyAt, uint256 count);
    event RemovalCancelled(address indexed safe);
    event Removed(address indexed safe);
    event Detached(address indexed safe, uint256 era);

    error BadDelay();
    error BadMultiSend();
    error DelegateCallRefused(address to);
    error SingletonChanged();
    error BadVault();
    error NotASafe();
    error NotGuarded();
    error GuardIsOwner();
    error ModulesEnabled();
    error FallbackHandlerSet();
    error NoVault();
    error NotVault();
    error NotApproved(bytes32 safeTxHash);
    error RemovalPending();
    error TooSoon(uint256 notBefore);

    constructor(uint256 removalDelay_, address multiSendCallOnly_) {
        if (removalDelay_ < 1 days || removalDelay_ > 365 days) revert BadDelay();
        if (multiSendCallOnly_.codehash != MULTI_SEND_CALL_ONLY_CODEHASH) revert BadMultiSend();
        removalDelay = removalDelay_;
        multiSendCallOnly = multiSendCallOnly_;
    }

    modifier onlyVault(address safe) {
        if (msg.sender != vaultOf[safe]) revert NotVault(); // msg.sender is never address(0)
        _;
    }

    // ---------- called by a Safe, as a Safe transaction ----------

    /// @notice Names the calling Safe's quantum vault and starts a new era (older approvals end). Once the guard is set,
    ///         changing the vault needs the current vault. The Safe must have no module and no fallback handler. Its
    ///         core contract (singleton) is kept, and every transaction the vault approves must leave it as it is.
    function setVault(address vault) external {
        if (vault == address(0) || vault.code.length == 0) revert BadVault();
        address singleton = _slot(msg.sender, 0);
        if (singleton.code.length == 0) revert NotASafe();
        singletonOf[msg.sender] = singleton;
        _checkNoBypass(msg.sender);
        uint256 e = era[msg.sender] + 1;
        era[msg.sender] = e;
        vaultOf[msg.sender] = vault;
        removalAt[msg.sender] = 0;
        emit VaultSet(msg.sender, vault, e);
    }

    // ---------- called by anyone, with the owners' signatures ----------

    /// @notice The EIP-712 digest the owners sign to announce the next removal of the guard from `safe`.
    function announcementDigest(address safe) public view returns (bytes32) {
        return keccak256(_announcementPreimage(safe));
    }

    /// @notice Starts the escape hatch: after removalDelay the Safe may remove this guard without its vault. Needs the
    ///         Safe's threshold of owner signatures over announcementDigest(safe), checked by the Safe itself
    ///         (checkSignatures: ECDSA, eth_sign, an owner's Safe.approveHash of the digest, or an owner contract's
    ///         EIP-1271 answer for the digest's preimage). At most once per removalDelay, not while a removal is
    ///         announced, and only while this guard is set with a vault named.
    function announceRemoval(address safe, bytes calldata signatures) external {
        if (vaultOf[safe] == address(0)) revert NoVault();
        if (_slot(safe, GUARD_SLOT) != address(this)) revert NotGuarded();
        // Safe 1.4.1 counts an "approved hash" signature of an owner that is msg.sender (here: this guard) for free
        if (IOysBioGuardedSafe(safe).isOwner(address(this))) revert GuardIsOwner();
        if (removalAt[safe] != 0) revert RemovalPending();
        uint256 last = lastAnnouncedAt[safe];
        if (last != 0 && block.timestamp < last + removalDelay) revert TooSoon(last + removalDelay);
        uint256 count = announcements[safe];
        // Safe 1.4.1 hands `data` to owner contracts (EIP-1271) and requires keccak256(data) == the digest
        bytes memory preimage = _announcementPreimage(safe);
        IOysBioGuardedSafe(safe).checkSignatures(keccak256(preimage), preimage, signatures);
        announcements[safe] = count + 1;
        lastAnnouncedAt[safe] = block.timestamp;
        uint256 readyAt = block.timestamp + removalDelay;
        removalAt[safe] = readyAt;
        emit RemovalAnnounced(safe, readyAt, count);
    }

    // ---------- called by the vault (through its execute) ----------

    /// @notice Approves one Safe transaction (its EIP-712 Safe transaction hash, which includes the Safe nonce).
    function approve(address safe, bytes32 safeTxHash) external onlyVault(safe) {
        approvedIn[safe][safeTxHash] = era[safe];
        emit Approved(safe, safeTxHash);
    }

    /// @notice Withdraws an approval that has not been used.
    function revoke(address safe, bytes32 safeTxHash) external onlyVault(safe) {
        delete approvedIn[safe][safeTxHash];
        emit Revoked(safe, safeTxHash);
    }

    /// @notice Stops an announced removal.
    function cancelRemoval(address safe) external onlyVault(safe) {
        removalAt[safe] = 0;
        emit RemovalCancelled(safe);
    }

    /// @notice Whether the Safe transaction hash is approved and would run now.
    function isApproved(address safe, bytes32 safeTxHash) external view returns (bool) {
        uint256 e = approvedIn[safe][safeTxHash];
        return e != 0 && e == era[safe] && vaultOf[safe] != address(0);
    }

    // ---------- the guard (Safe 1.4.1 calls these around every execTransaction) ----------

    function checkTransaction(
        address to,
        uint256 value,
        bytes memory data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes memory,
        address
    ) external {
        if (
            _runsWithoutVault(
                to,
                data,
                value == 0 && operation == 0 && safeTxGas == 0 && baseGas == 0 && gasPrice == 0 && gasToken == address(0)
                    && refundReceiver == address(0)
            )
        ) return;
        // everything else: the vault must have approved this very transaction, in the Safe's current era. A delegatecall
        // runs in the Safe's storage and could plant a module or a new singleton that no later check sees: only the
        // pinned MultiSendCallOnly (plain calls only, so every change still goes through the Safe's own functions)
        if (operation != 0 && to != multiSendCallOnly) revert DelegateCallRefused(to);
        bytes32 h = _safeTxHash(to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver);
        if (approvedIn[msg.sender][h] != era[msg.sender]) revert NotApproved(h); // the era is not 0 here (a vault is named)
        delete approvedIn[msg.sender][h];
        approvedRunning[msg.sender][h] = true;
        emit Used(msg.sender, h);
        // the vault acted, so its secret is not lost: an announced removal ends here
        if (removalAt[msg.sender] != 0) {
            removalAt[msg.sender] = 0;
            emit RemovalCancelled(msg.sender);
        }
    }

    /// @dev Safe 1.4.1 passes the Safe transaction hash, the same `h` checkTransaction computed.
    function checkAfterExecution(bytes32 txHash, bool) external {
        if (_slot(msg.sender, GUARD_SLOT) != address(this)) {
            // the Safe removed (or replaced) this guard: its era ends with every open approval and announcement, and
            // the vault is forgotten, so setting the guard again needs setVault (and its checks) again
            uint256 e = era[msg.sender] + 1;
            era[msg.sender] = e;
            delete vaultOf[msg.sender];
            delete singletonOf[msg.sender];
            removalAt[msg.sender] = 0;
            lastAnnouncedAt[msg.sender] = 0;
            delete approvedRunning[msg.sender][txHash];
            emit Detached(msg.sender, e);
            return;
        }
        if (approvedRunning[msg.sender][txHash]) {
            delete approvedRunning[msg.sender][txHash];
            // a transaction the vault approved must not leave a way around the guard
            _checkNoBypass(msg.sender);
        }
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0xe6d7a83a || interfaceId == 0x01ffc9a7; // Safe Guard, ERC-165
    }

    // ---------- internal ----------

    /// @dev The Safe transactions a Safe (msg.sender) may run without its vault's approval; reverts if no vault is named
    ///      and the transaction neither names one nor removes the guard. `bare`: no value, a plain call, no gas settings.
    function _runsWithoutVault(address to, bytes memory data, bool bare) private returns (bool) {
        bool removesGuard = bare && to == msg.sender && keccak256(data) == keccak256(abi.encodeCall(IOysBioGuardedSafe.setGuard, (address(0))));
        if (vaultOf[msg.sender] == address(0)) {
            // set but not configured: the only ways on are naming a vault or removing the guard (nothing is protected
            // yet, and a Safe that cannot name a vault, e.g. one with a fallback handler, must not be stuck)
            if (bare && to == address(this) && data.length == 36 && bytes4(data) == this.setVault.selector) return true;
            if (removesGuard) return true;
            revert NoVault();
        }
        // the escape hatch: once an announcement's delay has passed, removing this guard and nothing else
        uint256 readyAt = removalAt[msg.sender];
        if (removesGuard && readyAt != 0 && block.timestamp >= readyAt) {
            removalAt[msg.sender] = 0;
            emit Removed(msg.sender);
            return true;
        }
        return false;
    }

    /// @dev The Safe's own hash of the transaction being run (Safe 1.4.1 counts its nonce before calling the guard).
    function _safeTxHash(
        address to,
        uint256 value,
        bytes memory data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver
    ) private view returns (bytes32) {
        return IOysBioGuardedSafe(msg.sender).getTransactionHash(
            to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, IOysBioGuardedSafe(msg.sender).nonce() - 1
        );
    }

    /// @dev Neither a module nor a fallback handler (both act for the Safe without a Safe transaction), this guard
    ///      is not an owner (it would turn the escape hatch off: see announceRemoval), and the Safe still runs on the
    ///      singleton it had when it named its vault (a new one need not call the guard at all).
    function _checkNoBypass(address safe) private view {
        if (_slot(safe, 0) != singletonOf[safe]) revert SingletonChanged();
        (address[] memory modules,) = IOysBioGuardedSafe(safe).getModulesPaginated(SENTINEL, 1);
        if (modules.length != 0) revert ModulesEnabled();
        if (_slot(safe, FALLBACK_HANDLER_SLOT) != address(0)) revert FallbackHandlerSet();
        if (IOysBioGuardedSafe(safe).isOwner(address(this))) revert GuardIsOwner();
    }

    /// @dev "\x19\x01", then the domain separator (chain id, this guard), then the hash of AnnounceRemoval(safe, count).
    function _announcementPreimage(address safe) private view returns (bytes memory) {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPEHASH, block.chainid, address(this)));
        return abi.encodePacked("\x19\x01", domain, keccak256(abi.encode(ANNOUNCE_TYPEHASH, safe, announcements[safe])));
    }

    /// @dev An address kept in one of the Safe's storage slots (StorageAccessible.getStorageAt).
    function _slot(address safe, uint256 slot) private view returns (address a) {
        bytes memory v = IOysBioGuardedSafe(safe).getStorageAt(slot, 1);
        if (v.length != 32 || uint256(bytes32(v)) >> 160 != 0) revert NotASafe();
        a = address(uint160(uint256(bytes32(v))));
    }
}
