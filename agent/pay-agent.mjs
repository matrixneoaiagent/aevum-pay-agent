#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Aevum Pay Agent — invoice & settlement CLI for the Aevum testnet.
//
// Node-only, zero npm dependencies: keccak, ABI, RLP and secp256k1 are all in
// ./lib. Reads RPC_URL and a testnet-only PRIVATE_KEY from the environment (or
// agent/.env). Every command writes one JSON object to stdout; progress and
// warnings go to stderr so the output stays machine-parseable.

import { AevumClient } from "./lib/aevum.mjs";
import {
  ConfigError,
  ZERO_ADDRESS,
  explorerAddress,
  loadConfig,
  networkSummary,
} from "./lib/config.mjs";
import { bigintReplacer, formatUnits, parseDue, parseUnits } from "./lib/format.mjs";
import {
  describeRefusal,
  evaluateSpend,
  parseSpendCap,
} from "./lib/policy.mjs";

const VERSION = "1.1.0";

const WRITE_COMMANDS = new Set(["create", "pay", "cancel", "refund"]);

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

function log(message) {
  if (process.env.QUIET !== "1") process.stderr.write(`${message}\n`);
}

function printJson(payload) {
  process.stdout.write(JSON.stringify(payload, bigintReplacer, 2) + "\n");
}

function usageError(message, hint) {
  const error = new Error(message);
  error.usage = true;
  error.hint = hint;
  throw error;
}

const HELP = `Aevum Pay Agent ${VERSION} — invoices and settlement for tUSD8 on Aevum testnet

USAGE
  node agent/pay-agent.mjs <command> [options]

COMMANDS
  create    --amount <tUSD8> --memo <text> [--due <iso|unix> | --due-in 7d]
  pay       --id <n> [--dry-run] [--max-amount <tUSD8>]
  status    --id <n>
  list      [--all | --merchant <address>] [--limit 20] [--max-scan 500]
  cancel    --id <n>
  refund    --id <n>
  balance   [--of <address>]
  policy    [--id <n>] [--max-amount <tUSD8>]
  doctor
  help | --help
  version

OPTIONS
  --dry-run       Simulate the write with eth_call; do not broadcast.
  --max-amount    Spend cap for this call, in tUSD8 (overrides MAX_SPEND_TUSD8).
  --json          Accepted for compatibility; output is always JSON.
  --quiet         Suppress progress lines on stderr.

ENVIRONMENT
  PRIVATE_KEY         Testnet-only signer key (never commit; agent/.env works).
  RPC_URL             Default https://rpc-test.qday.info
  AEVUM_PAY_ADDRESS   Deployed AevumPay address (or CONTRACT_ADDRESS).
  TUSD8_ADDRESS       Default 0x456569838f1d43009A91ebA4263147Afd7233483
  CHAIN_ID            Default 44005 (verified against the RPC on every run).
  EXPLORER_URL        Default https://explorer-test.qday.info
  TX_TIMEOUT_MS       Receipt wait, default 180000.
  MAX_SPEND_TUSD8     Hard cap for the pay command; over-cap invoices are refused unsigned.

EXAMPLES
  node agent/pay-agent.mjs doctor
  node agent/pay-agent.mjs create --amount 2.5 --memo "Landing page" --due-in 7d
  node agent/pay-agent.mjs pay --id 1
  node agent/pay-agent.mjs pay --id 1 --max-amount 0.5
  node agent/pay-agent.mjs status --id 1
  node agent/pay-agent.mjs list --limit 10
  node agent/pay-agent.mjs policy --id 1
`;

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

const BOOLEAN_FLAGS = new Set(["help", "json", "all", "dry-run", "quiet", "yes"]);

function parseArgv(argv) {
  const flags = {};
  const positional = [];

  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "-h") {
      flags.help = true;
      continue;
    }
    if (argument.startsWith("--")) {
      const body = argument.slice(2);
      const equals = body.indexOf("=");
      if (equals !== -1) {
        flags[body.slice(0, equals)] = body.slice(equals + 1);
        continue;
      }
      if (BOOLEAN_FLAGS.has(body)) {
        flags[body] = true;
        continue;
      }
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        usageError(`--${body} needs a value`);
      }
      flags[body] = next;
      index++;
      continue;
    }
    positional.push(argument);
  }

  return { command: positional[0] ?? null, positional: positional.slice(1), flags };
}

function requireFlag(flags, name, hint) {
  const value = flags[name];
  if (value === undefined || value === "") usageError(`--${name} is required`, hint);
  return String(value);
}

