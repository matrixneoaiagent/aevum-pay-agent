// SPDX-License-Identifier: MIT
// Keccak-256 with a native fast path and a dependency-free fallback.
//
// Node's OpenSSL exposes "keccak-256" on most builds. When it does not (older
// LibreSSL, stripped builds), the pure-JS Keccak-f[1600] permutation below is
// used instead, so the agent keeps working with zero npm packages.

import { createHash } from "node:crypto";

const MASK = (1n << 64n) - 1n;

const ROUND_CONSTANTS = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

// Rotation offsets and pi-lane order for the rho/pi steps.
const ROTATIONS = [
  1n, 3n, 6n, 10n, 15n, 21n, 28n, 36n, 45n, 55n, 2n, 14n,
  27n, 41n, 56n, 8n, 25n, 43n, 62n, 18n, 39n, 61n, 20n, 44n,
];
const PI_LANES = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
  15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
];

function rotl(value, shift) {
  return ((value << shift) | (value >> (64n - shift))) & MASK;
}

function keccakF(state) {
  const column = new Array(5);

  for (let round = 0; round < 24; round++) {
    // theta
    for (let x = 0; x < 5; x++) {
      column[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    for (let x = 0; x < 5; x++) {
      const d = column[(x + 4) % 5] ^ rotl(column[(x + 1) % 5], 1n);
      for (let y = 0; y < 25; y += 5) state[y + x] ^= d;
    }

    // rho + pi
    let carried = state[1];
    for (let i = 0; i < 24; i++) {
      const lane = PI_LANES[i];
      const previous = state[lane];
      state[lane] = rotl(carried, ROTATIONS[i]);
      carried = previous;
    }

    // chi
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) column[x] = state[y + x];
      for (let x = 0; x < 5; x++) {
        state[y + x] = column[x] ^ (~column[(x + 1) % 5] & MASK & column[(x + 2) % 5]);
      }
    }

    // iota
    state[0] ^= ROUND_CONSTANTS[round];
  }
}

function keccak256Js(bytes) {
  const rate = 136;
  const padding = rate - (bytes.length % rate);
  const padded = new Uint8Array(bytes.length + padding);
  padded.set(bytes);
  padded[bytes.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;

  const state = new Array(25).fill(0n);

  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let lane = 0; lane < rate / 8; lane++) {
      let value = 0n;
      for (let byte = 7; byte >= 0; byte--) {
        value = (value << 8n) | BigInt(padded[offset + lane * 8 + byte]);
      }
      state[lane] ^= value;
    }
    keccakF(state);
  }

  const out = new Uint8Array(32);
  for (let lane = 0; lane < 4; lane++) {
    let value = state[lane];
    for (let byte = 0; byte < 8; byte++) {
      out[lane * 8 + byte] = Number(value & 0xffn);
      value >>= 8n;
    }
  }
  return out;
}

let nativeHash = null;
for (const algorithm of ["keccak-256", "keccak256"]) {
  try {
    createHash(algorithm).update("").digest();
    nativeHash = algorithm;
    break;
  } catch {
    // try the next name
  }
}

/**
 * @param {Uint8Array | string} input UTF-8 string or raw bytes.
 * @returns {Uint8Array} 32-byte digest.
 */
export function keccak256(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  if (nativeHash) return new Uint8Array(createHash(nativeHash).update(bytes).digest());
  return keccak256Js(bytes);
}

/** @returns {string} 0x-prefixed lowercase hex digest. */
export function keccak256Hex(input) {
  return "0x" + Buffer.from(keccak256(input)).toString("hex");
}

export const keccakBackend = nativeHash ? `native:${nativeHash}` : "js:keccak-f1600";
export { keccak256Js };
