// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";

import {AevumPay} from "@aevum/src/AevumPay.sol";
import {IERC20} from "@aevum/src/interfaces/IERC20.sol";

/// @notice Deploys AevumPay against an existing ERC-20 (tUSD8).
/// @dev Environment:
///        TUSD8_ADDRESS       address of the settlement token (required)
///        PRIVATE_KEY         deployer key, testnet only (required for public networks)
///        EXPECTED_CHAIN_ID   default 44005; set 0 to disable the guard
///
///      Local development can skip PRIVATE_KEY and use Foundry's unlocked mode:
///        forge script ../deploy/Deploy.s.sol --rpc-url http://127.0.0.1:8545 \
///          --unlocked --sender 0xf39F...2266 --broadcast
///      Never use unlocked mode on a public network.
contract DeployAevumPay is Script {
    uint256 internal constant AEVUM_TESTNET_CHAIN_ID = 44005;

    function run() external returns (AevumPay aevumPay) {
        address tokenAddress = vm.envAddress("TUSD8_ADDRESS");
        uint256 deployerPrivateKey = vm.envOr("PRIVATE_KEY", uint256(0));

        address deployer = deployerPrivateKey != 0 ? vm.addr(deployerPrivateKey) : msg.sender;

        uint256 expectedChainId = vm.envOr("EXPECTED_CHAIN_ID", AEVUM_TESTNET_CHAIN_ID);
        if (expectedChainId != 0) {
            require(block.chainid == expectedChainId, "Deploy: unexpected chain id");
        }

        console2.log("Chain id:        ", block.chainid);
        console2.log("Deployer:        ", deployer);
        console2.log("Deployer balance:", deployer.balance);
        console2.log("tUSD8 token:     ", tokenAddress);

        if (deployerPrivateKey != 0) {
            vm.startBroadcast(deployerPrivateKey);
        } else {
            vm.startBroadcast();
        }
        aevumPay = new AevumPay(IERC20(tokenAddress));
        vm.stopBroadcast();

        console2.log("");
        console2.log("AevumPay deployed at:", address(aevumPay));
        console2.log("Paste this into web/config.js and agent/.env");
    }
}
