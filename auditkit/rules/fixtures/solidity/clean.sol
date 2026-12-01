// SPDX-License-Identifier: MIT
// Near misses: no line here may be reported by any solidity/* rule.
// Words like delegatecall, selfdestruct, tx.origin and ecrecover( in comments are skipped.
pragma solidity 0.8.24;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

library ECDSA {
    function recover(bytes32, bytes memory) internal pure returns (address) {
        return address(0x1234);
    }
}

contract Clean {
    address public owner;
    bool public selfdestructed;
    uint256 public deadline;
    string public assemblyNote = "no assembly here";
    bool private initialized;

    constructor() {
        owner = msg.sender;
        deadline = block.timestamp + 1 days;
    }

    function _initialize(address _owner) internal {
        require(!initialized, "done");
        initialized = true;
        owner = _owner;
    }

    function logOrigin() external view returns (address origin) {
        origin = tx.origin;
    }

    function withdraw(uint256 amount) external {
        require(msg.sender == owner, "not owner");
        require(block.timestamp >= deadline, "too early");
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "send failed");
    }

    function sendToken(IERC20 token, address to, uint256 amount) external {
        require(token.transfer(to, amount), "transfer failed");
        token.approve(to, amount);
    }

    function check(bytes32 h, bytes memory sig) external pure returns (address) {
        return ECDSA.recover(h, sig);
    }

    function id(string memory a, string memory b) external pure returns (bytes32) {
        return keccak256(abi.encode(a, b));
    }

    function single(bytes memory a) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(a));
    }

    function hasCode(address a) external pure returns (bool) {
        return a != address(0);
    }
}
