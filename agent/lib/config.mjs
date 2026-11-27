// SPDX-License-Identifier: MIT
// Environment + network configuration. No secret is ever logged.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { parsePrivateKey, privateKeyToAddress } from "./secp256k1.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");

export const NETWORK_DEFAULTS = {
  chainId: 44005,
  name: "Aevum Testnet",
  nativeSymbol: "tQDAY",
  rpcUrl: "https://rpc-test.qday.info",
  explorerUrl: "https://explorer-test.qday.info",
  tokenAddress: "0x456569838f1d43009A91ebA4263147Afd7233483",
  tokenSymbol: "tUSD8",
  tokenDecimals: 6,
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export class ConfigError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = "ConfigError";
    this.hint = hint;
  }
}

/** Tiny .env loader so `node agent/pay-agent.mjs` works without dotenv. */
export function loadDotEnv(explicitPath = process.env.ENV_FILE) {
  const candidate = explicitPath
    ? resolve(process.cwd(), explicitPath)
    : join(repoRoot, "agent", ".env");
  if (!existsSync(candidate)) return null;

  const content = readFileSync(candidate, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] !== undefined) continue;
    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
  return candidate;
}

function readAddress(env, key, { required, fallback, hint }) {
  const raw = env[key] ?? fallback;
  if (raw === undefined || raw === null || raw === "" || raw === ZERO_ADDRESS) {
    if (!required) return null;
    throw new ConfigError(`${key} is not configured`, hint);
  }
  if (!ADDRESS_RE.test(raw)) {
    throw new ConfigError(`${key} is not a valid 20-byte address`, `got: ${raw}`);
  }
  return raw;
}

export function loadConfig({ requireSigner = false, requireContract = true } = {}) {
  loadDotEnv();
  const env = process.env;

  const chainId = Number(env.CHAIN_ID ?? NETWORK_DEFAULTS.chainId);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) {
    throw new ConfigError("CHAIN_ID must be a positive integer");
  }

  const contractAddress = readAddress(env, "AEVUM_PAY_ADDRESS", {
    required: requireContract,
    fallback: env.CONTRACT_ADDRESS,
    hint:
      "Deploy first, then set AEVUM_PAY_ADDRESS=0x… in agent/.env " +
      "(see deploy/deploy.sh).",
  });

  const tokenAddress = readAddress(env, "TUSD8_ADDRESS", {
    required: false,
    fallback: NETWORK_DEFAULTS.tokenAddress,
  });

  let signer = null;
  if (env.PRIVATE_KEY && env.PRIVATE_KEY.trim() !== "") {
    const privateKey = parsePrivateKey(env.PRIVATE_KEY);
    signer = { address: privateKeyToAddress(privateKey), privateKey };
  } else if (requireSigner) {
    throw new ConfigError(
      "PRIVATE_KEY is required for this command",
      "Use a dedicated testnet-only key. Never commit it; put it in agent/.env or the environment.",
    );
  }

  return {
    chain: {
      id: chainId,
      name: env.CHAIN_NAME ?? NETWORK_DEFAULTS.name,
      rpcUrl: env.RPC_URL ?? NETWORK_DEFAULTS.rpcUrl,
      explorerUrl: (env.EXPLORER_URL ?? NETWORK_DEFAULTS.explorerUrl).replace(/\/+$/, ""),
      nativeSymbol: env.NATIVE_SYMBOL ?? NETWORK_DEFAULTS.nativeSymbol,
    },
    token: {
      address: tokenAddress,
      symbol: env.TOKEN_SYMBOL ?? NETWORK_DEFAULTS.tokenSymbol,
      decimals: Number(env.TOKEN_DECIMALS ?? NETWORK_DEFAULTS.tokenDecimals),
    },
    contractAddress,
    signer,
    allowAnyChain: env.ALLOW_ANY_CHAIN === "1" || env.ALLOW_ANY_CHAIN === "true",
    envFile: env.ENV_FILE ?? null,
  };
}

export function networkSummary(config) {
  return {
    name: config.chain.name,
    chainId: config.chain.id,
    rpcUrl: config.chain.rpcUrl,
    explorerUrl: config.chain.explorerUrl,
    nativeSymbol: config.chain.nativeSymbol,
    contract: config.contractAddress,
    token: config.token.address,
    tokenSymbol: config.token.symbol,
    tokenDecimals: config.token.decimals,
  };
}

export function explorerTx(config, hash) {
  return `${config.chain.explorerUrl}/tx/${hash}`;
}

export function explorerAddress(config, address) {
  return `${config.chain.explorerUrl}/address/${address}`;
}

export { ZERO_ADDRESS };
