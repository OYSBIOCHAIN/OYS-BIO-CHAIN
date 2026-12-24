// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio shielded anchor
/// @notice One public line of the finished steps of the ledger of the private transactions (version 2, shielded/ledger). Each step of
/// that ledger has a head that the servers of the service sign (shielded/ledger/statement.js headOf):
///   head = keccak256("\x19OysBio shielded step v1\n" | chainId 32 | vault 20 | seq 8 | at 8 | prev 32 | op 32 | state 32)
/// This contract works out every head again from the head before it and keeps it under its place, so at each place there is one head
/// for good: a server that signs two ledgers (a sequencer that shows each witness another one), or a ledger that starts again from an old
/// place after a lost disk, can get the signatures of two servers for a second one, but never a second head on the chain. Wallets, witnesses
/// and the sequencer compare their step with `headAt` and take as final only what stands here. Anybody can bring steps: what counts is the
/// signatures of the servers on the newest head of the piece, whose head holds all heads before it.
/// The servers are the attestors of the rules of the private vault (vault mode, the Mainnet: it follows every change of those rules, which
/// only the 48 hour timelock can make), or a list of its own that only the owner (a timelock) can change (the Testnet, whose coins lie in
/// an address of the node and not in a contract). It holds no coins and has no other owner rights.
interface IOysBioPrivateVaultRules {
    struct Rules {
        address[] attestors;
        uint16 threshold;
        uint16 maxPayments;
        uint32 pauseBlocks;
        uint32 restBlocks;
        uint8 percent;
        uint64 floorOys;
        uint64 capOys;
        uint128 minDeposit;
        uint128 maxHeld;
        uint64 depositsUntil;
    }

    function rules() external view returns (Rules memory);
}

