// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Sample contract for the inventory fixtures. Not deployed anywhere.
contract Vault {
    mapping(address => uint256) public balanceOf;

    function deposit() external payable {
        balanceOf[msg.sender] += msg.value;
    }
}
