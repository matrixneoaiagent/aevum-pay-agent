// SPDX-License-Identifier: MIT
// Tiny Solidity ABI codec covering the types AevumPay uses.

import { keccak256 } from "./keccak.mjs";

const WORD = 64; // hex chars in a 32-byte word

function strip0x(value) {
  return value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
}

function assertHex(value, label) {
  if (!/^[0-9a-fA-F]*$/.test(value) || value.length % 2 !== 0) {
    throw new Error(`${label}: invalid hex`);
  }
}

function uintWord(value, bits = 256) {
  const big = BigInt(value);
  if (big < 0n) throw new Error("ABI: negative uint");
  if (big >= 1n << BigInt(bits)) throw new Error(`ABI: uint${bits} overflow`);
  return big.toString(16).padStart(WORD, "0");
}

function addressWord(value) {
  const clean = strip0x(String(value));
  if (!/^[0-9a-fA-F]{40}$/.test(clean)) throw new Error(`ABI: invalid address ${value}`);
  return clean.toLowerCase().padStart(WORD, "0");
}

function bytesWord(value) {
  const clean = strip0x(String(value));
  assertHex(clean, "ABI bytes");
  return clean.padEnd(WORD, "0");
}

function padRight(hex) {
  const remainder = hex.length % WORD;
  return remainder === 0 ? hex : hex + "0".repeat(WORD - remainder);
}

function encodeStatic(type, value) {
  if (type === "address") return addressWord(value);
  if (type === "bool") return uintWord(value ? 1n : 0n, 8);
  if (type === "string" || type === "bytes") throw new Error(`ABI: ${type} is dynamic`);
  if (type.startsWith("uint")) {
    return uintWord(value, Number(type.slice(4)) || 256);
  }
  if (type.startsWith("int")) {
    const bits = Number(type.slice(3)) || 256;
    let big = BigInt(value);
    const limit = 1n << BigInt(bits - 1);
    if (big < -limit || big >= limit) throw new Error(`ABI: int${bits} overflow`);
    if (big < 0n) big += 1n << BigInt(bits);
    return big.toString(16).padStart(WORD, "0");
  }
  if (type.startsWith("bytes")) {
    const size = Number(type.slice(5));
    const clean = strip0x(String(value));
    assertHex(clean, "ABI bytesN");
    if (clean.length > size * 2) throw new Error(`ABI: bytes${size} overflow`);
    return clean.padEnd(WORD, "0");
  }
  throw new Error(`ABI: unsupported type ${type}`);
}

export function isDynamicType(type) {
  return type === "string" || type === "bytes";
}

/**
 * @param {string[]} types
 * @param {unknown[]} values
 * @returns {string} hex without 0x
 */
export function encodeParams(types, values) {
  if (types.length !== values.length) throw new Error("ABI: argument count mismatch");

  const heads = [];
  const tails = [];
  let tailOffset = types.length * 32;

  for (let index = 0; index < types.length; index++) {
    const type = types[index];
    const value = values[index];

    if (isDynamicType(type)) {
      const bytes =
        type === "string" ? Buffer.from(String(value), "utf8") : Buffer.from(strip0x(String(value)), "hex");
      const body = bytes.length === 0 ? "" : padRight(bytes.toString("hex"));
      heads.push(uintWord(BigInt(tailOffset)));
      tails.push(uintWord(BigInt(bytes.length)) + body);
      tailOffset += 32 + body.length / 2;
    } else {
      heads.push(encodeStatic(type, value));
    }
  }

  return heads.join("") + tails.join("");
}

function wordAt(body, index) {
  const start = index * WORD;
  const word = body.slice(start, start + WORD);
  if (word.length !== WORD) throw new Error("ABI: truncated payload");
  return word;
}

function decodeStatic(type, word) {
  if (type === "address") return "0x" + word.slice(24);
  if (type === "bool") return BigInt("0x" + word) !== 0n;
  if (type.startsWith("uint")) return BigInt("0x" + word);
  if (type.startsWith("int")) {
    const bits = Number(type.slice(3)) || 256;
    let value = BigInt("0x" + word);
    if (value >= 1n << BigInt(bits - 1)) value -= 1n << BigInt(bits);
    return value;
  }
  if (type.startsWith("bytes")) {
    const size = Number(type.slice(5));
    return "0x" + word.slice(0, size * 2);
  }
  throw new Error(`ABI: unsupported type ${type}`);
}