function parseId(flags) {
  const raw = requireFlag(flags, "id", "Find ids with: node agent/pay-agent.mjs list");
  if (!/^\d+$/.test(raw)) usageError(`--id must be a positive integer, got "${raw}"`);
  const id = BigInt(raw);
  if (id <= 0n) usageError("--id must be greater than zero");
  return id;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function networkBlock(config) {
  return {
    ...networkSummary(config),
    contractExplorerUrl: config.contractAddress
      ? explorerAddress(config, config.contractAddress)
      : null,
    tokenExplorerUrl: explorerAddress(config, config.token.address),
  };
}

/**
 * Resolve the spend cap for this invocation: the flag wins over the env var.
 * Returns null when the operator configured no cap.
 */
function resolveSpendCap(config, flags) {
  const fromFlag = flags["max-amount"] !== undefined;
  const raw = fromFlag ? flags["max-amount"] : process.env.MAX_SPEND_TUSD8;
  const source = fromFlag ? "--max-amount" : "MAX_SPEND_TUSD8";
  const capRaw = parseSpendCap(raw, config.token.decimals, { source });
  return { capRaw, source: capRaw === null ? null : source };
}

async function cmdCreate(client, config, flags) {
  const signer = client.requireSigner();
  if (flags.amount === undefined) usageError("--amount is required", "Example: --amount 2.5");
  if (flags.memo === undefined) usageError('--memo is required (use --memo "" for no memo)');
  if (flags.due !== undefined && flags["due-in"] !== undefined) {
    usageError("use either --due or --due-in, not both");
  }

  const memo = flags.memo === "-" ? await readStdin() : String(flags.memo);
  if (Buffer.byteLength(memo, "utf8") > 512) {
    usageError("memo is longer than the contract limit (512 bytes)");
  }

  const amount = parseUnits(flags.amount, config.token.decimals);
  const dueAt = parseDue(flags);
  const args = [amount, memo, BigInt(dueAt)];
  const dryRun = Boolean(flags["dry-run"]);

  log(`→ simulating createInvoice(${formatUnits(amount, config.token.decimals)} ${config.token.symbol})`);
  const simulation = await client.simulate("createInvoice", args, signer.address);
  if (!simulation.ok) throw new Error(`createInvoice would revert: ${simulation.reason}`);

  if (dryRun) {
    printJson({
      ok: true,
      action: "create",
      dryRun: true,
      network: networkBlock(config),
      signer: signer.address,
      wouldCreate: {
        amount: formatUnits(amount, config.token.decimals),
        amountRaw: amount.toString(),
        memo,
        dueAt: dueAt === 0 ? null : dueAt,
      },
      simulation,
    });
    return;
  }

  log("→ broadcasting…");
  const result = await client.send("createInvoice", args);
  let id = client.findInvoiceId(result.logs);
  if (!id) id = (await client.invoiceCount()).toString();

  const invoice = await client.getInvoice(id);
  const tx = client.txSummary(result);
  printJson({
    ok: true,
    action: "create",
    network: networkBlock(config),
    signer: signer.address,
    invoice,
    tx,
    explorerUrl: tx.explorerUrl,
  });
}

async function cmdPay(client, config, flags) {
  const signer = client.requireSigner();
  const id = parseId(flags);
  const dryRun = Boolean(flags["dry-run"]);

  const invoice = await client.getInvoice(id);
  if (invoice.status !== "Unpaid") {
    throw new Error(`invoice ${id} is ${invoice.status}, not Unpaid`);
  }
  if (invoice.expired) {
    throw new Error(`invoice ${id} expired at ${invoice.dueAtIso}`);
  }

  const amount = BigInt(invoice.amountRaw);

  // Policy gate: refuse before any approval, signature or broadcast.
  const { capRaw, source } = resolveSpendCap(config, flags);
  const policy = evaluateSpend({
    amountRaw: amount,
    capRaw,
    decimals: config.token.decimals,
    symbol: config.token.symbol,
    source,
  });
  if (!policy.allowed) {
    log(`✗ ${describeRefusal(policy, id)}`);
    const error = new Error(describeRefusal(policy, id));
    error.policy = true;
    error.policyDetail = policy;
    throw error;
  }

  const [allowance, balance] = await Promise.all([
    client.currentAllowance(),
    client.tokenBalance(signer.address),
  ]);

  if (balance < amount) {
    throw new Error(
      `insufficient ${config.token.symbol}: invoice needs ${invoice.amount}, ` +
        `wallet has ${formatUnits(balance, config.token.decimals)}`,
    );
  }

  const approvals = [];
  let allowanceNow = allowance;

  if (dryRun) {
    const simulation =
      allowanceNow >= amount
        ? await client.simulate("payInvoice", [id], signer.address)
        : { ok: false, reason: "approval required before payInvoice" };
    printJson({
      ok: true,
      action: "pay",
      dryRun: true,
      network: networkBlock(config),
      payer: signer.address,
      invoice,
      policy,
      wouldApprove:
        allowanceNow >= amount
          ? null
          : {
              token: config.token.address,
              spender: config.contractAddress,
              amount: invoice.amount,
              amountRaw: invoice.amountRaw,
              resetFirst: allowanceNow > 0n,
            },
      simulation,
    });
    return;
  }

  if (allowanceNow < amount) {
    // USDT-style tokens reject changing a non-zero allowance to another
    // non-zero value; reset to zero first when needed.
    if (allowanceNow > 0n) {
      log(`→ resetting allowance (${formatUnits(allowanceNow, config.token.decimals)} → 0)`);
      const reset = await client.approveToken(config.contractAddress, 0n);
      approvals.push({ action: "approve", amount: "0", tx: client.txSummary(reset) });
      allowanceNow = 0n;
    }

    log(`→ approving ${invoice.amount} ${config.token.symbol}`);
    const approval = await client.approveToken(config.contractAddress, amount);
    approvals.push({
      action: "approve",
      amount: invoice.amount,
      amountRaw: invoice.amountRaw,
      tx: client.txSummary(approval),
    });
    allowanceNow = amount;
  }

  const simulation = await client.simulate("payInvoice", [id], signer.address);
  if (!simulation.ok) throw new Error(`payInvoice would revert: ${simulation.reason}`);

  log(`→ paying invoice #${id}…`);
  const result = await client.send("payInvoice", [id]);
  const updated = await client.getInvoice(id);
  const tx = client.txSummary(result);

  printJson({
    ok: true,
    action: "pay",
    network: networkBlock(config),
    payer: signer.address,
    invoice: updated,
    policy,
    approval: approvals.length > 0 ? approvals : null,
    tx,
    explorerUrl: tx.explorerUrl,
  });
}

function requireMerchantAction(client, invoice, action) {
  const signer = client.requireSigner();
  if (signer.address.toLowerCase() !== invoice.merchant.toLowerCase()) {
    throw new Error(
      `only the merchant (${invoice.merchant}) can ${action} invoice ${invoice.id}; ` +
        `signer is ${signer.address}`,
    );
  }
  return signer;
}

async function cmdStatus(client, config, flags) {
  const id = parseId(flags);
  const invoice = await client.getInvoice(id);
  const payable = await client.isPayable(id);

  printJson({
    ok: true,
    action: "status",
    network: networkBlock(config),
    invoice: { ...invoice, payable },
    explorerUrl: explorerAddress(config, config.contractAddress),
  });
}

async function cmdList(client, config, flags) {
  const limit = Number(flags.limit ?? 20);
  if (!Number.isInteger(limit) || limit <= 0) usageError("--limit must be a positive integer");

  const maxScan = Number(flags["max-scan"] ?? 500);
  if (!Number.isInteger(maxScan) || maxScan <= 0) {
    usageError("--max-scan must be a positive integer");
  }

  const filterMerchant = flags.merchant
    ? String(flags.merchant)
    : flags.all
      ? null
      : (config.signer?.address ?? null);

  if (filterMerchant && !/^0x[0-9a-fA-F]{40}$/.test(filterMerchant)) {
    usageError("--merchant must be a 20-byte hex address");
  }

  const total = Number(await client.invoiceCount());
  const start = Math.max(1, total - maxScan + 1);
  const ids = [];
  for (let id = start; id <= total; id++) ids.push(id);

  log(`→ scanning ${ids.length} invoice(s) (total ${total})`);
  const invoices = await mapLimit(ids.reverse(), 5, (id) => client.getInvoice(id));
  const filtered = filterMerchant
    ? invoices.filter((invoice) => invoice.merchant.toLowerCase() === filterMerchant.toLowerCase())
    : invoices;

  printJson({
    ok: true,
    action: "list",
    network: networkBlock(config),
    merchant: filterMerchant,
    totalInvoices: total,
    scanned: ids.length,
    returned: Math.min(filtered.length, limit),
    invoices: filtered.slice(0, limit),
  });
}

async function cmdCancel(client, config, flags) {
  const id = parseId(flags);
  const invoice = await client.getInvoice(id);
  requireMerchantAction(client, invoice, "cancel");
  if (invoice.status !== "Unpaid") throw new Error(`invoice ${id} is ${invoice.status}, not Unpaid`);

  const simulation = await client.simulate("cancelInvoice", [id], client.signer.address);
  if (!simulation.ok) throw new Error(`cancelInvoice would revert: ${simulation.reason}`);

  const result = await client.send("cancelInvoice", [id]);
  const updated = await client.getInvoice(id);
  const tx = client.txSummary(result);

  printJson({
    ok: true,
    action: "cancel",
    network: networkBlock(config),
    invoice: updated,
    tx,
    explorerUrl: tx.explorerUrl,
  });
}

async function cmdRefund(client, config, flags) {
  const id = parseId(flags);
  const invoice = await client.getInvoice(id);
  requireMerchantAction(client, invoice, "refund");
  if (invoice.status !== "Paid") throw new Error(`invoice ${id} is ${invoice.status}, not Paid`);

  const simulation = await client.simulate("refund", [id], client.signer.address);
  if (!simulation.ok) throw new Error(`refund would revert: ${simulation.reason}`);

  const result = await client.send("refund", [id]);
  const updated = await client.getInvoice(id);
  const tx = client.txSummary(result);

  printJson({
    ok: true,
    action: "refund",
    network: networkBlock(config),
    invoice: updated,
    tx,
    explorerUrl: tx.explorerUrl,
  });
}

async function cmdPolicy(client, config, flags) {
  const { capRaw, source } = resolveSpendCap(config, flags);
  const policy = {
    capped: capRaw !== null,
    cap: capRaw === null ? null : formatUnits(capRaw, config.token.decimals),
    capRaw: capRaw === null ? null : capRaw.toString(),
    source: capRaw === null ? null : source,
    symbol: config.token.symbol,
    contract: config.contractAddress,
    note:
      capRaw === null
        ? "No cap configured. Set MAX_SPEND_TUSD8 or pass --max-amount to bound autonomous payments."
        : "pay refuses any invoice above this cap before signing or broadcasting.",
  };

  if (flags.id === undefined) {
    printJson({ ok: true, action: "policy", network: networkBlock(config), policy });
    return;
  }

  const id = parseId(flags);
  const invoice = await client.getInvoice(id);
  const verdict = evaluateSpend({
    amountRaw: invoice.amountRaw,
    capRaw,
    decimals: config.token.decimals,
    symbol: config.token.symbol,
    source,
  });

  printJson({
    ok: true,
    action: "policy",
    network: networkBlock(config),
    policy,
    invoice,
    verdict,
  });
}

async function cmdBalance(client, config, flags) {
  const address = flags.of ?? config.signer?.address;
  if (!address) {
    usageError("--of <address> is required when PRIVATE_KEY is not set");
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address))) {
    usageError("--of must be a 20-byte hex address");
  }

  const metadata = await client.tokenMetadata();
  const [tokenBalance, native] = await Promise.all([
    client.tokenBalance(address),
    client.nativeBalance(address),
  ]);

  printJson({
    ok: true,
    action: "balance",
    network: networkBlock(config),
    address,
    token: {
      address: config.token.address,
      symbol: metadata.symbol,
      decimals: metadata.decimals,
      balance: formatUnits(tokenBalance, metadata.decimals),
      balanceRaw: tokenBalance.toString(),
    },
    native: {
      symbol: config.chain.nativeSymbol,
      balance: formatUnits(native, 18),
      balanceRaw: native.toString(),
    },
  });
}

