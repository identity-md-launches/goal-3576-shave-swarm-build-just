// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Token { function f() external { require(tx.origin == msg.sender); } }
