// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio Chat
/// @notice Messages written into the chain, for good. The app encrypts every message on the sender's device, once for
///         the receiver and once for the sender, before it comes here; this contract only stores the locked bytes in an
///         event. It never sees a key or a plain text, and nobody (the sender, the receiver, OysBio) can change or delete
///         a message afterwards.
///
///         Two forms:
///         - send(to, data): who writes to whom is public (the event names both addresses), the content is locked. Coins
///           sent with the call go to the receiver in the same call, so a payment can carry a note.
///         - post(tag, data) and postMany: the event names no address. A relay usually sends these for its users, so the
///           chain shows only the relay; every app tries its own key on each one to find the messages for its owner.
///
///         Chat keys: an address publishes its public chat key with setKey. The key itself is in the Key event; the block
///         of that event and the hash of the key are kept here, so an app finds and checks a key with one request.
///
///         Finding messages without an index: every event carries the block of the previous one of its kind (to the same
///         receiver, from the same sender, or the previous sealed message), so an app walks back from lastIn, lastOut or
///         lastSealed one block at a time.
/// @dev No owner, no fee, no upgrade, no pause, no self-destruct. It holds no coins: what send() receives leaves in the
///      same call, and there is no receive or fallback function.
contract OysBioChat {
    string public constant VERSION = "1.0.0";
    /// @notice The largest key and the largest message, in bytes.
    uint256 public constant MAX_KEY = 4096;
    uint256 public constant MAX_DATA = 8192;
    /// @notice The most sealed messages in one postMany call.
    uint256 public constant MAX_BATCH = 64;

    /// @notice Block of an address's last Key event (0: it has published none).
    mapping(address => uint64) public keyBlock;
    /// @notice keccak256 of that key.
    mapping(address => bytes32) public keyHash;
    /// @notice Block of the last message to an address, and from an address (0: none).
    mapping(address => uint64) public lastIn;
    mapping(address => uint64) public lastOut;
    /// @notice Block of the last sealed message, and how many there are.
    uint64 public lastSealed;
    uint256 public sealedCount;

    event Key(address indexed owner, bytes key, uint64 previous);
    event Message(address indexed from, address indexed to, uint256 value, bytes data, uint64 prevIn, uint64 prevOut);
    event Sealed(bytes32 indexed tag, bytes data, uint64 previous);

    error EmptyData();
    error TooLarge();
    error BadReceiver();
    error PaymentFailed();
    error BadBatch();

    /// @notice Publishes (or replaces) the caller's public chat key. Messages sent before a new key stay readable only
    ///         with the key they were locked for.
    function setKey(bytes calldata key) external {
        if (key.length == 0) revert EmptyData();
        if (key.length > MAX_KEY) revert TooLarge();
        uint64 previous = keyBlock[msg.sender];
        keyBlock[msg.sender] = uint64(block.number);
        keyHash[msg.sender] = keccak256(key);
        emit Key(msg.sender, key, previous);
    }

    /// @notice A message to `to`; coins sent with it go to `to` now, or the whole call fails.
    function send(address to, bytes calldata data) external payable {
        if (to == address(0) || to == address(this)) revert BadReceiver();
        if (data.length == 0) revert EmptyData();
        if (data.length > MAX_DATA) revert TooLarge();
        uint64 prevIn = lastIn[to];
        uint64 prevOut = lastOut[msg.sender];
        uint64 b = uint64(block.number);
        lastIn[to] = b;
        lastOut[msg.sender] = b;
        emit Message(msg.sender, to, msg.value, data, prevIn, prevOut);
        if (msg.value != 0) {
            (bool ok, ) = to.call{value: msg.value}("");
            if (!ok) revert PaymentFailed();
        }
    }

    /// @notice A sealed message: no address in the event. `tag` has no meaning here; relays give a random one.
    function post(bytes32 tag, bytes calldata data) external {
        _post(tag, data);
    }

    /// @notice Several sealed messages in one transaction (a relay's batch).
    function postMany(bytes32[] calldata tags, bytes[] calldata data) external {
        uint256 n = tags.length;
        if (n == 0 || n != data.length || n > MAX_BATCH) revert BadBatch();
        for (uint256 i; i < n; ++i) _post(tags[i], data[i]);
    }

    function _post(bytes32 tag, bytes calldata data) private {
        if (data.length == 0) revert EmptyData();
        if (data.length > MAX_DATA) revert TooLarge();
        uint64 previous = lastSealed;
        lastSealed = uint64(block.number);
        unchecked {
            ++sealedCount;
        }
        emit Sealed(tag, data, previous);
    }
}
