// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @title OysBio quantum vault, version 0.2
/// @notice A wallet contract whose only key is a hash-based one-time signature: Winternitz (w = 16) over keccak256.
///         Its security rests on keccak256 alone, not on elliptic curves, so a quantum computer running Shor's
///         algorithm, which breaks the ECDSA keys of ordinary accounts, cannot forge it.
///
///         Every one-time key signs exactly one message. The message names the hash of the next key, and the vault
///         switches to that key before it makes the call, whether the call succeeds or not. A key therefore never
///         signs twice on chain. The signer must also never sign two different messages with one key off chain:
///         a second signature from the same key lets others forge messages (see scripts/quantum-vault.mjs, which
///         keeps a journal and refuses that).
///
///         Anyone may submit a signed message; the submitter only pays the gas. Its own account (ECDSA or not) has no
///         power over the vault.
/// @dev Message: keccak256(abi.encode(DOMAIN, chainid, vault, nonce, to, value, keccak256(data), minGas, nextKeyHash)).
///      Digits: the 64 base-16 digits of the message, most significant first, then a checksum c = sum(15 - digit)
///      as three base-16 digits (c <= 960). Chain step j of element i: keccak256(abi.encode(salt, i << 8 | j, x)).
///      Public key element i = 15 steps from the secret element; the signature element i = digit_i steps from it.
///      Key hash = keccak256(abi.encodePacked(salt, pk[0..66])). The salt is public and unique per vault, so the
///      hashes of one vault are of no use against another (no multi-target attacks).
///      No owner, no upgrade, no delegatecall, no self-destruct.
///      0.2.0: the gas check of `execute` runs after the call data is copied to memory, so the cost of that copy
///      (which grows with the square of its size) can no longer eat into the gas the signed call must receive.
///      Everything else, the message format and the key scheme are those of 0.1.1.
contract OysBioQuantumVaultV2 {
    string public constant VERSION = "0.2.0";
    /// @notice Domain tag of every signed message.
    bytes32 public constant DOMAIN = keccak256("OysBio Quantum Vault v1");
    /// @notice Number of hash chains: 64 message digits and 3 checksum digits.
    uint256 public constant CHAINS = 67;
    uint256 private constant STEPS = 15; // w - 1

    /// @notice Public value mixed into every hash of this vault.
    bytes32 public immutable salt;
    /// @notice Hash of the one-time public key that signs the next message.
    bytes32 public keyHash;
    /// @notice Number of messages executed so far; part of every message.
    uint256 public nonce;

    event Executed(uint256 indexed nonce, address indexed to, uint256 value, bool success, bytes32 nextKeyHash);
    event Received(address indexed from, uint256 amount);

    error BadSignature();
    error ZeroKey();
    error NotEnoughGas();

    constructor(bytes32 salt_, bytes32 keyHash_) payable {
        if (keyHash_ == bytes32(0)) revert ZeroKey();
        salt = salt_;
        keyHash = keyHash_;
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// @notice The message the current key signs for a call.
    function messageHash(uint256 nonce_, address to, uint256 value, bytes calldata data, uint256 minGas, bytes32 nextKeyHash)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(DOMAIN, block.chainid, address(this), nonce_, to, value, keccak256(data), minGas, nextKeyHash));
    }

    /// @notice Runs one signed call: checks the signature against the current key, switches to the next key, then
    ///         calls `to` with `value` and `data`. A failing call does not undo the key switch: the key has signed its
    ///         message and is retired either way; `success` reports the call.
    /// @dev The call's return data is never copied (0.1.1): a callee that returns or reverts with a huge buffer could
    ///      otherwise make the copy run out of gas, so that every submission of a signed message reverts and the
    ///      vault stays stuck on a key whose signature is already public.
    /// @param minGas The gas the call must at least have; a submitter who sends less is refused (the key stays), so a
    ///        signed call cannot be made to fail on purpose by starving it.
    function execute(
        address to,
        uint256 value,
        bytes calldata data,
        uint256 minGas,
        bytes32 nextKeyHash,
        bytes32[67] calldata sig
    ) external returns (bool success) {
        if (nextKeyHash == bytes32(0)) revert ZeroKey();
        uint256 n = nonce;
        if (publicKeyHash(messageHash(n, to, value, data, minGas, nextKeyHash), sig) != keyHash) revert BadSignature();
        keyHash = nextKeyHash;
        nonce = n + 1;
        // the 1/64 that a call keeps back (EIP-150) plus room for the value transfer and the rest of this function
        success = _call(to, value, data, (minGas * 64) / 63 + 50_000);
        emit Executed(n, to, value, success, nextKeyHash);
    }

    /// @dev Copies the call data, then checks the gas (0.2.0: the memory cost of the copy is already paid), then calls.
    function _call(address to, uint256 value, bytes calldata data, uint256 need) private returns (bool success) {
        bool starved;
        assembly ("memory-safe") {
            let p := mload(0x40) // scratch past the free pointer, which is not moved
            calldatacopy(p, data.offset, data.length)
            starved := lt(gas(), need)
            if iszero(starved) { success := call(gas(), to, value, p, data.length, 0, 0) }
        }
        if (starved) revert NotEnoughGas();
    }

    /// @notice The key hash that `sig` proves for message `m`. Equal to `keyHash` only for a real signature of `m`
    ///         by the current key.
    function publicKeyHash(bytes32 m, bytes32[67] calldata sig) public view returns (bytes32) {
        bytes32 s = salt;
        bytes32[67] memory pk;
        uint256 checksum;
        for (uint256 i; i < 64; ++i) {
            uint256 d = (uint256(m) >> (252 - 4 * i)) & 0xf;
            checksum += STEPS - d;
            pk[i] = _finish(s, i, d, sig[i]);
        }
        pk[64] = _finish(s, 64, (checksum >> 8) & 0xf, sig[64]);
        pk[65] = _finish(s, 65, (checksum >> 4) & 0xf, sig[65]);
        pk[66] = _finish(s, 66, checksum & 0xf, sig[66]);
        return keccak256(abi.encodePacked(s, pk));
    }

    // Receiving NFTs: safe transfers to this vault must not be refused.
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == 0x4e2312e0; // ERC-165, ERC-1155 receiver
    }

    /// @dev Runs element `i` from step `d` to the end of its chain.
    function _finish(bytes32 s, uint256 i, uint256 d, bytes32 x) private pure returns (bytes32) {
        for (uint256 j = d; j < STEPS; ++j) x = _step(s, i, j, x);
        return x;
    }

    /// @dev One chain step: keccak256(abi.encode(salt, i << 8 | j, x)), in scratch memory past the free pointer.
    function _step(bytes32 s, uint256 i, uint256 j, bytes32 x) private pure returns (bytes32 r) {
        assembly ("memory-safe") {
            let p := mload(0x40)
            mstore(p, s)
            mstore(add(p, 0x20), or(shl(8, i), j))
            mstore(add(p, 0x40), x)
            r := keccak256(p, 0x60)
        }
    }
}
