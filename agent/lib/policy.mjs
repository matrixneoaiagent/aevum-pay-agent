// SPDX-License-Identifier: MIT
// Spending policy for autonomous payments.
//
// An agent key on a laptop is one prompt-injection away from draining a wallet.
// This module is the last line of defence: before the CLI approves or pays, it
// compares the invoice amount with the operator's cap and refuses anything
// above it. The cap is a plain decimal amount in token units, so it can live in
// an env file, a systemd unit or a per-call flag.
//
// Pure functions only — no network, no filesystem — so it is cheap to test.

import { formatUnits, parseUnits } from "./format.mjs";

/** Machine-readable error name used in the JSON receipt. */
export const SPEND_POLICY_ERROR = "SpendPolicyExceeded";

/**
 * Parse a human cap such as "2.5" into base units.
 * Returns null when no cap is configured (unlimited, the default for humans).
 */
export function parseSpendCap(value, decimals, { source = "MAX_SPEND" } = {}) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (text === "") return null;
  try {
    return parseUnits(text, decimals);
  } catch (error) {
    throw new Error(
      `${source}="${text}" is not a valid cap (${error.message}); ` +
        `expected a positive decimal amount in token units, e.g. 2.5`,
    );
  }
}

/**
 * Decide whether `amountRaw` may be spent under `capRaw`.
 *
 * @param {object} input
 * @param {bigint|string} input.amountRaw Invoice amount in base units.
 * @param {bigint|null} input.capRaw     Cap in base units, or null for no cap.
 * @param {number} input.decimals        Token decimals.
 * @param {string} input.symbol          Token symbol for the receipt.
 * @param {string} [input.source]        Where the cap came from (flag/env).
 * @returns {{allowed: boolean, capped: boolean, amount: string, amountRaw: string,
 *            cap: string|null, capRaw: string|null, remaining: string|null,
 *            symbol: string, source: string|null}}
 */
export function evaluateSpend({
  amountRaw,
  capRaw,
  decimals,
  symbol,
  source = null,
}) {
  const amount = BigInt(amountRaw);
  const capped = capRaw !== null && capRaw !== undefined;
  const base = {
    capped,
    allowed: true,
    amount: formatUnits(amount, decimals),
    amountRaw: amount.toString(),
    cap: null,
    capRaw: null,
    remaining: null,
    symbol,
    source: capped ? source : null,
  };

  if (!capped) return base;

  const cap = BigInt(capRaw);
  const allowed = amount <= cap;
  return {
    ...base,
    allowed,
    cap: formatUnits(cap, decimals),
    capRaw: cap.toString(),
    remaining: formatUnits(allowed ? cap - amount : 0n, decimals),
  };
}

/** Human sentence for a refusal; used as the CLI error message. */
export function describeRefusal(policy, invoiceId) {
  return (
    `spend policy: invoice #${invoiceId} costs ${policy.amount} ${policy.symbol}, ` +
    `above the ${policy.cap} ${policy.symbol} cap` +
    (policy.source ? ` (${policy.source})` : "") +
    `. Nothing was signed or broadcast.`
  );
}
