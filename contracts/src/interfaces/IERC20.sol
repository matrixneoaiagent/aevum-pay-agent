// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title Minimal ERC-20 interface
/// @notice Only the functions AevumPay needs. Vendored so the project has no
///         external dependency (no OpenZeppelin, no remappings to maintain).
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);

    function transferFrom(address from, address to, uint256 amount) external returns (bool);

    function balanceOf(address account) external view returns (uint256);

    function allowance(address owner, address spender) external view returns (uint256);
}
