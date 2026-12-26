// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC721} from "oz54/token/ERC721/ERC721.sol";
import {ERC721Enumerable} from "oz54/token/ERC721/extensions/ERC721Enumerable.sol";
import {Base64} from "oz54/utils/Base64.sol";
import {Strings} from "oz54/utils/Strings.sol";

/// @title OysBio Names
/// @notice Names for addresses on OysBio Chain: a wallet can be found by a name its holder remembers (for example
///         "arnold07") instead of its 0x address. A wallet works the same without a name.
///
///         A name is 5 to 10 characters of a-z and 0-9 only (no hyphen or other sign since 1.3.0), and it may
///         not start with "0x". A name is refused when its look-alike form ("skeleton") is already held: the skeleton maps
///         0->o, 1->l, i->l, 5->s, 8->b, w->vv, then maps the pairs rn->m, vv->w, cl->d (left to right),
///         so "arn0ld07" cannot be registered while "arnold07" is held. A name whose skeleton starts with a reserved word
///         (admin, wallet, faucet, bridge, support, official, treasury, explorer, validator; see _reserved) or contains the
///         brand "oysbio" can never be registered.
///
///         Every name is an ERC-721 token (token id = the name as bytes32, characters left-aligned), so it can be
///         transferred (transferFrom, safeTransferFrom) and sold on any NFT market. A name that has expired cannot be
///         transferred. A transfer clears the sender's primary name only when the transferred name IS that primary name.
///         The receiver never gets a primary name from a transfer (1.5.0): it picks one with setPrimary, so a name sent to
///         an address cannot take away its free name.
///
///         One free name: an address without a primary name registers one free (the gasless relayer may send it); that name
///         becomes its primary name. While an address has a primary name that is registered or in grace, every further
///         name costs `fee`. The primary name is only ever a name the address registered itself or picked with setPrimary,
///         so received names do not count until their holder makes one of them primary (1.5.0). A free name
///         lasts one period and renews free for the address that registered it (1.6.0): each address renews one free name
///         per period, from the last eighth of the period after its last free registration or renewal (freeRenewalFrom);
///         a received free name is kept only with makePermanent (exactly `fee`, once) or runs out. An address with a
///         primary name pays `fee` (1,000 OYS on the public networks) once for each further name, sent with register
///         (exactly `fee`, no relayer) and passed on at once to `feeVault`. A bought name never expires (its expiry is
///         PERMANENT, which travels with the token) and is never renewed (1.4.0: no yearly fee).
///
///         Every registration and renewal also carries a proof of work (keccak256(name, owner, chainId, this contract,
///         round, powNonce) must start with difficultyOf(name) zero bits: `difficulty` for 8 to 10 characters, 2 more for 7,
///         4 more for 6, 6 more for 5; round is 0 to register and the current expiry to renew), and a registration first
///         stores a commitment (commit(commitmentOf(name, owner, secret))) that it reveals at least MIN_COMMIT_BLOCKS blocks
///         and at most MAX_COMMIT_AGE seconds later, so nobody who sees a registration waiting can take the name first.
///
///         A free name lasts one period (365 days on the public networks) unless renewed. After expiry there is a grace period
///         (30 days) in which the name no longer resolves, cannot be transferred, and only its holder can renew or release
///         it; after that anyone can register it again (the stale token is burnt and a new one minted). A released name, a
///         bought one too, is gone: registered again, it is free or bought by the rules above, for its new holder.
///
///         Gasless use: registerFor (a free name), renewFor (a free renewal) and releaseFor take the holder's EIP-712
///         signature with a per-holder nonce and a deadline at most MAX_DEADLINE ahead. Signatures are checked with
///         ecrecover; a smart account (ERC-1271) calls the direct functions itself. The Register signature binds the
///         commitment secret (1.5.0), and useNonce lets a holder void every signature it has given that is not used yet.
/// @dev No owner, no admin, no upgrade, no pause, no self-destruct. Difficulty, period, grace, fee and fee vault are fixed at
///      deployment. The contract never holds coins: a fee is forwarded in the same call. Changes in 1.4.0 (owner decision
///      24 Dec 2026): a further name is paid once and never expires; paid renewals and renewalFee are gone; a free name
///      renews free whether or not it is the primary name (still one free renewal per address per period). Changes in 1.5.0
///      (independent review IR-1..IR-5): a transfer gives the receiver no primary name; the price depends on the primary
///      name only, so a registration burns at most one stale name (a stale primary name) and its gas is bounded; the
///      Register signature binds the secret; useNonce voids outstanding signatures. Changes in 1.6.0 (OYS-1172, OYS-1180,
///      owner approval 24 Dec 2026): only the address that registered a free name (registrant) renews it free, a received
///      free name is kept with makePermanent (exactly `fee`, once) or runs out; a name burnt in a block cannot be registered
///      again in that block (RemintSameBlock) and mintBlock tells a market which registration a token is; the constructor
///      copies the names of the earlier registry (1.5.0 cannot be upgraded) with their holders, expiries, primary names
///      and free-renewal times, and nothing can add or change a name after deployment except the public functions below.
contract OysBioNames is ERC721Enumerable {
    using Strings for uint256;

    string public constant VERSION = "1.6.0";
    uint256 public constant MIN_LENGTH = 5;
    uint256 public constant MAX_LENGTH = 10;
    /// @notice A commitment can be revealed from this many blocks after the block that stored it ...
    uint256 public constant MIN_COMMIT_BLOCKS = 2;
    /// @notice ... and until this many seconds after it.
    uint256 public constant MAX_COMMIT_AGE = 1 days;
    /// @notice A signed request may not run longer than this from the block it is used in.
    uint256 public constant MAX_DEADLINE = 1 days;
    /// @notice The expiry of a bought name: it never expires (1.4.0).
    uint64 public constant PERMANENT = type(uint64).max;

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 public constant REGISTER_TYPEHASH =
        keccak256("Register(string name,address owner,bytes32 secret,uint256 powNonce,uint256 nonce,uint256 deadline)");
    bytes32 public constant RENEW_TYPEHASH = keccak256("Renew(string name,address owner,uint256 powNonce,uint256 nonce,uint256 deadline)");
    bytes32 public constant RELEASE_TYPEHASH = keccak256("Release(string name,address owner,uint256 nonce,uint256 deadline)");
    /// @dev The skeleton of "oysbio" ("oysblo") as six bytes: no name may contain it.
    uint256 private constant BRAND = 0x6f7973626c6f;
    /// @dev Upper half of the secp256k1 order: signatures with a larger s are refused (no second form of a signature).
    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    /// @notice Leading zero bits the proof of work needs for a name of 8 to 10 characters (difficultyOf for any name).
    uint8 public immutable difficulty;
    /// @notice Length of a registration or renewal, and of the grace period after it, in seconds.
    uint64 public immutable period;
    uint64 public immutable grace;
    /// @notice The one-time price of a second (or further) name, in wei of the native coin.
    uint256 public immutable fee;
    /// @notice Where every fee goes (OysBioFeeVault).
    address public immutable feeVault;
    uint256 private immutable _chainId;
    bytes32 private immutable _domain;

    /// @dev name => expiry (PERMANENT for a bought name). The holder is the token's owner. A name whose grace period has passed is stale: its token is
    ///      burnt when its name, its skeleton or its holder is used again.
    mapping(bytes32 => uint64) private _expiry;
    /// @dev skeleton => the name that holds it.
    mapping(bytes32 => bytes32) private _bySkeleton;
    /// @dev address => its primary name (reverse record); always a name that address holds.
    mapping(address => bytes32) private _primary;
    /// @notice The time of the last free registration or free renewal of each address.
    mapping(address => uint64) public lastFree;
    /// @notice The next signature nonce of each address (registerFor, renewFor, releaseFor).
    mapping(address => uint256) public nonces;
    /// @notice 1.6.0 (OYS-1180): the address that registered the name's current token (for a copied name: its holder at
    ///         deployment); only it renews the name free. A transfer does not change it.
    mapping(bytes32 => address) public registrant;
    /// @notice 1.6.0 (OYS-1172): the block in which the name's current token was minted (0: none). A market or a buy guard
    ///         records it with a listing and refuses a purchase when it changed.
    mapping(bytes32 => uint64) public mintBlock;
    /// @dev 1.6.0 (OYS-1172): the block in which the name was last burnt; it is not registered again in that block.
    mapping(bytes32 => uint64) private _burntBlock;

    /// @notice A name copied from the earlier registry at deployment (1.6.0): the name as its token id (bytes32, characters
    ///         left-aligned), its holder, its expiry (PERMANENT for a bought name), the holder's last free registration or
    ///         renewal (lastFree there) and whether it is the holder's primary name. (A bytes32 name keeps the constructor's
    ///         argument decoder within the stack limit.)
    struct Seed {
        bytes32 name;
        address holder;
        uint64 expiry;
        uint64 lastFree;
        bool primary;
    }

    struct Commit {
        uint64 blockNumber;
        uint64 time;
    }
    /// @notice commitment => the block and time it was stored (commit), until it is revealed.
    mapping(bytes32 => Commit) public commits;

    enum Status {
        Invalid, // not 5-10 of a-z and 0-9
        Reserved, // looks like a reserved name
        Available, // can be registered now
        Active, // registered and resolving
        Grace, // expired, only the holder can renew or release it
        LookAlike // another name with the same skeleton is registered or in its grace period
    }

    event Registered(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid);
    event Renewed(bytes32 indexed key, string name, address indexed owner, uint64 expiry, uint256 paid);
    event Released(bytes32 indexed key, string name, address indexed owner);
    /// @notice A name whose grace period had passed was removed so that it, its skeleton or its old holder can be used again.
    event Freed(bytes32 indexed key, string name, address indexed previousOwner);
    event Committed(bytes32 indexed commitment, address indexed sender);
    event PrimarySet(address indexed owner, bytes32 indexed key, string name);
    /// @notice `owner` gave up signature nonce `nonce`: every signature it gave with that nonce is void (1.5.0).
    event NonceUsed(address indexed owner, uint256 nonce);
    /// @notice `name` was copied from the earlier registry at deployment (1.6.0); Registered (paid 0) and, for a primary
    ///         name, PrimarySet are emitted with it.
    event Seeded(bytes32 indexed key, string name, address indexed holder, uint64 expiry, bool primary);

    error InvalidName();
    error ReservedName();
    error NameTaken();
    error LookAlikeTaken();
    error WeakProofOfWork();
    error NotHolder();
    error NameExpired();
    error NoName();
    error BadSignature();
    error SignatureExpired();
    error BadConfig();
    error DeadlineTooFar();
    error NoCommit();
    error CommitTooNew();
    error CommitExpired();
    error CommitPending();
    error WrongPayment(uint256 price);
    error NotFreeYet(uint64 from);
    error FeeTransferFailed();
    error Permanent();
    error RemintSameBlock();
    error NotRegistrant();
    error BadSeed();

    /// @param seeds the names of the earlier registry (1.6.0 migration), each minted to its holder without proof of work or
    ///        commitment; validated like a registration (valid, not reserved, no name or look-alike already held), a free
    ///        name's expiry at most one period ahead and not past its grace period, at most one primary name per holder.
    constructor(uint8 difficulty_, uint64 period_, uint64 grace_, uint256 fee_, address feeVault_, Seed[] memory seeds)
        ERC721("OysBio Names", "OYSNAME")
    {
        if (difficulty_ == 0 || difficulty_ > 58) revert BadConfig();
        if (period_ < 8 || period_ > 10 * 365 days || grace_ > 365 days) revert BadConfig();
        if (fee_ == 0 || feeVault_ == address(0)) revert BadConfig();
        difficulty = difficulty_;
        period = period_;
        grace = grace_;
        fee = fee_;
        feeVault = feeVault_;
        _chainId = block.chainid;
        _domain = _buildDomain();
        for (uint256 i = 0; i < seeds.length; i++) _seed(seeds[i], period_, grace_);
    }

    // ------------------------------------------------------------------ writes

    /// @notice Stores a commitment (commitmentOf(name, owner, secret)) that a registration reveals later. Anyone may send it,
    ///         the OysBio relayer too: it hides the name, and only the owner in it can use it.
    function commit(bytes32 commitment) external {
        Commit memory c = commits[commitment];
        if (c.time != 0 && block.timestamp <= uint256(c.time) + MAX_COMMIT_AGE) revert CommitPending();
        commits[commitment] = Commit(uint64(block.number), uint64(block.timestamp));
        emit Committed(commitment, msg.sender);
    }

    /// @notice Registers `name` for the caller: free for one period while the caller holds no name, otherwise send exactly
    ///         `fee` once and the name never expires. It reveals the caller's commitment of (name, caller, secret) and needs the proof of work.
    function register(string calldata name, uint256 powNonce, bytes32 secret) external payable returns (uint64) {
        return _register(name, msg.sender, powNonce, secret, msg.value);
    }

    /// @notice registerFor: a free name for `owner` (which has no primary name), sent by anyone with the owner's EIP-712
    ///         Register signature over the name, the owner, the commitment secret, the proof of work, the nonce and the
    ///         deadline. A name that costs a fee is refused here (WrongPayment): the owner registers it itself.
    function registerFor(string calldata name, address owner, uint256 deadline, uint256 powNonce, bytes32 secret, bytes calldata sig)
        external
        returns (uint64)
    {
        _useSignature(owner, deadline, _registerHash(name, owner, secret, powNonce, deadline), sig);
        return _register(name, owner, powNonce, secret, 0);
    }

    /// @notice Renews the caller's free `name` for one period from now, also during the grace period, free of charge: one
    ///         free renewal per address per period (see freeRenewalFrom). A bought name never expires (Permanent).
    function renew(string calldata name, uint256 powNonce) external returns (uint64) {
        return _renew(name, msg.sender, powNonce);
    }

    /// @notice renewFor: a free renewal for `owner`, sent by anyone with the owner's EIP-712 Renew signature.
    function renewFor(string calldata name, address owner, uint256 deadline, uint256 powNonce, bytes calldata sig) external returns (uint64) {
        _useSignature(owner, deadline, _structHash(RENEW_TYPEHASH, name, owner, powNonce, deadline), sig);
        return _renew(name, owner, powNonce);
    }

    /// @notice 1.6.0 (OYS-1180): the holder of a free name that has not expired (a received one too) pays exactly `fee` once and
    ///         the name never expires. Not for a name in its grace period: its holder renews it first (when it may) or loses it.
    function makePermanent(string calldata name) external payable {
        (bytes32 key,) = _parse(bytes(name));
        if (key == 0) revert InvalidName();
        if (_ownerOf(uint256(key)) != msg.sender) revert NotHolder();
        if (_expiry[key] == PERMANENT) revert Permanent();
        if (block.timestamp >= _expiry[key]) revert NameExpired();
        if (msg.value != fee) revert WrongPayment(fee);
        _expiry[key] = PERMANENT;
        emit Renewed(key, name, msg.sender, PERMANENT, msg.value);
        _payFee(msg.value);
    }

    /// @notice Gives up the caller's `name` at once (its token is burnt). The name and its look-alikes are free again.
    function release(string calldata name) external {
        _release(name, msg.sender);
    }

    /// @notice releaseFor: the same for `owner`, sent by anyone with the owner's EIP-712 Release signature.
    function releaseFor(string calldata name, address owner, uint256 deadline, bytes calldata sig) external {
        _useSignature(owner, deadline, keccak256(abi.encode(RELEASE_TYPEHASH, keccak256(bytes(name)), owner, nonces[owner], deadline)), sig);
        _release(name, owner);
    }

    /// @notice Uses up the caller's current signature nonce, so that no Register, Renew or Release signature it has given
    ///         and that is not used yet can be used any more (1.5.0).
    function useNonce() external {
        uint256 n = nonces[msg.sender];
        unchecked {
            nonces[msg.sender] = n + 1;
        }
        emit NonceUsed(msg.sender, n);
    }

    /// @notice Makes `name`, which the caller holds and which has not expired, the caller's primary name (nameOf).
    function setPrimary(string calldata name) external {
        (bytes32 key,) = _parse(bytes(name));
        if (key == 0) revert InvalidName();
        if (_ownerOf(uint256(key)) != msg.sender) revert NotHolder();
        if (block.timestamp >= _expiry[key]) revert NameExpired();
        _primary[msg.sender] = key;
        emit PrimarySet(msg.sender, key, name);
    }

    // ------------------------------------------------------------------ reads

    /// @notice The address `name` resolves to, or zero when it is not registered, has expired or is not a valid name.
    function addressOf(string calldata name) external view returns (address) {
        (bytes32 key,) = _parse(bytes(name));
        if (key == 0 || block.timestamp >= _expiry[key]) return address(0);
        return _ownerOf(uint256(key));
    }

    /// @notice The primary name of `addr`, or "" when it has none that is still unexpired.
    function nameOf(address addr) external view returns (string memory) {
        bytes32 key = _primary[addr];
        if (key == 0 || block.timestamp >= _expiry[key]) return "";
        return _toString(key);
    }

    /// @notice The primary name of `addr` while it is registered or in its grace period (with its expiry), else ("", 0).
    function heldBy(address addr) external view returns (string memory name, uint64 expiry) {
        bytes32 key = _primary[addr];
        if (key == 0 || !_held(key)) return ("", 0);
        return (_toString(key), _expiry[key]);
    }

    /// @notice The names `owner` holds (registered or in grace; stale ones left out), from token index `start`, at most
    ///         `max`, with their expiries and the total number of tokens of `owner`.
    function namesOf(address owner, uint256 start, uint256 max) external view returns (string[] memory names, uint64[] memory expiries, uint256 total) {
        total = balanceOf(owner);
        uint256 end = start + max > total ? total : start + max;
        uint256 n = end > start ? end - start : 0;
        names = new string[](n);
        expiries = new uint64[](n);
        uint256 k;
        for (uint256 i = start; i < end; i++) {
            bytes32 key = bytes32(tokenOfOwnerByIndex(owner, i));
            if (!_held(key)) continue;
            names[k] = _toString(key);
            expiries[k] = _expiry[key];
            k++;
        }
        assembly {
            mstore(names, k)
            mstore(expiries, k)
        }
    }

    /// @notice The expiry of `name` while it is registered or in its grace period, otherwise 0.
    function expiryOf(string calldata name) external view returns (uint64) {
        (bytes32 key,) = _parse(bytes(name));
        if (key == 0 || !_held(key)) return 0;
        return _expiry[key];
    }

    /// @notice What registering a name costs `owner` now: `fee` while it has a primary name that is registered or in grace,
    ///         else 0 (1.5.0: names it only received do not count until it makes one of them primary).
    function registrationFee(address owner) external view returns (uint256) {
        bytes32 p = _primary[owner];
        return p != 0 && _held(p) ? fee : 0;
    }

    /// @notice Whether `name` was bought and never expires (false when it is not held).
    function isPermanent(string calldata name) external view returns (bool) {
        (bytes32 key,) = _parse(bytes(name));
        return key != 0 && _ownerOf(uint256(key)) != address(0) && _expiry[key] == PERMANENT;
    }

    /// @notice From when `owner` can renew one of its free names free (0: now, or at any time so far).
    function freeRenewalFrom(address owner) public view returns (uint64) {
        uint64 last = lastFree[owner];
        return last == 0 ? 0 : last + period - period / 8;
    }

    /// @notice Everything an app needs before registering or renewing: the status, the holder and expiry (while held),
    ///         and for LookAlike the name that holds the same skeleton.
    function statusOf(string calldata name) external view returns (Status status, address owner, uint64 expiry, string memory conflict) {
        (bytes32 key, bytes32 skel) = _parse(bytes(name));
        if (key == 0) return (Status.Invalid, address(0), 0, "");
        if (_reserved(skel)) return (Status.Reserved, address(0), 0, "");
        if (_held(key)) return (block.timestamp < _expiry[key] ? Status.Active : Status.Grace, _ownerOf(uint256(key)), _expiry[key], "");
        bytes32 holder = _bySkeleton[skel];
        if (holder != 0 && holder != key && _held(holder)) return (Status.LookAlike, _ownerOf(uint256(holder)), _expiry[holder], _toString(holder));
        return (Status.Available, address(0), 0, "");
    }

    /// @notice The token id of `name` (the name as bytes32, characters left-aligned), or 0 for a name that is not valid.
    function tokenIdOf(string calldata name) external pure returns (uint256) {
        (bytes32 key,) = _parse(bytes(name));
        return uint256(key);
    }

    /// @notice The name of a token id ("" when it is not one).
    function nameOfToken(uint256 tokenId) external pure returns (string memory) {
        (bytes32 key,) = _parse(bytes(_toString(bytes32(tokenId))));
        return key == bytes32(tokenId) && key != 0 ? _toString(key) : "";
    }

    /// @notice On-chain metadata: JSON with the name, its kind (Bought: never expires; Free: with its expiry) and an SVG.
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        string memory n = _toString(bytes32(tokenId));
        uint64 e = _expiry[bytes32(tokenId)];
        string memory kind = e == PERMANENT
            ? '{"trait_type":"Kind","value":"Bought"},{"trait_type":"Expiry","value":"Never"}'
            : string.concat('{"trait_type":"Kind","value":"Free"},{"trait_type":"Expiry","display_type":"date","value":', uint256(e).toString(), '}');
        string memory svg = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#f4efe4"/>',
            '<rect x="16" y="16" width="368" height="368" rx="28" fill="none" stroke="#1d3b2a" stroke-width="3"/>',
            '<text x="200" y="210" font-family="Georgia,serif" font-size="46" fill="#1d3b2a" text-anchor="middle">', n,
            '</text><text x="200" y="340" font-family="Arial,sans-serif" font-size="16" fill="#2a7d74" text-anchor="middle">OysBio Names</text></svg>'
        );
        string memory json = string.concat(
            '{"name":"', n, '","description":"OysBio wallet name ', n, '. Payments sent to this name go to its holder while it is active.",',
            '"attributes":[{"trait_type":"Length","value":', bytes(n).length.toString(), '},', kind,
            '],"image":"data:image/svg+xml;base64,', Base64.encode(bytes(svg)), '"}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    /// @notice The proof-of-work hash: keccak256(abi.encodePacked(name, owner, chainId, this contract, round, powNonce)), with
    ///         round 0 to register and the current expiry to renew.
    function powHash(string calldata name, address owner, uint256 round, uint256 powNonce) public view returns (bytes32) {
        return keccak256(abi.encodePacked(name, owner, block.chainid, address(this), round, powNonce));
    }

    /// @notice The leading zero bits the proof of work of `name` needs (0 for a name that is not valid).
    function difficultyOf(string calldata name) external view returns (uint8) {
        (bytes32 key,) = _parse(bytes(name));
        return key == 0 ? 0 : uint8(_difficulty(bytes(name).length));
    }

    /// @notice The commitment a registration of `name` for `owner` reveals:
    ///         keccak256(abi.encode(name, owner, secret, chainId, this contract)).
    function commitmentOf(string calldata name, address owner, bytes32 secret) public view returns (bytes32) {
        return keccak256(abi.encode(name, owner, secret, block.chainid, address(this)));
    }

    /// @notice The look-alike form of `name` ("" when the name is not valid).
    function skeletonOf(string calldata name) external pure returns (string memory) {
        (bytes32 key, bytes32 skel) = _parse(bytes(name));
        return key == 0 ? "" : _toString(skel);
    }

    /// @notice Whether `name` is a valid name (characters and length only).
    function isValid(string calldata name) external pure returns (bool) {
        (bytes32 key,) = _parse(bytes(name));
        return key != 0;
    }

    /// @notice The EIP-712 domain separator (name "OysBio Names", version "1", this chain, this contract).
    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return block.chainid == _chainId ? _domain : _buildDomain();
    }

    // ------------------------------------------------------------------ internal

    function _register(string calldata name, address owner, uint256 powNonce, bytes32 secret, uint256 paid) private returns (uint64 expiry) {
        (bytes32 key, bytes32 skel) = _parse(bytes(name));
        if (key == 0) revert InvalidName();
        if (_reserved(skel)) revert ReservedName();
        _checkPow(name, owner, 0, powNonce);
        // OYS-1172 (1.6.0): a name burnt in this block (released, or freed as stale) is not registered again before the next
        // block, so a purchase of the listed token waiting in the same block cannot be served a fresh token. Read before the
        // stale burns below (a holder registering its own stale name burns and mints it in this one call) and checked after
        // the commitment, so that every other refusal keeps its reason
        bool burntHere = _burntBlock[key] == block.number;

        // the skeleton: refused while another (or the same) name holds it, the stale holder burnt
        bytes32 holder = _bySkeleton[skel];
        if (holder != 0) {
            if (_held(holder)) {
                if (holder == key) revert NameTaken();
                revert LookAlikeTaken();
            }
            _free(holder);
        }
        // the price: free while the owner has no primary name that is registered or in grace (1.5.0). A stale primary name
        // is burnt here: one burn at most, so the gas of a registration is bounded. Other stale names stay until their name
        // or skeleton is registered again or their holder releases them (namesOf and heldBy leave them out).
        bytes32 p = _primary[owner];
        if (p != 0 && !_held(p)) {
            _free(p);
            p = 0;
        }
        uint256 price = p != 0 ? fee : 0;
        if (paid != price) revert WrongPayment(price);
        // last: the commitment, so that a refusal above names its real reason
        _useCommit(name, owner, secret);
        if (burntHere) revert RemintSameBlock();

        // a bought name never expires; a free one lasts a period
        expiry = price == 0 ? uint64(block.timestamp) + period : PERMANENT;
        _expiry[key] = expiry;
        _bySkeleton[skel] = key;
        registrant[key] = owner;
        mintBlock[key] = uint64(block.number);
        _mint(owner, uint256(key));
        if (p == 0) _primary[owner] = key;
        if (price == 0) lastFree[owner] = uint64(block.timestamp);
        emit Registered(key, name, owner, expiry, price);
        _payFee(price);
    }

    /// @dev A name of the earlier registry (constructor only, 1.6.0): the checks of a registration without proof of work,
    ///      commitment or payment, and the holder's state as it was there (expiry, registrant, primary name, lastFree).
    ///      period_ and grace_ come from the constructor's arguments (immutables are not read during construction).
    function _seed(Seed memory s, uint64 period_, uint64 grace_) private {
        string memory n = _toString(s.name);
        (bytes32 key, bytes32 skel) = _parse(bytes(n));
        if (key == 0 || key != s.name) revert InvalidName();
        if (_reserved(skel)) revert ReservedName();
        // every token keeps its skeleton entry, so this also refuses a second copy of the same name
        bytes32 holder = _bySkeleton[skel];
        if (holder != 0) {
            if (holder == key) revert NameTaken();
            revert LookAlikeTaken();
        }
        if (s.holder == address(0) || s.expiry == 0 || s.lastFree > block.timestamp) revert BadSeed();
        // a free name lasts at most one period from now; a name past its grace period is stale and not copied
        if (s.expiry != PERMANENT && s.expiry > block.timestamp + period_) revert BadSeed();
        if (block.timestamp >= uint256(s.expiry) + grace_) revert BadSeed();
        _expiry[key] = s.expiry;
        _bySkeleton[skel] = key;
        registrant[key] = s.holder;
        mintBlock[key] = uint64(block.number);
        _mint(s.holder, uint256(key));
        if (s.lastFree > lastFree[s.holder]) lastFree[s.holder] = s.lastFree;
        emit Registered(key, n, s.holder, s.expiry, 0);
        emit Seeded(key, n, s.holder, s.expiry, s.primary);
        if (s.primary) {
            if (_primary[s.holder] != 0) revert BadSeed();
            _primary[s.holder] = key;
            emit PrimarySet(s.holder, key, n);
        }
    }

    /// @dev Free names only, one free renewal per address per period (lastFree), any free name the owner holds (1.4.0: not
    ///      only the primary one; the window per address is what keeps gathered names from all staying free).
    function _renew(string calldata name, address owner, uint256 powNonce) private returns (uint64 expiry) {
        (bytes32 key,) = _parse(bytes(name));
        if (key == 0) revert InvalidName();
        if (_ownerOf(uint256(key)) != owner) revert NotHolder();
        if (!_held(key)) revert NameExpired();
        if (_expiry[key] == PERMANENT) revert Permanent();
        // OYS-1180 (1.6.0): a free name renews free only for the address that registered it; a received free name is kept
        // with makePermanent (the fee, once) or runs out
        if (registrant[key] != owner) revert NotRegistrant();
        _checkPow(name, owner, _expiry[key], powNonce);
        uint64 from = freeRenewalFrom(owner);
        if (block.timestamp < from) revert NotFreeYet(from);
        expiry = uint64(block.timestamp) + period;
        _expiry[key] = expiry;
        lastFree[owner] = uint64(block.timestamp);
        emit Renewed(key, name, owner, expiry, 0);
    }

    function _release(string calldata name, address owner) private {
        (bytes32 key,) = _parse(bytes(name));
        if (key == 0) revert InvalidName();
        if (_ownerOf(uint256(key)) != owner) revert NoName();
        if (!_held(key)) {
            _free(key);
            return;
        }
        _remove(key);
        emit Released(key, name, owner);
    }

    function _payFee(uint256 amount) private {
        if (amount == 0) return;
        (bool ok,) = feeVault.call{value: amount}("");
        if (!ok) revert FeeTransferFailed();
    }

    function _checkPow(string calldata name, address owner, uint256 round, uint256 powNonce) private view {
        if (uint256(powHash(name, owner, round, powNonce)) >> (256 - _difficulty(bytes(name).length)) != 0) revert WeakProofOfWork();
    }

    function _difficulty(uint256 len) private view returns (uint256) {
        return uint256(difficulty) + (len == 5 ? 6 : len == 6 ? 4 : len == 7 ? 2 : 0);
    }

    function _useCommit(string calldata name, address owner, bytes32 secret) private {
        bytes32 h = commitmentOf(name, owner, secret);
        Commit memory c = commits[h];
        if (c.time == 0) revert NoCommit();
        if (block.number < uint256(c.blockNumber) + MIN_COMMIT_BLOCKS) revert CommitTooNew();
        if (block.timestamp > uint256(c.time) + MAX_COMMIT_AGE) revert CommitExpired();
        delete commits[h];
    }

    /// @dev The Register struct hash (1.5.0: with the commitment secret), in its own frame to keep registerFor's stack small.
    function _registerHash(string calldata name, address owner, bytes32 secret, uint256 powNonce, uint256 deadline)
        private
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(REGISTER_TYPEHASH, keccak256(bytes(name)), owner, secret, powNonce, nonces[owner], deadline));
    }

    function _structHash(bytes32 typehash, string calldata name, address owner, uint256 powNonce, uint256 deadline)
        private
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(typehash, keccak256(bytes(name)), owner, powNonce, nonces[owner], deadline));
    }

    function _useSignature(address owner, uint256 deadline, bytes32 structHash, bytes calldata sig) private {
        if (block.timestamp > deadline) revert SignatureExpired();
        // a signature can be held back at most a day (internal security review 24 Dec 2026, NAMES-12)
        if (deadline > block.timestamp + MAX_DEADLINE) revert DeadlineTooFar();
        if (owner == address(0) || sig.length != 65) revert BadSignature();
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        if ((v != 27 && v != 28) || uint256(s) > HALF_N) revert BadSignature();
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash));
        if (ecrecover(digest, v, r, s) != owner) revert BadSignature();
        unchecked {
            nonces[owner]++;
        }
    }

    function _buildDomain() private view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("OysBio Names"), keccak256("1"), block.chainid, address(this)));
    }

    /// @dev Token moves: an expired name is not transferred; the sender's primary name is cleared only when it is this very
    ///      name (IR-7a) and the token leaves it (a transfer to itself keeps it); the receiver gets no primary name (1.5.0,
    ///      IR-1): it picks one with setPrimary.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address from) {
        bytes32 key = bytes32(tokenId);
        address prev = _ownerOf(tokenId);
        if (prev != address(0) && to != address(0) && block.timestamp >= _expiry[key]) revert NameExpired();
        from = super._update(to, tokenId, auth);
        if (from != address(0) && from != to && _primary[from] == key) delete _primary[from];
    }

    /// @dev A skeleton that starts with a reserved word (its skeleton, cut to 7 characters so that the 9-letter
    ///      "validator" still counts), or that contains the brand anywhere. Fixed in the code: there is no list to change.
    function _reserved(bytes32 skel) private pure returns (bool) {
        bytes7[9] memory words = [
            bytes7("admln"), bytes7("wallet"), bytes7("faucet"), bytes7("brldge"), bytes7("support"),
            bytes7("offldal"), bytes7("treasur"), bytes7("explore"), bytes7("valldat")
        ];
        uint8[9] memory lens = [5, 6, 6, 6, 7, 7, 7, 7, 7];
        for (uint256 w = 0; w < 9; w++) {
            uint256 bits = 8 * uint256(lens[w]);
            if ((uint256(skel) >> (256 - bits)) == (uint256(uint56(words[w])) >> (56 - bits))) return true;
        }
        uint256 x = uint256(skel);
        for (uint256 i = 0; i + 6 <= MAX_LENGTH; i++) {
            if ((x << (8 * i)) >> 208 == BRAND) return true;
        }
        return false;
    }

    /// @dev Registered or in its grace period (a token exists and the grace period has not passed).
    function _held(bytes32 key) private view returns (bool) {
        return _ownerOf(uint256(key)) != address(0) && block.timestamp < uint256(_expiry[key]) + grace;
    }

    /// @dev Burns a stale name (grace period over) with its skeleton entry.
    function _free(bytes32 key) private {
        address prev = _ownerOf(uint256(key));
        _remove(key);
        emit Freed(key, _toString(key), prev);
    }

    function _remove(bytes32 key) private {
        (, bytes32 skel) = _parse(bytes(_toString(key)));
        if (_bySkeleton[skel] == key) delete _bySkeleton[skel];
        delete _expiry[key];
        // 1.6.0: every burn (release, a stale name freed) records its block and clears the registration's records
        delete registrant[key];
        delete mintBlock[key];
        _burntBlock[key] = uint64(block.number);
        _burn(uint256(key));
    }

    /// @dev Checks a name and returns its key and skeleton as left-aligned bytes32; (0, 0) when invalid.
    function _parse(bytes memory b) private pure returns (bytes32 key, bytes32 skel) {
        uint256 len = b.length;
        if (len < MIN_LENGTH || len > MAX_LENGTH) return (0, 0);
        // never "0x...": a name must not pass for the start of an address
        if (b[0] == 0x30 && b[1] == 0x78) return (0, 0);
        uint256 k;
        uint256 n;
        // room for twice the length: every w is read as vv first (internal security review 24 Dec 2026, NAMES-01)
        bytes memory t = new bytes(2 * len);
        for (uint256 i = 0; i < len; i++) {
            uint256 c = uint8(b[i]);
            uint256 m = c;
            // a-z and 0-9 only: no hyphen or other sign (1.3.0)
            if (c >= 0x61 && c <= 0x7a) {
                if (c == 0x69) {
                    m = 0x6c; // i -> l
                } else if (c == 0x77) {
                    k |= c << (8 * (31 - i));
                    t[n++] = 0x76;
                    t[n++] = 0x76;
                    continue;
                }
            } else if (c >= 0x30 && c <= 0x39) {
                if (c == 0x30) m = 0x6f; // 0 -> o
                else if (c == 0x31) m = 0x6c; // 1 -> l
                else if (c == 0x35) m = 0x73; // 5 -> s
                else if (c == 0x38) m = 0x62; // 8 -> b
            } else {
                return (0, 0);
            }
            k |= c << (8 * (31 - i));
            t[n++] = bytes1(uint8(m));
        }
        // the pairs that read as one letter, left to right after the single letters: rn -> m, vv -> w, cl -> d
        uint256 s;
        uint256 j;
        for (uint256 i = 0; i < n; i++) {
            uint256 c = uint8(t[i]);
            if (i + 1 < n) {
                uint256 d = uint8(t[i + 1]);
                if (c == 0x72 && d == 0x6e) { c = 0x6d; i++; }
                else if (c == 0x76 && d == 0x76) { c = 0x77; i++; }
                else if (c == 0x63 && d == 0x6c) { c = 0x64; i++; }
            }
            s |= c << (8 * (31 - j));
            j++;
        }
        return (bytes32(k), bytes32(s));
    }

    function _toString(bytes32 x) private pure returns (string memory) {
        uint256 n;
        while (n < 32 && x[n] != 0) n++;
        bytes memory out = new bytes(n);
        for (uint256 i = 0; i < n; i++) out[i] = x[i];
        return string(out);
    }
}
