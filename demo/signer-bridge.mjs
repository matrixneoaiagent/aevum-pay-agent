#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Testnet-only EIP-1193 signer bridge for the demo recording.
//
// The browser UI needs an injected wallet that can sign `eth_sendTransaction`.
// This process is that wallet: it holds one key from DEMO_PRIVATE_KEY, signs
// legacy EIP-155 transactions locally with agent/lib, and forwards read calls
// to the Aevum testnet RPC. It binds to 127.0.0.1 only.
//
// Security:
//   - the key is read from the environment and never logged or written;
//   - request bodies are never logged (they contain calldata, not the key);
//   - only eth_sendTransaction is signed, and only for this one address;
//   - eth_sendRawTransaction is intentionally not proxied.
//
// Usage:
//   DEMO_PRIVATE_KEY=0x... node demo/signer-bridge.mjs
//   curl -s http://127.0.0.1:8547/health
//
// Optional environment (test harnesses / local anvil):
//   DEMO_RPC_URL       upstream RPC (default https://rpc-test.qday.info)
//   DEMO_BRIDGE_PORT   listen port (default 8547)

import { createServer } from "node:http";

import { parsePrivateKey, privateKeyToAddress } from "../agent/lib/secp256k1.mjs";
import { signLegacyTransaction } from "../agent/lib/tx.mjs";

const HOST = "127.0.0.1";
const PORT = Number(process.env.DEMO_BRIDGE_PORT ?? 8547);
const CHAIN_ID = 44005;
const CHAIN_ID_HEX = "0xabe5";
const CHAIN_ID_DECIMAL = "44005";
const RPC_URL = process.env.DEMO_RPC_URL ?? "https://rpc-test.qday.info";
const GAS_PRICE = 1_000_000_000n; // 1 gwei, as specified by the demo harness
const UPSTREAM_TIMEOUT_MS = Number(process.env.DEMO_UPSTREAM_TIMEOUT_MS ?? 30_000);
const MAX_BODY_BYTES = 1_048_576;

const READ_METHODS = new Set([
  "eth_blockNumber",
  "eth_getBalance",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_getCode",
  "eth_feeHistory",
  // Extra read-only methods viem may use while preparing a transaction.
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_maxPriorityFeePerGas",
  "eth_getStorageAt",
  "eth_getLogs",
  "eth_getProof",
  "eth_syncing",
  "web3_clientVersion",
]);

function fail(message) {
  console.error(`signer-bridge: ${message}`);
  process.exit(1);
}

const rawKey = process.env.DEMO_PRIVATE_KEY;
if (!rawKey) {
  fail("DEMO_PRIVATE_KEY is not set. Use a dedicated testnet-only key.");
}

let privateKey;
let address;
try {
  privateKey = parsePrivateKey(rawKey);
  address = privateKeyToAddress(privateKey);
} catch {
  // Deliberately do not echo the value or the parser error.
  fail("DEMO_PRIVATE_KEY is not a valid 32-byte secp256k1 key.");
}

class JsonRpcError extends Error {
  constructor(code, message, data = undefined) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
}

function quantity(value, field) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new JsonRpcError(-32602, `${field} must be an integer quantity`);
  }
  try {
    const parsed = BigInt(value);
    if (parsed < 0n) throw new Error("negative");
    return parsed;
  } catch {
    throw new JsonRpcError(-32602, `${field} is not a valid quantity`);
  }
}

function addressField(value, field) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new JsonRpcError(-32602, `${field} is not a valid 20-byte address`);
  }
  return value;
}

async function upstream(method, params = []) {
  let response;
  try {
    response = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    throw new JsonRpcError(-32603, `upstream RPC unavailable (${method})`, {
      cause: error?.name ?? "fetch failed",
    });
  }

  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new JsonRpcError(-32603, `upstream RPC returned non-JSON (${method})`);
  }

  if (!response.ok) {
    throw new JsonRpcError(
      payload?.error?.code ?? -32603,
      payload?.error?.message ?? `upstream HTTP ${response.status}`,
      payload?.error?.data,
    );
  }
  if (payload?.error) {
    throw new JsonRpcError(
      payload.error.code ?? -32603,
      payload.error.message ?? "upstream JSON-RPC error",
      payload.error.data,
    );
  }
  return payload?.result ?? null;
}

async function estimateGas(tx) {
  const call = {
    from: address,
    to: tx.to,
    value: "0x" + BigInt(tx.value ?? 0).toString(16),
    data: tx.data ?? tx.input ?? "0x",
  };
  const estimated = BigInt(await upstream("eth_estimateGas", [call]));
  if (estimated <= 0n) throw new JsonRpcError(-32603, "gas estimation returned zero");
  // 25% headroom is enough for the approve/pay/refund paths while keeping the
  // demo cheap. The UI waits for each receipt before sending the next tx.
  return (estimated * 125n) / 100n;
}

