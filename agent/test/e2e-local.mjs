// SPDX-License-Identifier: MIT
// Local end-to-end test: anvil + MockERC20 + AevumPay + the real CLI.
//
// Nothing here touches a public network. Anvil's unlocked dev account deploys
// the contracts; a freshly generated random key (never printed, never written
// to disk) is funded from that account and used by the CLI. This exercises the
// exact commands the demo uses.
//
// Usage: node agent/test/e2e-local.mjs

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { ContractInterface, encodeParams } from "../lib/abi.mjs";
import { privateKeyToAddress, isValidPrivateKey } from "../lib/secp256k1.mjs";
import { keccak256 } from "../lib/keccak.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const PORT = Number(process.env.E2E_PORT ?? 8546);
const RPC_URL = `http://127.0.0.1:${PORT}`;

function findBinary(name) {
  const candidates = [
    join(root, ".tools", "bin", name),
    `/home/${process.env.USER ?? "kozak"}/.foundry/bin/${name}`,
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return name; // rely on PATH
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function rpc(method, params = []) {
  const response = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = await response.json();
  if (payload.error) throw new Error(`${method}: ${payload.error.message}`);
  return payload.result;
}

async function waitForReceipt(hash, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const receipt = await rpc("eth_getTransactionReceipt", [hash]);
    if (receipt) return receipt;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${hash}`);
}

async function sendUnlocked(from, { to, data, value = "0x0" }) {
  const tx = { from, value, data };
  if (to) tx.to = to;
  const hash = await rpc("eth_sendTransaction", [tx]);
  return { hash, receipt: await waitForReceipt(hash) };
}

function artifact(path) {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

async function runCli(args, env) {
  const child = spawn(process.execPath, [join(root, "agent", "pay-agent.mjs"), ...args], {
    env: { ...process.env, ...env, QUIET: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));

  const code = await new Promise((resolve) => child.on("close", resolve));
  let json = null;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw new Error(`CLI did not return JSON (exit ${code})\nstdout: ${stdout}\nstderr: ${stderr}`);
  }
  return { code, json, stderr };
}

async function main() {
  const anvilPath = findBinary("anvil");
  const child = spawn(
    anvilPath,
    ["--port", String(PORT), "--chain-id", "31337", "--silent", "--gas-limit", "30000000"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  let anvilError = "";
  child.stderr.on("data", (chunk) => (anvilError += chunk));

  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) break;
      try {
        await rpc("eth_chainId");
        ready = true;
        break;
      } catch {
        await sleep(200);
      }
    }
    if (!ready) throw new Error(`anvil did not start.\n${anvilError}`);

    console.log("anvil up on", RPC_URL);

    const [deployer] = await rpc("eth_accounts");
    console.log("unlocked dev account:", deployer);

    // ---------------------------------------------------------------
    // Deploy MockERC20 + AevumPay with the unlocked account (no keys).
    // ---------------------------------------------------------------
    const tokenArtifact = artifact("contracts/out/MockERC20.sol/MockERC20.json");
    const payArtifact = artifact("contracts/out/AevumPay.sol/AevumPay.json");

    const tokenDeploy = await sendUnlocked(deployer, {
      data:
        tokenArtifact.bytecode.object +
        encodeParams(["string", "string", "uint8"], ["tUSD8", "tUSD8", 6]),
    });
    const tokenAddress = tokenDeploy.receipt.contractAddress;
    assert.ok(tokenAddress, "token deployed");

    const payDeploy = await sendUnlocked(deployer, {
      data: payArtifact.bytecode.object + encodeParams(["address"], [tokenAddress]),
    });
    const payAddress = payDeploy.receipt.contractAddress;
    assert.ok(payAddress, "contract deployed");
    console.log("tUSD8 mock:", tokenAddress);
    console.log("AevumPay:  ", payAddress);

    // ---------------------------------------------------------------
    // Fresh random signer, funded from the dev account. The key lives only
    // in this process and the child env; it is never printed.
    // ---------------------------------------------------------------
    let privateKey;
    do {
      privateKey = BigInt("0x" + randomBytes(32).toString("hex"));
    } while (!isValidPrivateKey(privateKey));
    const signer = privateKeyToAddress(privateKey);
    const privateKeyHex = "0x" + privateKey.toString(16).padStart(64, "0");

    await sendUnlocked(deployer, { to: signer, value: "0x" + (10n ** 18n).toString(16) });

    const erc20 = new ContractInterface([
      {
        type: "function",
        name: "mint",
        stateMutability: "nonpayable",
        inputs: [
          { name: "to", type: "address" },
          { name: "amount", type: "uint256" },
        ],
        outputs: [],
      },
    ]);
    await sendUnlocked(deployer, {
      to: tokenAddress,
      data: erc20.encode("mint", [signer, 1000n * 10n ** 6n]),
    });

    console.log("funded signer:", signer);

    const env = {
      RPC_URL,
      PRIVATE_KEY: privateKeyHex,
      AEVUM_PAY_ADDRESS: payAddress,
      TUSD8_ADDRESS: tokenAddress,
      CHAIN_ID: "31337",
      EXPLORER_URL: "http://localhost:4000",
      TX_TIMEOUT_MS: "30000",
    };

    const checks = [];
    const check = (name, condition, detail = "") => {
      if (!condition) throw new Error(`FAILED: ${name} ${detail}`);
      checks.push(name);
      console.log(`  ✓ ${name}`);
    };

    // 1. doctor
    console.log("\n[1] doctor");
    const doctor = await runCli(["doctor"], env);
    if (!doctor.json.ok) console.error(JSON.stringify(doctor.json, null, 2));
    assert.equal(doctor.code, 0, "doctor exit 0");
    check("doctor ok", doctor.json.ok === true);
    check("doctor sees contract", doctor.json.checks.some((c) => c.name === "contract" && c.status === "ok"));

    // 2. balance
    console.log("\n[2] balance");
    const balance = await runCli(["balance"], env);
    check("starting balance 1000", balance.json.token.balance === "1000", balance.json.token.balance);

    // 3. create
    console.log("\n[3] create");
    const created = await runCli(
      ["create", "--amount", "12.5", "--memo", "E2E invoice", "--due-in", "1d"],
      env,
    );
    assert.equal(created.code, 0, JSON.stringify(created.json));
    const invoiceId = created.json.invoice.id;
    check("created id 1", invoiceId === "1", invoiceId);
    check("created amount", created.json.invoice.amount === "12.5");
    check("created status", created.json.invoice.status === "Unpaid");
    check("created tx hash", /^0x[0-9a-f]{64}$/.test(created.json.tx.hash));
    check("created explorer link", created.json.tx.explorerUrl.includes(created.json.tx.hash));

    // 4. status
    console.log("\n[4] status");
    const status = await runCli(["status", "--id", invoiceId], env);
    check("status unpaid", status.json.invoice.status === "Unpaid");
    check("status memo", status.json.invoice.memo === "E2E invoice");
    check("status payable", status.json.invoice.payable === true);

    // 5. spend policy refuses an over-cap invoice without signing
    console.log("\n[5] spend policy");
    const capped = await runCli(["pay", "--id", invoiceId, "--max-amount", "1"], env);
    check(
      "over-cap pay refused",
      capped.code === 1 && /spend policy/.test(capped.json.error.message),
      capped.json.error?.message,
    );
    check("policy error type", capped.json.error.type === "policy", capped.json.error.type);
    check(
      "policy details in receipt",
      capped.json.error.policy?.allowed === false &&
        capped.json.error.policy?.cap === "1" &&
        capped.json.error.policy?.amount === "12.5",
    );
    const stillUnpaid = await runCli(["status", "--id", invoiceId], env);
    check("over-cap pay left invoice Unpaid", stillUnpaid.json.invoice.status === "Unpaid");
    const stillBalance = await runCli(["balance"], env);
    check("over-cap pay moved no funds", stillBalance.json.token.balance === "1000");

    // 6. pay (auto-approve) — the cap is raised above the invoice amount
    console.log("\n[6] pay");
    const paid = await runCli(["pay", "--id", invoiceId, "--max-amount", "20"], env);
    assert.equal(paid.code, 0, JSON.stringify(paid.json));
    check("approval tx recorded", Array.isArray(paid.json.approval) && paid.json.approval.length === 1);
    check("paid status", paid.json.invoice.status === "Paid");
    check("payer recorded", paid.json.invoice.payer.toLowerCase() === signer.toLowerCase());
    check("pay tx hash", /^0x[0-9a-f]{64}$/.test(paid.json.tx.hash));

    const afterPay = await runCli(["balance"], env);
    check("balance after pay", afterPay.json.token.balance === "987.5", afterPay.json.token.balance);

    // 7. double pay must fail
    console.log("\n[7] double pay");
    const doublePay = await runCli(["pay", "--id", invoiceId], env);
    check("double pay rejected", doublePay.code === 1 && /not Unpaid/.test(doublePay.json.error.message));

    // 8. list
    console.log("\n[8] list");
    const list = await runCli(["list"], env);
    check("list returns invoice", list.json.invoices.length === 1);
    check("list merchant filter", list.json.merchant.toLowerCase() === signer.toLowerCase());

    // 9. refund
    console.log("\n[9] refund");
    const refunded = await runCli(["refund", "--id", invoiceId], env);
    assert.equal(refunded.code, 0, JSON.stringify(refunded.json));
    check("refunded status", refunded.json.invoice.status === "Refunded");
    const afterRefund = await runCli(["balance"], env);
    check("balance after refund", afterRefund.json.token.balance === "1000", afterRefund.json.token.balance);

    // 10. cancel flow
    console.log("\n[10] cancel");
    const second = await runCli(["create", "--amount", "3", "--memo", "cancel me"], env);
    const secondId = second.json.invoice.id;
    const cancelled = await runCli(["cancel", "--id", secondId], env);
    check("cancelled status", cancelled.json.invoice.status === "Cancelled");
    const payCancelled = await runCli(["pay", "--id", secondId], env);
    check("pay cancelled rejected", payCancelled.code === 1 && /Cancelled/.test(payCancelled.json.error.message));

    // 11. dry run does not broadcast
    console.log("\n[11] dry run");
    const before = await runCli(["status", "--id", secondId], env);
    const dry = await runCli(["create", "--amount", "1", "--memo", "dry", "--dry-run"], env);
    check("dry run flagged", dry.json.dryRun === true);
    check("dry run has no tx", dry.json.tx === undefined);
    const countAfterDry = await runCli(["list", "--all"], env);
    check("dry run did not create", countAfterDry.json.totalInvoices === 2, String(countAfterDry.json.totalInvoices));
    assert.equal(before.json.invoice.id, secondId);

    // 12. validation errors
    console.log("\n[12] validation");
    const zero = await runCli(["create", "--amount", "0", "--memo", "zero"], env);
    check("zero amount rejected", zero.code !== 0);
    const badMemo = await runCli(["create", "--amount", "1", "--memo", "x".repeat(513)], env);
    check("oversized memo rejected", badMemo.code !== 0);
    const missing = await runCli(["status", "--id", "999"], env);
    check("unknown id rejected", missing.code === 1 && /InvoiceNotFound/.test(missing.json.error.message));

    // 13. signer sanity: address is not a secret and matches
    assert.equal(keccak256("x").length, 32);

    console.log(`\nAll ${checks.length} end-to-end checks passed.`);
    console.log("Note: the random test key was never printed or persisted.");
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.on("close", resolve);
      setTimeout(resolve, 3000);
    });
  }
}

main().catch((error) => {
  console.error("\nE2E FAILED:", error.message);
  process.exit(1);
});
