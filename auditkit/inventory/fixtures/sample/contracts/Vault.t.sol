// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vault} from "./Vault.sol";

contract VaultTest {
    function testDeposit() external payable {
        Vault vault = new Vault();
        vault.deposit{value: msg.value}();
    }
}
