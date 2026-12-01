// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface IMultiSender {
    function disperseNativeEqual(bytes32 batchId, address[] calldata recipients, uint256 amount) external payable;
    function disperseTokenEqual(bytes32 batchId, address token, address[] calldata recipients, uint256 amount)
        external;
}

contract MockERC20 is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _dec = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract RevertingToken is ERC20 {
    address public blocked;

    constructor() ERC20("Reverting", "REV") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlocked(address a) external {
        blocked = a;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(to != blocked, "RevertingToken: recipient blocked");
        super._update(from, to, value);
    }
}

contract FalseReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    address public blocked;
    uint8 public constant decimals = 18;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setBlocked(address a) external {
        blocked = a;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (to == blocked || balanceOf[from] < amount || allowance[from][msg.sender] < amount) return false;
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint8 public constant decimals = 6;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        allowance[msg.sender][spender] = amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        require(balanceOf[from] >= amount && allowance[from][msg.sender] >= amount, "NoReturnToken: failed");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

contract ReentrantToken is ERC20 {
    address public target;
    bool public attempted;
    bool public reentered;
    bytes public lastError;

    constructor() ERC20("Reentrant", "RNT") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(address multisender) external {
        target = multisender;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        if (target != address(0) && !attempted) {
            attempted = true;
            address[] memory r = new address[](1);
            r[0] = from;
            try IMultiSender(target).disperseTokenEqual(bytes32(0), address(this), r, 1) {
                reentered = true;
            } catch (bytes memory err) {
                lastError = err;
            }
        }
        return super.transferFrom(from, to, value);
    }
}

contract ReentrantRecipient {
    address public immutable target;
    bool public immutable bubble;
    bool public reentered;
    bytes public lastError;

    constructor(address multisender, bool bubble_) payable {
        target = multisender;
        bubble = bubble_;
    }

    receive() external payable {
        address[] memory r = new address[](1);
        r[0] = address(this);
        try IMultiSender(target).disperseNativeEqual{value: 1}(bytes32(0), r, 1) {
            reentered = true;
        } catch (bytes memory err) {
            lastError = err;
            if (bubble) revert("ReentrantRecipient: re-entry refused");
        }
    }
}

contract RejectingRecipient {
    function ping() external pure returns (uint256) {
        return 1;
    }
}

interface IVestingRelease {
    function release() external returns (uint256);
}

contract VestingReentrant {
    receive() external payable {
        IVestingRelease(msg.sender).release();
    }
}

interface IClaimFor {
    function claim(address account, uint256 amount, bytes32[] calldata proof) external returns (uint256);
}

contract ClaimReentrant {
    uint256 public attempts;
    bool public reenteredOk;
    uint256 private _amount;
    bytes32[] private _proof;

    function setClaim(uint256 amount, bytes32[] calldata proof) external {
        _amount = amount;
        _proof = proof;
    }

    receive() external payable {
        attempts++;
        if (attempts > 1) return;
        try IClaimFor(msg.sender).claim(address(this), _amount, _proof) returns (uint256) {
            reenteredOk = true;
        } catch {}
    }
}
