// SPDX-License-Identifier: MIT
// Aevum Pay frontend configuration.
//
// After deploying, paste the AevumPay address below (or run deploy/deploy.sh,
// which prints it). No build step is required.

export const CONFIG = {
  chain: {
    id: 44005,
    idHex: "0xabe5", // 44005
    name: "Aevum Testnet",
    nativeCurrency: { name: "QDay", symbol: "tQDAY", decimals: 18 },
    rpcUrl: "https://rpc-test.qday.info",
    explorerUrl: "https://explorer-test.qday.info",
  },

  // ---------------------------------------------------------------------
  // PASTE_DEPLOYED_ADDRESS_HERE
  // Replace the zero address with the address printed by deploy/deploy.sh.
  // ---------------------------------------------------------------------
  contractAddress: "0xd317fa61f125d3dfb67ab40e86d17c0b6a869770",

  token: {
    address: "0x456569838f1d43009A91ebA4263147Afd7233483",
    symbol: "tUSD8",
    decimals: 6,
  },

  // Explorer paths (Blockscout-compatible).
  txPath: "/tx/",
  addressPath: "/address/",
};

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export function isConfigured() {
  return CONFIG.contractAddress.toLowerCase() !== ZERO_ADDRESS;
}

export function explorerTx(hash) {
  return `${CONFIG.chain.explorerUrl}${CONFIG.txPath}${hash}`;
}

export function explorerAddress(address) {
  return `${CONFIG.chain.explorerUrl}${CONFIG.addressPath}${address}`;
}
