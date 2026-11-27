// SPDX-License-Identifier: MIT
// Contract reads/writes for AevumPay + the tUSD8 ERC-20.

import { readFileSync } from "node:fs";

import { ContractInterface } from "./abi.mjs";
import { ConfigError, ZERO_ADDRESS, explorerTx } from "./config.mjs";
import { formatUnits, isoFromUnix, statusName } from "./format.mjs";
import { Rpc } from "./rpc.mjs";
import { call, nativeBalance, sendTransaction } from "./tx.mjs";

const artifact = JSON.parse(readFileSync(new URL("../abi.json", import.meta.url), "utf8"));

const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
];

/** Turn an RPC revert into a readable reason using the contract ABI. */
export function describeError(error, iface) {
  const payload = error?.data;
  const candidates = [];
  if (typeof payload === "string") candidates.push(payload);
  if (payload && typeof payload === "object") {
    if (typeof payload.data === "string") candidates.push(payload.data);
    if (typeof payload.message === "string" && payload.message.startsWith("0x")) {
      candidates.push(payload.message);
    }
  }
  if (typeof error?.message === "string") {
    const match = /0x[0-9a-fA-F]{8,}/.exec(error.message);
    if (match) candidates.push(match[0]);
  }
  for (const candidate of candidates) {
    const decoded = iface?.decodeRevert(candidate);
    if (decoded) return decoded;
  }
  return error?.message ?? String(error);
}

export class AevumClient {
  constructor(config) {
    this.config = config;
    this.rpc = new Rpc(config.chain.rpcUrl, { label: "aevum-rpc" });
    this.abi = new ContractInterface(artifact.abi);
    this.erc20 = new ContractInterface(ERC20_ABI);
    this.address = config.contractAddress;
    this.tokenAddress = config.token.address;
    this.decimals = config.token.decimals;
    this._metadata = null;
  }

  get signer() {
    return this.config.signer;
  }

  requireSigner() {
    if (!this.signer) {
      throw new ConfigError(
        "this command needs a signer",
        "Set PRIVATE_KEY (testnet only) in agent/.env or the environment.",
      );
    }
    return this.signer;
  }

  async verify() {
    const actual = Number(BigInt(await this.rpc.request("eth_chainId")));
    if (actual !== this.config.chain.id && !this.config.allowAnyChain) {
      throw new ConfigError(
        `RPC chain id ${actual} does not match CHAIN_ID ${this.config.chain.id}`,
        "Update CHAIN_ID, or set ALLOW_ANY_CHAIN=1 when you really mean it.",
      );
    }
    if (this.address) {
      const code = await this.rpc.request("eth_getCode", [this.address, "latest"]);
      if (!code || code === "0x") {
        throw new ConfigError(
          `no contract deployed at ${this.address}`,
          "Check AEVUM_PAY_ADDRESS / CONTRACT_ADDRESS.",
        );
      }
    }
    return { chainId: actual };
  }

  // -------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------

  async read(iface, address, name, args = []) {
    const data = iface.encode(name, args);
    let result;
    try {
      result = await call(this.rpc, { to: address, data });
    } catch (error) {
      // Surface Solidity custom errors instead of "execution reverted".
      const reason = describeError(error, iface);
      const wrapped = new Error(`${name} failed: ${reason}`);
      wrapped.cause = error;
      throw wrapped;
    }
    if (!result || result === "0x") {
      throw new ConfigError(
        `${name}: no data returned by ${address}`,
        `Is that address a contract on chain ${this.config.chain.id}? Check AEVUM_PAY_ADDRESS / TUSD8_ADDRESS.`,
      );
    }
    return iface.decode(name, result);
  }

  async readValue(iface, address, name, args = []) {
    const { values } = await this.read(iface, address, name, args);
    return values[0];
  }

  async invoiceCount() {
    return BigInt(await this.readValue(this.abi, this.address, "invoiceCount"));
  }

