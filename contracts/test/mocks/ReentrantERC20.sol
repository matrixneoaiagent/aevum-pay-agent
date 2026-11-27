// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AevumPay} from "../../src/AevumPay.sol";
import {MockERC20} from "./MockERC20.sol";

/// @notice ERC-20 that tries to re-enter `AevumPay.payInvoice` inside
///         `transferFrom`. Used to prove the reentrancy lock works.
contract ReentrantERC20 is MockERC20 {
    AevumPay public target;
    uint256 public reenterId;
    bool private _armed;
    bool public reentryAttempted;

    constructor() MockERC20("Reentrant tUSD8", "rTUSD8", 6) {}

    /// @notice Mint the invoice amount to this token and approve the target,
    ///         then arm the callback. The token contract itself becomes the
    ///         (would-be) reentrant payer.
    function arm(AevumPay target_, uint256 reenterId_, uint256 amount) external {
        target = target_;
        reenterId = reenterId_;
        _mint(address(this), amount);
        allowance[address(this)][address(target_)] = type(uint256).max;
        _armed = true;
    }

    function transferFrom(address from, address to, uint256 amount)
        public
        override
        returns (bool)
    {
        if (_armed && !reentryAttempted) {
            reentryAttempted = true;
            target.payInvoice(reenterId);
        }
        return super.transferFrom(from, to, amount);
    }
}
