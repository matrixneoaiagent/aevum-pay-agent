// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {MockERC20} from "./MockERC20.sol";

/// @notice ERC-20 that reports failure by returning `false` instead of
///         reverting. SafeERC20 must treat this as a failed transfer.
contract FalseReturnERC20 is MockERC20 {
    constructor() MockERC20("False Return tUSD8", "fTUSD8", 6) {}

    function transferFrom(address, address, uint256) public pure override returns (bool) {
        return false;
    }

    function transfer(address, uint256) public pure override returns (bool) {
        return false;
    }
}