// Serialise sends so two rapid eth_sendTransaction calls cannot reuse a nonce.
let sendQueue = Promise.resolve();
function enqueue(task) {
  const run = sendQueue.then(task, task);
  sendQueue = run.catch(() => {});
  return run;
}

async function sendTransaction(rawTx) {
  if (!rawTx || typeof rawTx !== "object" || Array.isArray(rawTx)) {
    throw new JsonRpcError(-32602, "eth_sendTransaction expects one transaction object");
  }

  if (rawTx.from !== undefined) {
    const from = addressField(rawTx.from, "from");
    if (from.toLowerCase() !== address.toLowerCase()) {
      throw new JsonRpcError(-32602, "transaction signer does not match the demo key");
    }
  }
  if (!rawTx.to) {
    throw new JsonRpcError(-32602, "contract creation is not supported by the demo bridge");
  }
  const to = addressField(rawTx.to, "to");
  const value = quantity(rawTx.value, "value") ?? 0n;
  const data = rawTx.data ?? rawTx.input ?? "0x";
  if (typeof data !== "string" || !/^0x[0-9a-fA-F]*$/.test(data) || data.length % 2 !== 0) {
    throw new JsonRpcError(-32602, "data is not valid even-length hex");
  }

  let nonce = quantity(rawTx.nonce, "nonce");
  if (nonce === null) {
    nonce = BigInt(await upstream("eth_getTransactionCount", [address, "pending"]));
  }

  let gasLimit = quantity(rawTx.gas ?? rawTx.gasLimit, "gas");
  if (gasLimit === null) gasLimit = await estimateGas({ to, value, data });
  if (gasLimit <= 21_000n) {
    throw new JsonRpcError(-32602, "gas limit is too low for a contract call");
  }

  const signed = signLegacyTransaction(
    {
      nonce,
      gasPrice: GAS_PRICE,
      gasLimit,
      to,
      value,
      data,
      chainId: CHAIN_ID,
    },
    privateKey,
  );

  return upstream("eth_sendRawTransaction", [signed.raw]);
}

async function handle(method, params) {
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [address];

    case "eth_chainId":
      return CHAIN_ID_HEX;

    case "net_version":
      return CHAIN_ID_DECIMAL;

    case "wallet_switchEthereumChain":
    case "wallet_addEthereumChain":
      return null;

    case "eth_sendTransaction":
      return enqueue(() => sendTransaction(params?.[0]));

    default:
      if (READ_METHODS.has(method)) return upstream(method, params ?? []);
      throw new JsonRpcError(-32601, `method not supported by the demo bridge: ${method}`);
  }
}

function setCors(response) {
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader("access-control-allow-methods", "POST, OPTIONS");
  response.setHeader("access-control-allow-headers", "content-type");
  response.setHeader("access-control-max-age", "600");
  response.setHeader("cache-control", "no-store");
}

function sendJson(response, status, payload) {
  setCors(response);
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new JsonRpcError(-32600, "request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${HOST}:${PORT}`);

  if (request.method === "OPTIONS") {
    setCors(response);
    response.writeHead(204);
    response.end();
    return;
  }

  if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
    sendJson(response, 200, { ok: true, address, chainId: CHAIN_ID });
    return;
  }

  if (request.method !== "POST" || url.pathname !== "/") {
    sendJson(response, 404, { error: "not found" });
    return;
  }

  let id = null;
  let method = "unknown";
  try {
    const body = await readBody(request);
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new JsonRpcError(-32700, "parse error");
    }

    if (Array.isArray(payload)) {
      throw new JsonRpcError(-32600, "batch requests are not supported");
    }
    id = payload?.id ?? null;
    method = payload?.method;
    if (typeof method !== "string") throw new JsonRpcError(-32600, "missing method");

    const result = await handle(method, payload.params);
    sendJson(response, 200, { jsonrpc: "2.0", id, result });
  } catch (error) {
    const code = error instanceof JsonRpcError ? error.code : -32603;
    const message =
      error instanceof JsonRpcError
        ? error.message
        : "internal signer-bridge error"; // never echo request data
    if (!(error instanceof JsonRpcError) || code === -32603) {
      console.error(`signer-bridge: ${method} failed: ${error?.message ?? "unknown error"}`);
    }
    sendJson(response, 200, {
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(error?.data !== undefined ? { data: error.data } : {}) },
    });
  }
});

server.on("error", (error) => {
  fail(`cannot listen on ${HOST}:${PORT}: ${error.code ?? error.message}`);
});

server.listen(PORT, HOST, () => {
  console.log(
    `signer-bridge: http://${HOST}:${PORT} · chain ${CHAIN_ID} · signer ${address} · upstream ${RPC_URL}`,
  );
});

function shutdown(signal) {
  console.log(`signer-bridge: ${signal}, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
