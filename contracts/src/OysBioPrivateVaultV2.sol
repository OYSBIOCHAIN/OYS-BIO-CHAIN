// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio private vault, version 1.1
/// @notice Holds the OYS behind the private transactions of the Mainnet. It is an ordinary, public contract: everybody sees
///         what comes in, what goes out and what it holds. Coins leave it only in batches that the validators of the
///         service (attestors) have signed, within a limit for every 24 hours. One attestor alone can stop it for a while.
/// @dev    The same operations, checks, digests, logs and storage slots as the vault rule of the node on the Testnet
///         (audit/private-tx-20261214/SPEC-vault.md), so the service reads and signs for both in the same way, and the two are
///         compared step by step in the tests. What is different here, on purpose:
///           - deposits are refused instead of lost when they could not be counted: from a contract, too small, with a part
///             below one gwei, while paused, after the end of deposits, or above what the vault may hold;
///           - operations come from a wallet directly, never from a contract: the service reads the transactions of a block;
///           - the rules are changed by the owner (a timelock), not by a release of the node.
///         No upgrade, no self-destruct, and no function that sends coins anywhere without the signatures.
///         Version 1.1.0, for the next installation (the vault of 1.0.0 keeps running as it is):
///           - the vault counts what it holds itself (`recorded`: deposits in, payments out). Coins pushed in without a
///             deposit (a contract that destroys itself) no longer count for the deposit ceiling or the limit for 24 hours
///             (register 12.8, OYS-1014);
///           - the limit for 24 hours drains for as long as it takes, not at most 100 days, so a large cut of the limit
///             never stops withdrawals for good (register 12.0, OYS-675);
///           - `setRules` names the hash of the rules it replaces (`rulesHash`): an older proposal waiting in the timelock
///             fails as soon as any other change of the rules has run (register 12.0, OYS-674).
contract OysBioPrivateVaultV2 {
    string public constant VERSION = "1.1.0";

    // ---- slots 0 to 6, and one for each attestor: the same places as in the node. Nothing may be put before them. ----
    /// @notice The number of the last batch.
    uint256 public number;
    /// @notice The digest of the last batch: the next one names it.
    bytes32 public digest;
    /// @notice The head of the ledger in the last batch.
    bytes32 public book;
    /// @notice The first block after the last pause: paused while the block is below it.
    uint256 public pausedUntil;
    /// @notice The counter of the last pause or resume.
    uint256 public pauseCounter;
    /// @notice What has left in the last 24 hours, as of outflowTime (see outflowRoom).
    uint256 public outflow;
    /// @notice The time of the last batch.
    uint256 public outflowTime;
    // the slot with the number of an attestor's address: the first block after the last pause that this attestor has made

    struct Rules {
        address[] attestors; // 3 to 15, ascending
        uint16 threshold; // signatures of a batch: more than half of them
        uint16 maxPayments; // of one batch
        uint32 pauseBlocks; // how long one attestor can stop the vault
        uint32 restBlocks; // how long the same attestor has to wait after that
        uint8 percent; // of the balance that may leave in 24 hours,
        uint64 floorOys; // but this much in any case,
        uint64 capOys; // and never more than this
        uint128 minDeposit; // wei
        uint128 maxHeld; // wei: no deposit brings the balance above it. 0: closed for deposits; withdrawals go on
        uint64 depositsUntil; // the time from which no deposit is taken any more; withdrawals go on
    }

    Rules private _rules;

    /// @notice The only account that can change the rules: the timelock of the treasury.
    address public owner;
    address public pendingOwner;
    /// @notice What the vault holds by its own count: deposits in, payments out. Coins that came in another way are not in it.
    uint256 public recorded;

    uint256 private constant OYS = 1 ether;
    uint256 private constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    uint256 private constant PAUSE_AHEAD = 1200; // blocks
    bytes4 private constant BATCH = "OVS1";
    bytes4 private constant PAUSE = "OVP1";

    event VaultDeposit(address indexed from, uint256 amount);
    event VaultPayment(address indexed to, uint64 indexed batch, uint256 amount);
    event VaultBatch(uint64 indexed batch, bytes32 digest, bytes32 book, uint256 total);
    event VaultPause(uint64 indexed counter, address indexed attestor, uint64 until);
    event RulesChanged(Rules rules);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    modifier onlyOwner() {
        if (msg.sender != owner) revert("vault: not the owner");
        _;
    }

    constructor(address owner_, Rules memory rules_) {
        if (owner_ == address(0)) revert("vault: no owner");
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
        _setRules(rules_);
    }

    // ---- coins in ----

    /// @notice A deposit: an ordinary transfer of OYS from a wallet. It counts for the address it comes from.
    receive() external payable {
        _onlyWallet();
        if (block.number < pausedUntil) revert("vault: paused");
        if (block.timestamp >= _rules.depositsUntil) revert("vault: closed for deposits");
        if (msg.value < _rules.minDeposit) revert("vault: below the smallest deposit");
        if (msg.value % 1 gwei != 0) revert("vault: whole gwei only");
        uint256 held = recorded + msg.value;
        if (held > _rules.maxHeld) revert("vault: full, no more deposits now");
        recorded = held;
        emit VaultDeposit(msg.sender, msg.value);
    }

    // ---- coins out, and the pause ----

    /// @notice An operation signed by attestors. Anybody may send it; the format is in SPEC-vault.md.
    ///   batch:  "OVS1" | number 8 | previous 32 | book 32 | count 2 | count x (to 20 | amount 16) | signatures
    ///   pause:  "OVP1" | action 1 | counter 8 | last 8 | signatures
    fallback() external {
        _onlyWallet();
        bytes calldata data = msg.data;
        bytes4 what = data.length < 4 ? bytes4(0) : bytes4(data[:4]);
        if (what == BATCH) _batch(data);
        else if (what == PAUSE) _pause(data);
        else revert("vault: unknown operation");
    }

    // The service reads the transactions of a block, not the calls inside them. So a deposit or a batch from inside a contract
    // would never be seen: it is refused. The second half is for wallets with code (EIP-7702), should the chain ever get them.
    function _onlyWallet() private view {
        // solhint-disable-next-line avoid-tx-origin
        if (msg.sender != tx.origin || msg.sender.code.length != 0) revert("vault: only from a wallet");
    }

    function _batch(bytes calldata data) private {
        if (data.length < 78) revert("vault: batch is cut off");
        uint256 count = uint16(bytes2(data[76:78]));
        if (count > _rules.maxPayments) revert("vault: too many payments");
        uint256 end = 78 + 36 * count;
        if (data.length < end) revert("vault: batch is cut off");
        uint256 total;
        for (uint256 pos = 78; pos < end; pos += 36) {
            (address to, uint256 amount) = _payment(data, pos);
            if (amount == 0) revert("vault: payment of nothing");
            if (to == address(0) || to == address(this)) revert("vault: payment to a wrong address");
            total += amount;
        }
        bytes32 signedDigest = digestOf(data[:end]);
        _signers(signedDigest, data[end:], _rules.threshold, _rules.attestors.length);
        if (block.number < pausedUntil) revert("vault: paused");
        uint256 batch = uint64(bytes8(data[4:12]));
        if (batch != number + 1) revert("vault: not the next batch");
        if (bytes32(data[12:44]) != digest) revert("vault: does not follow the last batch");
        uint256 held = recorded;
        if (total > held) revert("vault: more than the vault holds");
        (uint256 half, uint256 left) = _flow(held);
        if (left + total > half) revert("vault: above the limit for 24 hours");

        // everything is written before the first coin leaves
        bytes32 head = bytes32(data[44:76]);
        number = batch;
        digest = signedDigest;
        book = head;
        outflow = left + total;
        outflowTime = block.timestamp;
        recorded = held - total;
        for (uint256 pos = 78; pos < end; pos += 36) {
            (address to, uint256 amount) = _payment(data, pos);
            _pay(to, amount);
            // forge-lint: disable-next-line(unsafe-typecast)
            emit VaultPayment(to, uint64(batch), amount);
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        emit VaultBatch(uint64(batch), signedDigest, head, total);
    }

    function _payment(bytes calldata data, uint256 pos) private pure returns (address to, uint256 amount) {
        to = address(bytes20(data[pos:pos + 20]));
        amount = uint128(bytes16(data[pos + 20:pos + 36]));
    }

    // One receiver must never hold up the payments of the others: whoever does not take the coins with the 2,300 gas of a
    // plain transfer (code that came to the address later) gets them credited without a call, as in the node.
    function _pay(address to, uint256 amount) private {
        assembly ("memory-safe") {
            if iszero(call(0, to, amount, 0, 0, 0, 0)) {
                mstore(0x00, to)
                mstore8(0x0b, 0x73) // PUSH20 to
                mstore8(0x20, 0xff) // SELFDESTRUCT
                if iszero(create(amount, 0x0b, 0x16)) { revert(0, 0) }
            }
        }
    }

    function _pause(bytes calldata data) private {
        if (data.length < 21 || uint8(data[4]) > 1) revert("vault: wrong pause");
        bool on = uint8(data[4]) == 1;
        uint256 counter = uint64(bytes8(data[5:13]));
        uint256 last = uint64(bytes8(data[13:21]));
        if (block.number > last) revert("vault: this pause or resume is too late");
        if (last - block.number > PAUSE_AHEAD) revert("vault: last block too far ahead");
        uint256 need = on ? 1 : _rules.attestors.length;
        address who = _signers(digestOf(data[:21]), data[21:], need, need);
        if (counter != pauseCounter + 1) revert("vault: not the next pause or resume");
        uint256 until = block.number;
        if (on) {
            until += _rules.pauseBlocks;
            uint256 before = lastPauseOf(who);
            if (before != 0 && block.number < before + _rules.restBlocks) revert("vault: this attestor has paused before");
            if (until <= pausedUntil) revert("vault: nothing to change");
            assembly ("memory-safe") { sstore(who, until) }
            pausedUntil = until;
        } else {
            if (block.number >= pausedUntil) revert("vault: nothing to change");
            who = address(0);
            pausedUntil = 0;
        }
        pauseCounter = counter;
        // forge-lint: disable-next-line(unsafe-typecast)
        emit VaultPause(uint64(counter), who, uint64(until));
    }

    // At least `need` and at most `most` signatures of different attestors, by ascending address, nothing else behind them.
    // One form of each signature only: low s, v 0 or 1. Returns the last signer.
    function _signers(bytes32 hash, bytes calldata signatures, uint256 need, uint256 most) private view returns (address who) {
        if (signatures.length % 65 != 0 || signatures.length / 65 > most) revert("vault: wrong signatures");
        if (signatures.length / 65 < need) revert("vault: not enough signatures");
        address[] memory list = _rules.attestors;
        uint256 next; // the first attestor that may still come
        for (uint256 pos = 0; pos < signatures.length; pos += 65) {
            bytes32 s = bytes32(signatures[pos + 32:pos + 64]);
            uint8 v = uint8(signatures[pos + 64]);
            if (v > 1 || uint256(s) > HALF_N) revert("vault: wrong signatures");
            who = ecrecover(hash, v + 27, bytes32(signatures[pos:pos + 32]), s);
            while (next < list.length && list[next] != who) next++;
            if (who == address(0) || next == list.length) revert("vault: wrong signatures");
            next++;
        }
    }

    // ---- the limit for 24 hours ----

    // half: what may leave at once, half of the limit. left: what has left and does not count as drained yet.
    function _flow(uint256 held) private view returns (uint256 half, uint256 left) {
        uint256 limit = (held / 100) * _rules.percent;
        if (limit < _rules.floorOys * OYS) limit = _rules.floorOys * OYS;
        if (limit > _rules.capOys * OYS) limit = _rules.capOys * OYS;
        half = limit / 2;
        uint256 time = block.timestamp > outflowTime ? block.timestamp - outflowTime : 0;
        // no ceiling on the time (1.1.0): half <= 5e25 wei and time < 2^64, so the product cannot overflow
        uint256 drained = (half * time) / 1 days;
        left = outflow > drained ? outflow - drained : 0;
    }

    // ---- what everybody can read ----

    /// @notice What the attestors sign for an operation (without its signatures).
    function digestOf(bytes calldata operation) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19OysBio private vault v1\n", block.chainid, address(this), operation));
    }

    /// @notice How much may leave now, in wei, were a batch carried out in this block.
    function outflowRoom() external view returns (uint256) {
        uint256 held = recorded;
        (uint256 half, uint256 left) = _flow(held);
        uint256 room = half > left ? half - left : 0;
        return room < held ? room : held;
    }

    /// @notice The first block after the last pause that this attestor has made; 0: none.
    function lastPauseOf(address attestor) public view returns (uint256 until) {
        assembly ("memory-safe") { until := sload(and(attestor, 0xffffffffffffffffffffffffffffffffffffffff)) }
    }

    function rules() external view returns (Rules memory) { return _rules; }

    /// @notice The hash a change of the rules must name: keccak256 of the ABI encoding of the rules of now.
    function rulesHash() public view returns (bytes32) { return keccak256(abi.encode(_rules)); }

    // ---- the owner ----

    /// @notice Other rules, from this block on. A batch that was signed before needs the signatures of the attestors of now.
    ///         `current` is the rulesHash() the change was written against: when other rules ran in between, it fails.
    function setRules(Rules calldata next, bytes32 current) external onlyOwner {
        if (current != rulesHash()) revert("vault: the rules changed since this proposal");
        _setRules(next);
    }

    function _setRules(Rules memory next) private {
        uint256 n = next.attestors.length;
        if (n < 3 || n > 15) revert("vault: 3 to 15 attestors");
        for (uint256 i = 0; i < n; i++) {
            // above 2^64: their slots are never those of the variables above
            if (uint160(next.attestors[i]) <= type(uint64).max || next.attestors[i] == address(this)) revert("vault: wrong attestor");
            if (i > 0 && next.attestors[i] <= next.attestors[i - 1]) revert("vault: attestors must ascend");
        }
        if (uint256(next.threshold) * 2 <= n || next.threshold > n) revert("vault: threshold");
        if (next.maxPayments == 0 || next.maxPayments > 500) revert("vault: maxPayments");
        if (next.pauseBlocks == 0 || next.pauseBlocks > 1_000_000 || next.restBlocks < next.pauseBlocks || next.restBlocks > 10_000_000) revert("vault: pause");
        if (next.percent == 0 || next.percent > 100 || next.floorOys == 0 || next.floorOys > next.capOys || next.capOys > 100_000_000) revert("vault: limits");
        if (next.minDeposit < OYS) revert("vault: minDeposit"); // the service counts nothing below 1 OYS
        _rules = next;
        emit RulesChanged(next);
    }

    /// @notice Names the next owner; nothing changes until it accepts. address(0) takes the offer back.
    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner || msg.sender == address(0)) revert("vault: not the next owner");
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }
}
