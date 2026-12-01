// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @notice Test stand-in for the privacy pool of Privacy Pools (0xbow): records the depositor of each label, and
/// ragequit pays the value back to the original depositor only (public signals: commitment, nullifier, value, label).
contract MockShieldPool {
    struct RagequitProof {
        uint256[2] pA;
        uint256[2][2] pB;
        uint256[2] pC;
        uint256[4] pubSignals;
    }

    /// @notice a pool of the native coin, named as Privacy Pools names it
    address public constant ASSET = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;

    mapping(uint256 => address) public depositors;
    mapping(uint256 => uint256) public values;
    mapping(uint256 => uint256) public precommitments;
    uint256 public nonce;

    event Deposited(address indexed depositor, uint256 label, uint256 value, uint256 precommitment);

    function deposit(address depositor, uint256 precommitment) external payable returns (uint256 label) {
        label = ++nonce;
        depositors[label] = depositor;
        values[label] = msg.value;
        precommitments[label] = precommitment;
        emit Deposited(depositor, label, msg.value, precommitment);
    }

    function ragequit(RagequitProof memory proof) external {
        uint256 label = proof.pubSignals[3];
        require(depositors[label] == msg.sender, "OnlyOriginalDepositor");
        uint256 v = values[label];
        values[label] = 0;
        (bool ok, ) = msg.sender.call{value: v}("");
        require(ok, "push failed");
    }
}

/// @notice Test stand-in for the Privacy Pools entrypoint: one use per precommitment, a minimum deposit, the caller
/// recorded as depositor.
contract MockShieldEntrypoint {
    MockShieldPool public immutable pool;
    uint256 public immutable minimumDeposit;
    mapping(uint256 => bool) public usedPrecommitments;

    constructor(MockShieldPool pool_, uint256 minimumDeposit_) {
        pool = pool_;
        minimumDeposit = minimumDeposit_;
    }

    function deposit(uint256 precommitment) external payable returns (uint256) {
        require(!usedPrecommitments[precommitment], "PrecommitmentAlreadyUsed");
        usedPrecommitments[precommitment] = true;
        require(msg.value >= minimumDeposit, "MinimumDepositAmount");
        return pool.deposit{value: msg.value}(msg.sender, precommitment);
    }
}

interface IMockToken {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);

    function transfer(address to, uint256 amount) external returns (bool);
}

/// @notice Test stand-in for a Privacy Pools pool of a token (PrivacyPoolComplex): the entrypoint moves the token here
/// first; ragequit pays the value back to the original depositor only.
contract MockTokenShieldPool {
    struct RagequitProof {
        uint256[2] pA;
        uint256[2][2] pB;
        uint256[2] pC;
        uint256[4] pubSignals;
    }

    address public immutable ASSET;
    mapping(uint256 => address) public depositors;
    mapping(uint256 => uint256) public values;
    mapping(uint256 => uint256) public precommitments;
    uint256 public nonce;

    event Deposited(address indexed depositor, uint256 label, uint256 value, uint256 precommitment);

    constructor(address asset_) {
        ASSET = asset_;
    }

    function deposit(address depositor, uint256 value, uint256 precommitment) external returns (uint256 label) {
        label = ++nonce;
        depositors[label] = depositor;
        values[label] = value;
        precommitments[label] = precommitment;
        emit Deposited(depositor, label, value, precommitment);
    }

    function ragequit(RagequitProof memory proof) external {
        uint256 label = proof.pubSignals[3];
        require(depositors[label] == msg.sender, "OnlyOriginalDepositor");
        uint256 v = values[label];
        values[label] = 0;
        require(IMockToken(ASSET).transfer(msg.sender, v), "push failed");
    }
}

/// @notice Test stand-in for the Privacy Pools entrypoint with one token pool: deposit(asset, value, precommitment)
/// pulls the value from the caller, as the real one does; there is no pool of the native coin.
contract MockTokenShieldEntrypoint {
    MockTokenShieldPool public immutable pool;
    uint256 public immutable minimumDeposit;
    mapping(uint256 => bool) public usedPrecommitments;

    constructor(MockTokenShieldPool pool_, uint256 minimumDeposit_) {
        pool = pool_;
        minimumDeposit = minimumDeposit_;
    }

    function deposit(uint256) external payable returns (uint256) {
        revert("PoolNotFound");
    }

    function deposit(address asset, uint256 value, uint256 precommitment) external returns (uint256) {
        require(asset == pool.ASSET(), "PoolNotFound");
        require(!usedPrecommitments[precommitment], "PrecommitmentAlreadyUsed");
        usedPrecommitments[precommitment] = true;
        require(value >= minimumDeposit, "MinimumDepositAmount");
        require(IMockToken(asset).transferFrom(msg.sender, address(pool), value), "pull failed");
        return pool.deposit(msg.sender, value, precommitment);
    }
}
