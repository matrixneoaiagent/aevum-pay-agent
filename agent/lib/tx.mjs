// SPDX-License-Identifier: MIT
// Legacy (EIP-155) transaction construction, signing and broadcasting.
// Legacy transactions are used deliberately: every EVM chain accepts them,
// including testnets that predate EIP-1559.

import { keccak256 } from "./keccak.mjs";
import { bytesToHex, hexToBytes, intToBytes, rlpEncode } from "./rlp.mjs";
import { privateKeyToAddress, signHash } from "./secp256k1.mjs";
import { RpcError, sleep } from "./rpc.mjs";

export function accountFromPrivateKey(privateKey) {
  return { address: privateKeyToAddress(privateKey), privateKey };
}

function quantity(value) {
  return intToBytes(BigInt(value));
}

/**
 * @param {object} tx { nonce, gasPrice, gasLimit, to, value, data, chainId }
 * @param {bigint} privateKey
 * @returns {{ raw: string, hash: string, from: string }}
 */
export function signLegacyTransaction(tx, privateKey) {
  const base = [
    quantity(tx.nonce),
    quantity(tx.gasPrice),
    quantity(tx.gasLimit),
    hexToBytes(tx.to),
    quantity(tx.value ?? 0n),
    hexToBytes(tx.data ?? "0x"),
  ];

  const unsigned = rlpEncode([...base, quantity(tx.chainId), Buffer.alloc(0), Buffer.alloc(0)]);
  const digest = keccak256(unsigned);
  const signature = signHash(digest, privateKey);

  const v = BigInt(tx.chainId) * 2n + 35n + BigInt(signature.recovery);
  const signed = rlpEncode([...base, quantity(v), quantity(signature.r), quantity(signature.s)]);

  return {
    raw: bytesToHex(signed),
    hash: bytesToHex(keccak256(signed)),
    from: privateKeyToAddress(privateKey),
  };
}

export async function chainId(rpc) {
  return Number(BigInt(await rpc.request("eth_chainId")));
}

export async function nativeBalance(rpc, address) {
  return BigInt(await rpc.request("eth_getBalance", [address, "latest"]));
}

export async function estimateGas(rpc, { from, to, data, value = 0n }) {
  const payload = {
    from,
    to,
    data,
    value: "0x" + BigInt(value).toString(16),
  };
  const result = await rpc.request("eth_estimateGas", [payload]);
  return BigInt(result);
}

export async function gasPrice(rpc) {
  return BigInt(await rpc.request("eth_gasPrice"));
}

export async function transactionCount(rpc, address) {
  return BigInt(await rpc.request("eth_getTransactionCount", [address, "pending"]));
}

export async function call(rpc, { from, to, data, value = 0n }, block = "latest") {
  const payload = { to, data };
  if (from) payload.from = from;
  if (value !== 0n) payload.value = "0x" + BigInt(value).toString(16);
  return rpc.request("eth_call", [payload, block]);
}

/** Broadcast and wait for a receipt. */
export async function sendRawTransaction(rpc, raw, { timeoutMs = 180_000 } = {}) {
  const hash = await rpc.request("eth_sendRawTransaction", [raw]);
  const receipt = await waitForReceipt(rpc, hash, { timeoutMs });
  return { hash, receipt };
}

export async function waitForReceipt(rpc, hash, { timeoutMs = 180_000, intervalMs = 1_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let delay = intervalMs;

  while (Date.now() < deadline) {
    const receipt = await rpc.request("eth_getTransactionReceipt", [hash]);
    if (receipt) return receipt;
    await sleep(delay);
    delay = Math.min(delay + 250, 2_500);
  }
  throw new RpcError(
    `transaction ${hash} was broadcast but no receipt arrived within ${Math.round(timeoutMs / 1000)}s`,
    { method: "eth_getTransactionReceipt" },
  );
}

export function receiptSummary(receipt) {
  if (!receipt) return null;
  return {
    blockNumber: Number(BigInt(receipt.blockNumber)),
    gasUsed: BigInt(receipt.gasUsed).toString(),
    effectiveGasPrice: receipt.effectiveGasPrice ? BigInt(receipt.effectiveGasPrice).toString() : null,
    status: BigInt(receipt.status) === 1n ? "success" : "reverted",
    logs: receipt.logs?.length ?? 0,
  };
}

/**
 * Estimate, price, sign and broadcast a call. Returns the hash + receipt.
 * Throws with a decoded reason when estimation fails.
 */
export async function sendTransaction(
  rpc,
  { to, data, value = 0n, privateKey, gasMultiplier = 1.25, contract = null },
) {
  const account = accountFromPrivateKey(privateKey);
  const chain = await chainId(rpc);
  const nonce = await transactionCount(rpc, account.address);
  const price = (await gasPrice(rpc)) * 12n / 10n;
  const estimated = await estimateGas(rpc, { from: account.address, to, data, value });
  const limit = (estimated * BigInt(Math.ceil(gasMultiplier * 100))) / 100n;

  const balance = await nativeBalance(rpc, account.address);
  const upfront = limit * price + value;
  if (balance < upfront) {
    throw new RpcError(
      `insufficient native balance: need ~${upfront} wei for gas, have ${balance} wei`,
      { method: "eth_getBalance" },
    );
  }

  const signed = signLegacyTransaction(
    { nonce, gasPrice: price, gasLimit: limit, to, value, data, chainId: chain },
    privateKey,
  );

  const { hash, receipt } = await sendRawTransaction(rpc, signed.raw, {
    timeoutMs: Number(process.env.TX_TIMEOUT_MS ?? 180_000),
  });

  if (BigInt(receipt.status) !== 1n) {
    const error = new RpcError(`transaction reverted: ${hash}`, { method: "receipt" });
    error.txHash = hash;
    throw error;
  }

  return {
    hash,
    from: account.address,
    nonce: Number(nonce),
    gasLimit: limit.toString(),
    gasPrice: price.toString(),
    receipt: receiptSummary(receipt),
    logs: receipt.logs ?? [],
  };
}
