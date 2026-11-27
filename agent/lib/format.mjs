// SPDX-License-Identifier: MIT
// Amount, date and status helpers shared by the CLI commands.

export const STATUS_NAMES = ["Unpaid", "Paid", "Cancelled", "Refunded"];

export function parseUnits(value, decimals) {
  const text = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new Error(`invalid amount "${value}": use a positive decimal number, e.g. 12.5`);
  }
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > decimals) {
    throw new Error(`invalid amount "${value}": at most ${decimals} decimal places`);
  }
  const scaled = BigInt(whole) * 10n ** BigInt(decimals);
  const fractional = fraction.length === 0 ? 0n : BigInt(fraction.padEnd(decimals, "0"));
  const result = scaled + fractional;
  if (result <= 0n) throw new Error("amount must be greater than zero");
  return result;
}

export function formatUnits(value, decimals) {
  const raw = BigInt(value);
  const negative = raw < 0n;
  const absolute = negative ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = absolute / base;
  const fraction = absolute % base;
  let text = whole.toString();
  if (fraction > 0n) {
    const padded = fraction.toString().padStart(decimals, "0").replace(/0+$/, "");
    text += `.${padded}`;
  }
  return negative ? `-${text}` : text;
}

export function statusName(code) {
  return STATUS_NAMES[Number(code)] ?? `Unknown(${code})`;
}

export function isoFromUnix(seconds) {
  const value = Number(seconds);
  if (!value) return null;
  return new Date(value * 1000).toISOString();
}

/** Parse --due / --due-in into a uint64 unix timestamp (0 = no deadline). */
export function parseDue(flags, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (flags["due-in"] !== undefined || flags.dueIn !== undefined) {
    const spec = String(flags["due-in"] ?? flags.dueIn).trim();
    const match = /^(\d+)([smhdw])$/.exec(spec);
    if (!match) throw new Error(`invalid --due-in "${spec}": use e.g. 30m, 12h, 7d`);
    const unit = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 }[match[2]];
    return nowSeconds + Number(match[1]) * unit;
  }

  if (flags.due !== undefined) {
    const text = String(flags.due).trim();
    if (text === "" || text === "0" || text === "none") return 0;

    let seconds;
    if (/^\d+$/.test(text)) {
      seconds = Number(text);
    } else {
      const parsed = Date.parse(text);
      if (Number.isNaN(parsed)) {
        throw new Error(`invalid --due "${text}": use an ISO date (2026-12-31) or unix seconds`);
      }
      seconds = Math.floor(parsed / 1000);
    }
    if (seconds !== 0 && seconds <= nowSeconds) {
      throw new Error("--due must be in the future (or 0 for no deadline)");
    }
    return seconds;
  }

  return 0;
}

export function shortAddress(address) {
  if (!address) return "";
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export const bigintReplacer = (_key, value) =>
  typeof value === "bigint" ? value.toString() : value;