/**
 * @param {string[]} types
 * @param {string} data 0x-prefixed or bare hex
 */
export function decodeParams(types, data) {
  const body = strip0x(String(data));
  assertHex(body, "ABI decode");

  return types.map((type, index) => {
    if (isDynamicType(type)) {
      const offset = Number(BigInt("0x" + wordAt(body, index)));
      const lengthWord = body.slice(offset * 2, offset * 2 + WORD);
      if (lengthWord.length !== WORD) throw new Error("ABI: bad dynamic offset");
      const length = Number(BigInt("0x" + lengthWord));
      const payload = body.slice(offset * 2 + WORD, offset * 2 + WORD + length * 2);
      if (payload.length !== length * 2) throw new Error("ABI: truncated dynamic payload");
      return type === "string"
        ? Buffer.from(payload, "hex").toString("utf8")
        : "0x" + payload;
    }
    return decodeStatic(type, wordAt(body, index));
  });
}

function signatureOf(item) {
  return `${item.name}(${(item.inputs ?? []).map((input) => input.type).join(",")})`;
}

export class ContractInterface {
  constructor(abi) {
    this.functions = new Map();
    this.errors = new Map();
    this.events = new Map();
    this.rawAbi = abi;

    for (const item of abi) {
      if (item.type === "function") {
        const signature = signatureOf(item);
        this.functions.set(item.name, {
          ...item,
          signature,
          selector: keccak256(signature).slice(0, 4),
        });
      } else if (item.type === "error") {
        const signature = signatureOf(item);
        this.errors.set("0x" + Buffer.from(keccak256(signature).slice(0, 4)).toString("hex"), {
          ...item,
          signature,
        });
      } else if (item.type === "event") {
        const signature = signatureOf(item);
        this.events.set(item.name, {
          ...item,
          signature,
          topic: "0x" + Buffer.from(keccak256(signature)).toString("hex"),
        });
      }
    }
  }

  encode(name, args = []) {
    const fn = this.functions.get(name);
    if (!fn) throw new Error(`ABI: unknown function ${name}`);
    const selector = Buffer.from(fn.selector).toString("hex");
    return "0x" + selector + encodeParams(fn.inputs.map((input) => input.type), args);
  }

  decode(name, data) {
    const fn = this.functions.get(name);
    if (!fn) throw new Error(`ABI: unknown function ${name}`);
    const values = decodeParams(
      (fn.outputs ?? []).map((output) => output.type),
      data,
    );
    const named = {};
    (fn.outputs ?? []).forEach((output, index) => {
      named[output.name || `field${index}`] = values[index];
    });
    return { values, named };
  }

  /** Decode a revert payload into a readable message. */
  decodeRevert(data) {
    if (!data || typeof data !== "string" || data === "0x") return null;
    const body = strip0x(data);
    const selector = body.slice(0, 8);

    if (selector === "08c379a0") {
      try {
        const [message] = decodeParams(["string"], "0x" + body.slice(8));
        return `reverted: ${message}`;
      } catch {
        return "reverted with Error(string)";
      }
    }
    if (selector === "4e487b71") {
      try {
        const [code] = decodeParams(["uint256"], "0x" + body.slice(8));
        return `panic(0x${code.toString(16)})`;
      } catch {
        return "panic";
      }
    }

    const custom = this.errors.get("0x" + selector);
    if (custom) {
      try {
        const args = decodeParams(
          custom.inputs.map((input) => input.type),
          "0x" + body.slice(8),
        );
        const rendered = args
          .map((arg) => (typeof arg === "bigint" ? arg.toString() : String(arg)))
          .join(", ");
        return `${custom.name}(${rendered})`;
      } catch {
        return custom.name;
      }
    }
    return `unknown revert 0x${selector}`;
  }
}
