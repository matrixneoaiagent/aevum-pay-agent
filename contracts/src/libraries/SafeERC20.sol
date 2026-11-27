// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "../interfaces/IERC20.sol";

/// @title SafeERC20
/// @notice Minimal, dependency-free equivalent of OpenZeppelin's SafeERC20.
/// @dev Handles tokens that return `false` instead of reverting and tokens that
///      return no data at all. Reverts if the token address has no code, which
///      also protects against a misconfigured token address at deployment.
library SafeERC20 {
    /// @dev The token call reverted and returned no reason string.
    error SafeERC20FailedOperation(address token);

    /// @dev The token call succeeded but returned `false`.
    error SafeERC20FalseReturn(address token);

    /// @dev `token` is not a contract.
    error SafeERC20NotContract(address token);

    function safeTransfer(IERC20 token, address to, uint256 value) internal {
        _callOptionalReturn(token, abi.encodeCall(IERC20.transfer, (to, value)));
    }

    function safeTransferFrom(IERC20 token, address from, address to, uint256 value) internal {
        _callOptionalReturn(token, abi.encodeCall(IERC20.transferFrom, (from, to, value)));
    }

    function _callOptionalReturn(IERC20 token, bytes memory data) private {
        if (address(token).code.length == 0) revert SafeERC20NotContract(address(token));

        (bool success, bytes memory returndata) = address(token).call(data);
        if (!success) {
            // Bubble up the token's revert reason when it has one.
            if (returndata.length > 0) {
                assembly ("memory-safe") {
                    revert(add(returndata, 0x20), mload(returndata))
                }
            }
            revert SafeERC20FailedOperation(address(token));
        }

        if (returndata.length > 0) {
            if (returndata.length < 32 || !abi.decode(returndata, (bool))) {
                revert SafeERC20FalseReturn(address(token));
            }
        }
    }
}
