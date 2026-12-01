// SPDX-License-Identifier: MIT
// expect: solidity/floating-pragma solidity/outdated-compiler
pragma solidity >=0.6.0 <0.8.0;

contract Legacy {
    function ping() external pure returns (uint256) {
        return 1;
    }
}
