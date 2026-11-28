#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Keyless verification of the live Aevum testnet deployment.
//
//   node scripts/check-deployment.mjs
//
// No private key, no writes, no dependencies. It reads the chain and the
// Blockscout API and asserts that the deployed contract is exactly the one in
// this repository, that the token wiring is correct, and that the demo invoice
// really exists with the state the README claims. Exit code 0 = all checks
// passed, 1 = at least one failed.

import { AevumClient, aevumArtifact } from "../agent/lib/aevum.mjs";
import { ZERO_ADDRESS, loadConfig } from "../agent/lib/config.mjs";
import { keccak256Hex } from "../agent/lib/keccak.mjs";
import { statusName } from "../agent/lib/format.mjs";

const EXPECTED = {
  chainId: 44005,
  contract: "0xd317fa61f125d3dfb67ab40e86d17c0b6a869770",
  token: "0x456569838f1d43009A91ebA4263147Afd7233483",
  tokenSymbol: "tUSD8",
  tokenDecimals: 6,
  codeSize: 4010,
  // keccak256 of the runtime bytecode, computed from this repository's source
  // compiled with solc 0.8.24, optimizer 200 runs, EVM target paris.
  codeHash: "0x7e088ebca17b774a7ec8f39d869ab13e2601e091637e2ae060f53b8f1bef78cc",
  invoiceCountAtLeast: 9,
  demoInvoice: 9,
  demoAmount: "0.25",
  demoStatus: "Refunded",
  deployTx: "0xe7584506a593fbd702a9314d018ce4e5064add9a0be05659a3d9d2a6bdcb4c67",
};

// The check is read-only; make it work without AEVUM_PAY_ADDRESS or agent/.env.
process.env.AEVUM_PAY_ADDRESS ??= EXPECTED.contract;

const checks = [];
function record(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  const mark = ok ? "\u001b[32m✓\u001b[0m" : "\u001b[31m✗\u001b[0m";
  console.log(`  ${mark} ${name}${detail ? ` — ${detail}` : ""}`);
}

function hexToBytes(hex) {
  return Uint8Array.from(Buffer.from(hex.replace(/^0x/, ""), "hex"));
}

async function getJson(url) {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

async function main() {
  const config = loadConfig({ requireSigner: false, requireContract: true });
  const client = new AevumClient(config);
  const address = config.contractAddress;
  const explorer = config.chain.explorerUrl;

  console.log(`Aevum Pay deployment check — ${config.chain.name} (chain ${config.chain.id})`);
  console.log(`  contract ${address}\n`);

  const chainId = Number(BigInt(await client.rpc.request("eth_chainId")));
  record("chain id is 44005", chainId === EXPECTED.chainId, String(chainId));

  const code = await client.rpc.request("eth_getCode", [address, "latest"]);
  const codeBytes = (code.length - 2) / 2;
  record("contract has code", code !== "0x" && codeBytes > 0, `${codeBytes} bytes`);
  record(
    "runtime bytecode size matches the repo build",
    codeBytes === EXPECTED.codeSize,
    `${codeBytes} == ${EXPECTED.codeSize}`,
  );
  const codeHash = keccak256Hex(hexToBytes(code));
  record(
    "runtime bytecode hash matches the repo build",
    codeHash === EXPECTED.codeHash,
    codeHash,
  );

  const token = await client.readValue(client.abi, address, "token");
  record("token() is tUSD8", token.toLowerCase() === EXPECTED.token.toLowerCase(), token);
  const memoMax = await client.readValue(client.abi, address, "MAX_MEMO_BYTES");
  record("MAX_MEMO_BYTES is 512", BigInt(memoMax) === 512n, String(memoMax));

  const metadata = await client.tokenMetadata();
  record(
    "token metadata is tUSD8 / 6 decimals",
    metadata.symbol === EXPECTED.tokenSymbol && Number(metadata.decimals) === EXPECTED.tokenDecimals,
    `${metadata.symbol}, ${metadata.decimals} decimals`,
  );

  const count = await client.invoiceCount();
  record(
    "invoiceCount >= 9 (demo history present)",
    count >= BigInt(EXPECTED.invoiceCountAtLeast),
    String(count),
  );

  const demo = await client.getInvoice(EXPECTED.demoInvoice);
  record(
    `invoice #${EXPECTED.demoInvoice} is ${EXPECTED.demoStatus} for ${EXPECTED.demoAmount} tUSD8`,
    demo.status === EXPECTED.demoStatus && demo.amount === EXPECTED.demoAmount,
    `${demo.status} ${demo.amount} tUSD8`,
  );
  record(
    `invoice #${EXPECTED.demoInvoice} memo matches the demo`,
    demo.memo === "Agent invoice — live demo",
    JSON.stringify(demo.memo),
  );
  record(
    `invoice #${EXPECTED.demoInvoice} is not payable`,
    (await client.isPayable(EXPECTED.demoInvoice)) === false,
  );

  // Accounting invariant: the contract holds exactly the sum of Paid invoices.
  // Refunded and Cancelled invoices must not be counted, and nothing is swept.
  let held = 0n;
  let paidCount = 0;
  for (let id = 1n; id <= count; id++) {
    const invoice = await client.getInvoice(id);
    if (invoice.status === "Paid") {
      held += BigInt(invoice.amountRaw);
      paidCount++;
    }
  }
  const contractBalance = await client.tokenBalance(address);
  record(
    "contract balance equals the sum of Paid invoices",
    contractBalance === held,
    `${contractBalance} raw held, ${held} raw across ${paidCount} Paid invoice(s)`,
  );

  // Block explorer: the deploy transaction and verified source.
  try {
    const deploy = await getJson(`${explorer}/api/v2/transactions/${EXPECTED.deployTx}`);
    record("deploy transaction is ok on Blockscout", deploy.status === "ok", deploy.status);
  } catch (error) {
    record("deploy transaction is ok on Blockscout", false, error.message);
  }

  try {
    const contract = await getJson(`${explorer}/api/v2/smart-contracts/${address}`);
    record(
      "source is verified on Blockscout",
      contract.is_verified === true,
      `${contract.compiler_version ?? "unknown compiler"}, evm ${contract.evm_version ?? "?"}`,
    );
  } catch (error) {
    record("source is verified on Blockscout", false, error.message);
  }

  const failed = checks.filter((check) => !check.ok);
  const abiFns = (aevumArtifact.abi ?? []).filter((item) => item.type === "function").length;

  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed (${abiFns} contract functions).`);
  if (failed.length > 0) {
    console.log(`FAILED: ${failed.map((check) => check.name).join("; ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("The live deployment matches this repository.");
}

main().catch((error) => {
  console.error(`\ncheck failed: ${error.message}`);
  if (error.hint) console.error(`hint: ${error.hint}`);
  process.exitCode = 1;
});
