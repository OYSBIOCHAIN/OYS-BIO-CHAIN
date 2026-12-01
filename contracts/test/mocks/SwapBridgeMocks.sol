// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test stand-in for a synthetic Hyperlane warp route (HypERC20 of Hyperlane 12.3.0): the route is its own
/// ERC-20, transferRemote burns amount plus the token fees from the caller and charges the native fee, and
/// quoteTransferRemote returns the same three quotes in the same order (native fee, amount plus fee, external fee).
contract MockWarpRoute is ERC20 {
    struct Quote {
        address token;
        uint256 amount;
    }

    uint32 public immutable enrolled;
    uint256 public nativeFee;
    uint256 public tokenFee;
    uint256 public externalFee;
    address public feeToken;
    bool public notSynthetic;
    uint256 public sent;
    uint256 public lastValue;

    event SentTransferRemote(uint32 indexed destination, bytes32 indexed recipient, uint256 amountOrId);
    event Dispatched(bytes32 indexed messageId, uint256 value);

    constructor(uint32 domain) ERC20("Bridged Ether", "brETH") {
        enrolled = domain;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setFees(uint256 native_, uint256 token_, uint256 external_, address feeToken_) external {
        nativeFee = native_;
        tokenFee = token_;
        externalFee = external_;
        feeToken = feeToken_;
    }

    function setNotSynthetic(bool v) external {
        notSynthetic = v;
    }

    function token() external view returns (address) {
        return notSynthetic ? address(0xdead) : address(this);
    }

    function quoteTransferRemote(uint32 destination, bytes32, uint256 amount) external view returns (Quote[] memory q) {
        require(destination == enrolled, "No router enrolled for domain");
        q = new Quote[](3);
        q[0] = Quote(feeToken, nativeFee);
        q[1] = Quote(address(this), amount + tokenFee);
        q[2] = Quote(address(this), externalFee);
    }

    function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) external payable returns (bytes32 id) {
        require(destination == enrolled, "No router enrolled for domain");
        require(msg.value >= nativeFee, "fee not paid");
        _burn(msg.sender, amount + tokenFee + externalFee);
        id = keccak256(abi.encode(sent, destination, recipient, amount));
        sent += 1;
        lastValue = msg.value;
        emit SentTransferRemote(destination, recipient, amount);
        emit Dispatched(id, msg.value);
    }
}

interface ISwapBridgeLike {
    function swapAndBridge(address, uint256, uint256, address[] calldata, uint32, bytes32, uint256) external payable returns (bytes32, uint256);
}

/// @notice A token that calls swapAndBridge again from inside transferFrom.
contract SwapBridgeReentrantToken is ERC20 {
    address public target;
    bool public attempted;
    bool public reentered;
    bytes public lastError;
    address[] internal path;

    constructor() ERC20("Reentrant", "RNT") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(address target_, address[] calldata path_) external {
        target = target_;
        path = path_;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        if (target != address(0) && !attempted) {
            attempted = true;
            try ISwapBridgeLike(target).swapAndBridge(address(this), 1, 1, path, 1, bytes32(uint256(1)), type(uint256).max) {
                reentered = true;
            } catch (bytes memory err) {
                lastError = err;
            }
        }
        return super.transferFrom(from, to, value);
    }
}

/// @notice A token that keeps 1% of every transfer (a fee-on-transfer token).
contract FeeOnTransferToken is ERC20 {
    constructor() ERC20("Fee token", "FEE") {
        _mint(msg.sender, 1_000_000 ether);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 cut = value / 100;
            super._update(from, address(0xFEE), cut);
            super._update(from, to, value - cut);
        } else {
            super._update(from, to, value);
        }
    }
}

/// @notice A contract caller without receive(): a refund to it fails.
contract NoReceiveCaller {
    function call(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory out) = target.call{value: msg.value}(data);
        if (!ok) {
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
        return out;
    }

    function approve(address token, address spender, uint256 amount) external {
        ERC20(token).approve(spender, amount);
    }
}