  async getInvoiceRaw(id) {
    return (await this.read(this.abi, this.address, "getInvoice", [BigInt(id)])).named;
  }

  async getInvoice(id) {
    return this.shapeInvoice(id, await this.getInvoiceRaw(id));
  }

  async isPayable(id) {
    return Boolean(await this.readValue(this.abi, this.address, "isPayable", [BigInt(id)]));
  }

  async tokenBalance(address) {
    return BigInt(await this.readValue(this.erc20, this.tokenAddress, "balanceOf", [address]));
  }

  async tokenAllowance(owner, spender) {
    return BigInt(await this.readValue(this.erc20, this.tokenAddress, "allowance", [owner, spender]));
  }

  async tokenMetadata() {
    if (this._metadata) return this._metadata;
    let symbol = this.config.token.symbol;
    let decimals = this.decimals;
    try {
      symbol = await this.readValue(this.erc20, this.tokenAddress, "symbol");
      decimals = Number(await this.readValue(this.erc20, this.tokenAddress, "decimals"));
    } catch {
      // Fall back to configured metadata; the token may be minimal.
    }
    this._metadata = { symbol, decimals };
    return this._metadata;
  }

  async nativeBalance(address) {
    return nativeBalance(this.rpc, address);
  }

  shapeInvoice(id, raw) {
    const now = Math.floor(Date.now() / 1000);
    const status = statusName(raw.status);
    const dueAt = Number(raw.dueAt);
    const createdAt = Number(raw.createdAt);
    const paidAt = Number(raw.paidAt);

    return {
      id: String(id),
      merchant: raw.merchant,
      payer: raw.payer === ZERO_ADDRESS ? null : raw.payer,
      amount: formatUnits(raw.amount, this.decimals),
      amountRaw: raw.amount.toString(),
      memo: raw.memo,
      status,
      statusCode: Number(raw.status),
      createdAt,
      createdAtIso: isoFromUnix(createdAt),
      dueAt: dueAt === 0 ? null : dueAt,
      dueAtIso: isoFromUnix(dueAt),
      paidAt: paidAt === 0 ? null : paidAt,
      paidAtIso: isoFromUnix(paidAt),
      expired: dueAt !== 0 && now > dueAt,
      payable: Number(raw.status) === 0 && (dueAt === 0 || now <= dueAt),
    };
  }

  // -------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------

  async simulate(name, args, from) {
    const data = this.abi.encode(name, args);
    try {
      await call(this.rpc, { from, to: this.address, data });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: describeError(error, this.abi) };
    }
  }

  async send(name, args, { gasMultiplier } = {}) {
    const signer = this.requireSigner();
    const data = this.abi.encode(name, args);
    return sendTransaction(this.rpc, {
      to: this.address,
      data,
      privateKey: signer.privateKey,
      gasMultiplier,
    });
  }

  async approveToken(spender, amount) {
    const signer = this.requireSigner();
    const data = this.erc20.encode("approve", [spender, BigInt(amount)]);
    return sendTransaction(this.rpc, {
      to: this.tokenAddress,
      data,
      privateKey: signer.privateKey,
    });
  }

  async currentAllowance() {
    const signer = this.requireSigner();
    return this.tokenAllowance(signer.address, this.address);
  }

  txSummary(result) {
    return {
      hash: result.hash,
      explorerUrl: explorerTx(this.config, result.hash),
      from: result.from,
      blockNumber: result.receipt?.blockNumber ?? null,
      gasUsed: result.receipt?.gasUsed ?? null,
      status: result.receipt?.status ?? null,
    };
  }

  findInvoiceId(logs) {
    const topic = this.abi.events.get("InvoiceCreated")?.topic;
    for (const log of logs ?? []) {
      if (log.address?.toLowerCase() !== this.address.toLowerCase()) continue;
      if (!topic || log.topics?.[0] !== topic) continue;
      return BigInt(log.topics[1]).toString();
    }
    return null;
  }
}

export { artifact as aevumArtifact, ERC20_ABI };
