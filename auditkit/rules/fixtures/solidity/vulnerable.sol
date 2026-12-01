// SPDX-License-Identifier: MIT
// Fixture for auditkit/rules/solidity.test.mjs. A line "// expect: <ids>" names the
// exact rules that must report the line under it; every other line must report nothing.
// expect: solidity/floating-pragma
pragma solidity ^0.8.20;

interface IERC20 {
    function approve(address spender, uint256 amount) external returns (bool);
}

contract Vulnerable {
    address public owner;
    address public impl;
    uint256 public count;

    // expect: solidity/public-initializer
    function initialize(address _owner) public {
        owner = _owner;
    }

    function withdraw(uint256 amount) external {
        // expect: solidity/tx-origin-auth
        require(tx.origin == owner, "not owner");
        // expect: solidity/transfer-send
        payable(msg.sender).transfer(amount);
    }

    function pay(address payable to) external {
        // expect: solidity/unchecked-call solidity/transfer-send
        to.send(1 ether);
        // expect: solidity/unchecked-call
        to.call{value: 1}("");
    }

    function forward(address target, bytes calldata data) external payable {
        // expect: solidity/arbitrary-call-target
        (bool ok, ) = target.call{value: msg.value}(data);
        require(ok, "call failed");
        // expect: solidity/delegatecall
        (bool ok2, ) = impl.delegatecall(data);
        require(ok2, "delegatecall failed");
    }

    function lottery() external view returns (uint256) {
        // expect: solidity/weak-randomness solidity/encodepacked-collision
        return uint256(keccak256(abi.encodePacked(block.timestamp, msg.sender))) % 10;
    }

    function roll() external view returns (uint256) {
        // expect: solidity/weak-randomness
        return block.timestamp % 6;
    }

    function recover(bytes32 h, uint8 v, bytes32 r, bytes32 s) external pure returns (address) {
        // expect: solidity/ecrecover
        return ecrecover(h, v, r, s);
    }

    function approveAll(IERC20 token, address spender) external {
        // expect: solidity/unlimited-approve
        token.approve(spender, type(uint256).max);
    }

    function size(address a) external view returns (uint256 n) {
        // expect: solidity/inline-assembly
        assembly {
            // expect: solidity/contract-check
            n := extcodesize(a)
        }
    }

    function bump() external {
        // expect: solidity/unchecked-block
        unchecked {
            count++;
        }
    }

    function kill() external {
        // expect: solidity/selfdestruct
        selfdestruct(payable(owner));
    }
}
