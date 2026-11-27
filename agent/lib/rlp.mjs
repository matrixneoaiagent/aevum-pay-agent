// SPDX-License-Identifier: MIT
// Minimal RLP encoder (Ethereum yellow paper, appendix B).

/** @param {string} hex 0x-prefixed or bare hex. */
export function hexToBytes(hex) {
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error(`odd-length hex: ${hex}`);
  if (!/^[0-9a-fA-F]*$/.test(clean)) throw new Error(`invalid hex: ${hex}`);
  return Buffer.from(clean, "hex");
}

export function bytesToHex(bytes) {
  return "0x" + Buffer.from(bytes).toString("hex");
}

/** Minimal big-endian bytes for a non-negative integer; 0n -> empty. */
export function intToBytes(value) {
  if (typeof value === "bigint" && value < 0n) throw new Error("negative integer");
  let hex = BigInt(value).toString(16);
  if (hex === "0") return Buffer.alloc(0);
  if (hex.length % 2 !== 0) hex = "0" + hex;
  return Buffer.from(hex, "hex");
}

function lengthPrefix(length, offset) {
  if (length < 56) return Buffer.from([offset + length]);
  const lengthBytes = intToBytes(BigInt(length));
  return Buffer.concat([Buffer.from([offset + 55 + lengthBytes.length]), lengthBytes]);
}

/**
 * @param {Buffer | Uint8Array | Array} item Byte string or nested list.
 * @returns {Buffer}
 */
export function rlpEncode(item) {
  if (Array.isArray(item)) {
    const payload = Buffer.concat(item.map((entry) => rlpEncode(entry)));
    return Buffer.concat([lengthPrefix(payload.length, 0xc0), payload]);
  }
  const bytes = Buffer.from(item);
  if (bytes.length === 1 && bytes[0] < 0x80) return bytes;
  return Buffer.concat([lengthPrefix(bytes.length, 0x80), bytes]);
}

export function rlpEncodeList(items) {
  return rlpEncode(items);
}
