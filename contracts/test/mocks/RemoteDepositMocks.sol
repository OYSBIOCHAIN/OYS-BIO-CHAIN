// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

interface IMockWrapped {
    function deposit() external payable;

    function transfer(address to, uint256 amount) external returns (bool);
}

/// @notice Test stand-in for an Across SpokePool: depositV3 with the coin (msg.value equal to the input amount, the input
/// token the wrapped coin), the checks of the real one on the quote time and the fill deadline, and every deposit kept.
contract MockSpokePool {
    struct Deposit {
        address depositor;
        address recipient;
        address inputToken;
        address outputToken;
        uint256 inputAmount;
        uint256 outputAmount;
        uint256 destinationChainId;
        address exclusiveRelayer;
        uint32 quoteTimestamp;
        uint32 fillDeadline;
        uint32 exclusivityDeadline;
        bytes message;
        address caller;
    }

    address public immutable wrappedNativeToken;
    uint32 public constant depositQuoteTimeBuffer = 3600;
    uint32 public constant fillDeadlineBuffer = 21600;
    Deposit[] public deposits;
    bool public paused;

    event FundsDeposited(uint256 indexed depositId, address indexed depositor, address recipient, uint256 inputAmount, uint256 outputAmount, uint256 destinationChainId);

    constructor(address wrapped) {
        wrappedNativeToken = wrapped;
    }

    function setPaused(bool p) external {
        paused = p;
    }

    function count() external view returns (uint256) {
        return deposits.length;
    }

    function last() external view returns (Deposit memory) {
        return deposits[deposits.length - 1];
    }

    /// @dev depositV3(address depositor, address recipient, address inputToken, address outputToken, uint256 inputAmount,
    /// uint256 outputAmount, uint256 destinationChainId, address exclusiveRelayer, uint32 quoteTimestamp, uint32
    /// fillDeadline, uint32 exclusivityDeadline, bytes message), decoded from the calldata in two halves like the real
    /// ABI (twelve named parameters do not fit the stack of a plain function).
    fallback() external payable {
        require(msg.sig == bytes4(keccak256("depositV3(address,address,address,address,uint256,uint256,uint256,address,uint32,uint32,uint32,bytes)")), "unknown function");
        require(!paused, "DepositsArePaused");
        Deposit storage d = deposits.push();
        {
            (address a, address b, address c) = abi.decode(msg.data[4:100], (address, address, address));
            (d.depositor, d.recipient, d.inputToken) = (a, b, c);
        }
        {
            (address a, uint256 b, uint256 c) = abi.decode(msg.data[100:196], (address, uint256, uint256));
            (d.outputToken, d.inputAmount, d.outputAmount) = (a, b, c);
        }
        {
            (uint256 a, address b, uint32 c) = abi.decode(msg.data[196:292], (uint256, address, uint32));
            (d.destinationChainId, d.exclusiveRelayer, d.quoteTimestamp) = (a, b, c);
        }
        {
            (uint32 a, uint32 b, uint256 off) = abi.decode(msg.data[292:388], (uint32, uint32, uint256));
            (d.fillDeadline, d.exclusivityDeadline) = (a, b);
            uint256 len = abi.decode(msg.data[4 + off:36 + off], (uint256));
            d.message = msg.data[36 + off:36 + off + len];
        }
        d.caller = msg.sender;
        require(block.timestamp >= d.quoteTimestamp && block.timestamp - d.quoteTimestamp <= depositQuoteTimeBuffer, "InvalidQuoteTimestamp");
        require(d.fillDeadline >= block.timestamp && d.fillDeadline <= block.timestamp + fillDeadlineBuffer, "InvalidFillDeadline");
        require(d.inputToken == wrappedNativeToken && msg.value == d.inputAmount, "MsgValueDoesNotMatchInputAmount");
        IMockWrapped(wrappedNativeToken).deposit{value: msg.value}();
        emit FundsDeposited(deposits.length - 1, d.depositor, d.recipient, d.inputAmount, d.outputAmount, d.destinationChainId);
    }

    /// @notice the message of a deposit (an empty one for every deposit address)
    function messageOf(uint256 id) external view returns (bytes memory) {
        return deposits[id].message;
    }

    /// @notice What a relayer of the real one does on the other side, here on the same chain for the keeper's tests: pays
    /// the output amount to the recipient, the coin to a wallet and the wrapped coin to a contract.
    function fill(uint256 id) external payable {
        Deposit memory d = deposits[id];
        require(msg.value == d.outputAmount, "pay the output amount");
        if (d.recipient.code.length > 0) {
            IMockWrapped(wrappedNativeToken).deposit{value: msg.value}();
            IMockWrapped(wrappedNativeToken).transfer(d.recipient, msg.value);
        } else {
            (bool ok, ) = payable(d.recipient).call{value: msg.value}("");
            require(ok, "fill failed");
        }
    }
}

/// @notice Test stand-in for a native Hyperlane warp route (HypNative of Hyperlane 12.3.0): token() is the coin
/// (address(0)), transferRemote takes the amount plus the fees in the coin, and quoteTransferRemote returns the same
/// three quotes in the same order (native fee, amount plus route fee, external fee).
contract MockNativeWarp {
    struct Quote {
        address token;
        uint256 amount;
    }

    uint32 public immutable enrolled;
    uint256 public nativeFee;
    uint256 public routeFee;
    uint256 public externalFee;
    bool public notNative;
    uint256 public sent;
    uint256 public lastValue;
    uint256 public lastAmount;
    bytes32 public lastRecipient;

    event SentTransferRemote(uint32 indexed destination, bytes32 indexed recipient, uint256 amountOrId);
    event Dispatched(bytes32 indexed messageId, uint256 value);

    constructor(uint32 domain) {
        enrolled = domain;
    }

    function setFees(uint256 native_, uint256 route_, uint256 external_) external {
        nativeFee = native_;
        routeFee = route_;
        externalFee = external_;
    }

    function setNotNative(bool v) external {
        notNative = v;
    }

    function token() external view returns (address) {
        return notNative ? address(this) : address(0);
    }

    function quoteTransferRemote(uint32 destination, bytes32, uint256 amount) external view returns (Quote[] memory q) {
        require(destination == enrolled, "No router enrolled for domain");
        q = new Quote[](3);
        q[0] = Quote(address(0), nativeFee);
        q[1] = Quote(address(0), amount + routeFee);
        q[2] = Quote(address(0), externalFee);
    }

    function transferRemote(uint32 destination, bytes32 recipient, uint256 amount) external payable returns (bytes32 id) {
        require(destination == enrolled, "No router enrolled for domain");
        require(msg.value >= amount + routeFee + externalFee + nativeFee, "Native: amount exceeds msg.value");
        id = keccak256(abi.encode(sent, destination, recipient, amount));
        sent += 1;
        lastValue = msg.value;
        lastAmount = amount;
        lastRecipient = recipient;
        emit SentTransferRemote(destination, recipient, amount);
        emit Dispatched(id, msg.value);
    }
}