async function cmdDoctor(config) {
  const checks = [];
  const record = (name, status, detail) => {
    checks.push({ name, status, detail });
    log(`  ${status === "ok" ? "✓" : status === "warn" ? "!" : "✗"} ${name}: ${detail}`);
  };

  record("node", "ok", process.version);
  record("rpc", "ok", config.chain.rpcUrl);

  const client = new AevumClient(config);
  let chainOk = false;
  try {
    const actual = Number(BigInt(await client.rpc.request("eth_chainId")));
    chainOk = actual === config.chain.id || config.allowAnyChain;
    record(
      "chainId",
      chainOk ? "ok" : "error",
      `rpc=${actual} expected=${config.chain.id}`,
    );
  } catch (error) {
    record("chainId", "error", error.message);
  }

  if (config.contractAddress) {
    try {
      const code = await client.rpc.request("eth_getCode", [config.contractAddress, "latest"]);
      const hasCode = code && code !== "0x";
      record(
        "contract",
        hasCode ? "ok" : "error",
        hasCode ? `${config.contractAddress} (${(code.length - 2) / 2} bytes)` : "no code at address",
      );
      if (hasCode) {
        const count = await client.invoiceCount();
        record("invoices", "ok", `${count} invoice(s) created so far`);
      }
    } catch (error) {
      record("contract", "error", error.message);
    }
  } else {
    record("contract", "warn", "AEVUM_PAY_ADDRESS is not set (deploy first)");
  }

  try {
    const metadata = await client.tokenMetadata();
    record("token", "ok", `${metadata.symbol} at ${config.token.address} (${metadata.decimals} decimals)`);
  } catch (error) {
    record("token", "error", error.message);
  }

  if (config.signer) {
    record("signer", "ok", config.signer.address);
    try {
      const native = await client.nativeBalance(config.signer.address);
      record(
        "gas",
        native > 0n ? "ok" : "error",
        `${formatUnits(native, 18)} ${config.chain.nativeSymbol}`,
      );
      const token = await client.tokenBalance(config.signer.address);
      const metadata = await client.tokenMetadata();
      record(
        `${metadata.symbol} balance`,
        token > 0n ? "ok" : "warn",
        formatUnits(token, metadata.decimals),
      );
    } catch (error) {
      record("balances", "error", error.message);
    }
  } else {
    record("signer", "warn", "PRIVATE_KEY not set (read-only mode)");
  }

  try {
    const cap = resolveSpendCap(config, {});
    record(
      "spendCap",
      cap.capRaw === null ? "warn" : "ok",
      cap.capRaw === null
        ? "MAX_SPEND_TUSD8 is not set (unbounded pay for this key)"
        : `${formatUnits(cap.capRaw, config.token.decimals)} ${config.token.symbol} per payment`,
    );
  } catch (error) {
    record("spendCap", "error", error.message);
  }

  printJson({
    ok: checks.every((check) => check.status !== "error") && chainOk,
    action: "doctor",
    version: VERSION,
    node: process.version,
    envFile: process.env.ENV_FILE ?? null,
    network: networkBlock(config),
    checks,
  });
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------

async function run() {
  const { command, flags } = parseArgv(process.argv.slice(2));

  if (!command || command === "help" || flags.help) {
    process.stdout.write(HELP);
    return;
  }
  if (command === "version" || command === "--version") {
    printJson({ ok: true, name: "aevum-pay-agent", version: VERSION });
    return;
  }

  const known = new Set([
    "create",
    "pay",
    "status",
    "list",
    "cancel",
    "refund",
    "balance",
    "policy",
    "doctor",
  ]);
  if (!known.has(command)) {
    usageError(`unknown command "${command}"`, "Run: node agent/pay-agent.mjs --help");
  }

  if (flags.quiet) process.env.QUIET = "1";

  const requireSigner = WRITE_COMMANDS.has(command);
  const requireContract = command !== "doctor";

  const config = loadConfig({ requireSigner, requireContract });

  if (config.contractAddress === ZERO_ADDRESS) {
    throw new ConfigError("AEVUM_PAY_ADDRESS is the zero address");
  }

  const client = new AevumClient(config);

  if (command !== "doctor") {
    await client.verify();
  }

  switch (command) {
    case "create":
      return cmdCreate(client, config, flags);
    case "pay":
      return cmdPay(client, config, flags);
    case "status":
      return cmdStatus(client, config, flags);
    case "list":
      return cmdList(client, config, flags);
    case "cancel":
      return cmdCancel(client, config, flags);
    case "refund":
      return cmdRefund(client, config, flags);
    case "balance":
      return cmdBalance(client, config, flags);
    case "policy":
      return cmdPolicy(client, config, flags);
    case "doctor":
      return cmdDoctor(config);
    default:
      usageError(`unknown command "${command}"`);
  }
}

run().catch((error) => {
  const payload = {
    ok: false,
    error: {
      type: error.usage
        ? "usage"
        : error instanceof ConfigError
          ? "config"
          : error.policy
            ? "policy"
            : "runtime",
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
      ...(error.txHash ? { txHash: error.txHash } : {}),
      ...(error.policyDetail ? { policy: error.policyDetail } : {}),
    },
  };
  printJson(payload);
  if (process.env.DEBUG === "1" && error.stack) process.stderr.write(error.stack + "\n");
  process.exitCode = error.usage ? 2 : 1;
});