contract OysBioShieldedAnchor {
    string public constant VERSION = "1.0.0";
    bytes25 private constant PREFIX = "\x19OysBio shielded step v1\n";
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    uint256 public constant STEP_BYTES = 72; // at 8 | op 32 | state 32
    uint256 public constant MAX_STEPS = 256; // in one call
    uint256 public constant MAX_SIGNERS = 15;

    /// @notice the vault address that stands in every head (the contract on the Mainnet, a fixed address of the node on the Testnet)
    address public immutable headVault;
    /// @notice vault mode: the contract whose rules name the servers; address(0) for a list of its own
    address public immutable rulesVault;
    /// @notice the least number of signatures on the newest head of a piece (never fewer than a majority of the servers)
    uint256 public immutable minSigners;
    /// @notice the first place of the line, given with the signatures of the servers when the contract was made
    uint64 public immutable startSeq;

    address public owner; // list mode only: may replace the list (a timelock); address(0) in vault mode
    address public pendingOwner;
    address[] private _signers; // list mode: ascending
    uint256 private _threshold; // list mode

    uint64 public lastSeq;
    bytes32 public lastHead;
    mapping(uint256 => bytes32) public headAt;

    event Anchored(uint64 indexed from, uint64 indexed to, bytes32 head, address by);
    event SignersChanged(address[] signers, uint256 threshold);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    /// @param headVault_ the vault of the heads
    /// @param rulesVault_ the vault contract whose attestors sign (vault mode), or address(0)
    /// @param owner_ list mode: who may replace the list (address(0): nobody); must be address(0) in vault mode
    /// @param signers_ list mode: the servers, ascending; empty in vault mode
    /// @param minSigners_ the least number of signatures (raised to a majority of the servers where that is more)
    /// @param startSeq_ the place of the first head, and startHead_ that head, with signatures_ of enough servers on it
    constructor(address headVault_, address rulesVault_, address owner_, address[] memory signers_, uint256 minSigners_, uint64 startSeq_, bytes32 startHead_, bytes memory signatures_) {
        require(headVault_ != address(0), "anchor: vault");
        require(minSigners_ >= 2, "anchor: at least two signatures");
        require(startSeq_ > 0 && startHead_ != bytes32(0), "anchor: start");
        if (rulesVault_ != address(0)) {
            require(rulesVault_.code.length > 0, "anchor: rules vault");
            require(owner_ == address(0) && signers_.length == 0, "anchor: vault mode has no list and no owner");
        } else {
            _setSigners(signers_, minSigners_);
            owner = owner_;
            if (owner_ != address(0)) emit OwnershipTransferred(address(0), owner_);
        }
        headVault = headVault_;
        rulesVault = rulesVault_;
        minSigners = minSigners_;
        startSeq = startSeq_;
        // no immutable is read while the contract is made: the servers are taken from the arguments here
        address[] memory list = signers_;
        uint256 need = minSigners_;
        if (rulesVault_ != address(0)) (list, need) = _fromVault(rulesVault_, minSigners_);
        _check(startHead_, signatures_, list, need);
        lastSeq = startSeq_;
        lastHead = startHead_;
        headAt[startSeq_] = startHead_;
        emit Anchored(startSeq_, startSeq_, startHead_, msg.sender);
    }

    // ---- the line ----

    /// @notice Brings the steps that follow the newest one here: `steps` holds at 8 | op 32 | state 32 of each, in order; `signatures`
    /// holds those of enough servers on the head of the last one, 65 bytes each (r | s | v with v 27 or 28), ascending by signer.
    function anchor(bytes calldata steps, bytes calldata signatures) external returns (bytes32 head) {
        uint256 n = steps.length / STEP_BYTES;
        require(n > 0 && n <= MAX_STEPS && steps.length == n * STEP_BYTES, "anchor: steps");
        uint64 from = lastSeq + 1;
        uint64 seq = lastSeq;
        head = lastHead;
        for (uint256 o = 0; o < steps.length; o += STEP_BYTES) {
            seq += 1;
            head = keccak256(abi.encodePacked(PREFIX, block.chainid, headVault, seq, uint64(bytes8(steps[o:o + 8])), head, bytes32(steps[o + 8:o + 40]), bytes32(steps[o + 40:o + 72])));
            headAt[seq] = head;
        }
        (address[] memory list, uint256 need) = signers();
        _check(head, signatures, list, need);
        lastSeq = seq;
        lastHead = head;
        emit Anchored(from, seq, head, msg.sender);
    }

    /// @notice 1: this head stands at this place; 0: nothing stands there yet (or the place is before the start); -1: another head stands there
    function compare(uint256 seq, bytes32 head) external view returns (int8) {
        bytes32 h = headAt[seq];
        if (h == bytes32(0)) return 0;
        return h == head ? int8(1) : int8(-1);
    }

    /// @notice the newest place and its head in one call
    function last() external view returns (uint64 seq, bytes32 head) {
        return (lastSeq, lastHead);
    }

    /// @notice the servers whose signatures count, and how many are needed
    function signers() public view returns (address[] memory list, uint256 need) {
        if (rulesVault == address(0)) return (_signers, _threshold);
        return _fromVault(rulesVault, minSigners);
    }

    function _fromVault(address vault, uint256 least) private view returns (address[] memory list, uint256 need) {
        list = IOysBioPrivateVaultRules(vault).rules().attestors;
        need = list.length / 2 + 1;
        if (need < least) need = least;
    }

    function _check(bytes32 head, bytes memory signatures, address[] memory list, uint256 need) private pure {
        require(need <= list.length, "anchor: too few servers");
        uint256 count = signatures.length / 65;
        require(signatures.length == count * 65 && count <= list.length, "anchor: wrong signatures");
        require(count >= need, "anchor: not enough signatures");
        uint256 next = 0;
        for (uint256 i = 0; i < count; i++) {
            bytes32 r;
            bytes32 s;
            uint8 v;
            assembly {
                let p := add(add(signatures, 32), mul(i, 65))
                r := mload(p)
                s := mload(add(p, 32))
                v := byte(0, mload(add(p, 64)))
            }
            require((v == 27 || v == 28) && uint256(s) <= HALF_N, "anchor: wrong signatures");
            address who = ecrecover(head, v, r, s);
            while (next < list.length && list[next] != who) next++;
            require(who != address(0) && next < list.length, "anchor: wrong signatures");
            next++; // ascending, each server once
        }
    }

    // ---- list mode: the owner (a timelock) ----

    function setSigners(address[] calldata list, uint256 threshold) external {
        require(msg.sender == owner && owner != address(0), "anchor: not the owner");
        require(threshold >= minSigners, "anchor: threshold");
        _setSigners(list, threshold);
    }

    function _setSigners(address[] memory list, uint256 threshold) private {
        require(list.length >= 2 && list.length <= MAX_SIGNERS, "anchor: number of servers");
        for (uint256 i = 0; i < list.length; i++) require(list[i] != address(0) && (i == 0 || list[i - 1] < list[i]), "anchor: servers ascending");
        require(threshold >= 2 && threshold <= list.length && threshold * 2 > list.length, "anchor: threshold");
        _signers = list;
        _threshold = threshold;
        emit SignersChanged(list, threshold);
    }

    function transferOwnership(address newOwner) external {
        require(msg.sender == owner && owner != address(0), "anchor: not the owner");
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner && msg.sender != address(0), "anchor: not the pending owner");
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }
}
