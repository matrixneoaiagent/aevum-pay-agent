// SPDX-License-Identifier: MIT
// Regenerates web/abi.js and agent/abi.json from the compiled Foundry artifact.
// Usage: node scripts/export-abi.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const artifactPath = join(root, "contracts", "out", "AevumPay.sol", "AevumPay.json");

const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
const abi = artifact.abi;

const banner = `// SPDX-License-Identifier: MIT
// AUTO-GENERATED from contracts/out/AevumPay.sol/AevumPay.json
// Regenerate with: node scripts/export-abi.mjs
// Do not edit by hand.
`;

writeFileSync(
  join(root, "web", "abi.js"),
  `${banner}\nexport const AEVUM_PAY_ABI = ${JSON.stringify(abi, null, 2)};\n`,
);

writeFileSync(
  join(root, "agent", "abi.json"),
  `${JSON.stringify({ contractName: "AevumPay", abi }, null, 2)}\n`,
);

console.log(`Exported ${abi.length} ABI entries.`);
console.log(`Bytecode size: ${(artifact.deployedBytecode.object.length - 2) / 2} bytes`);
