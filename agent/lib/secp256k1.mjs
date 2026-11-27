// SPDX-License-Identifier: MIT
// secp256k1 ECDSA with RFC 6979 deterministic nonces and EIP-2 low-s
// normalisation. Dependency-free: BigInt arithmetic + node:crypto HMAC.

import { createHmac, timingSafeEqual } from "node:crypto";

import { keccak256 } from "./keccak.mjs";

const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const HALF_N = N >> 1n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;
const G = { x: GX, y: GY };

export function mod(value, modulus) {
  const result = value % modulus;
  return result < 0n ? result + modulus : result;
}

function powMod(base, exponent, modulus) {
  let result = 1n;
  let b = mod(base, modulus);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

function invMod(value, modulus) {
  let t = 0n;
  let newT = 1n;
  let r = modulus;
  let newR = mod(value, modulus);
  while (newR !== 0n) {
    const quotient = r / newR;
    [t, newT] = [newT, t - quotient * newT];
    [r, newR] = [newR, r - quotient * newR];
  }
  if (r !== 1n) throw new Error("secp256k1: value is not invertible");
  return mod(t, modulus);
}

function pointDouble(point) {
  if (!point || point.y === 0n) return null;
  const slope = mod(3n * point.x * point.x * invMod(2n * point.y, P), P);
  const x = mod(slope * slope - 2n * point.x, P);
  const y = mod(slope * (point.x - x) - point.y, P);
  return { x, y };
}

function pointAdd(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.x === b.x) return a.y === b.y ? pointDouble(a) : null;
  const slope = mod((b.y - a.y) * invMod(b.x - a.x, P), P);
  const x = mod(slope * slope - a.x - b.x, P);
  const y = mod(slope * (a.x - x) - a.y, P);
  return { x, y };
}

function pointMultiply(scalar, point) {
  let result = null;
  let addend = point;
  let k = scalar;
  while (k > 0n) {
    if (k & 1n) result = pointAdd(result, addend);
    addend = pointDouble(addend);
    k >>= 1n;
  }
  return result;
}

function bigintTo32(value) {
  const hex = value.toString(16).padStart(64, "0");
  if (hex.length > 64) throw new Error("secp256k1: integer exceeds 32 bytes");
  return Buffer.from(hex, "hex");
}

function hmac(key, ...chunks) {
  const mac = createHmac("sha256", key);
  for (const chunk of chunks) mac.update(chunk);
  return mac.digest();
}

/** RFC 6979 section 3.2, HMAC-SHA256 variant. */
function deterministicNonce(privateKey, hash) {
  const x = bigintTo32(privateKey);
  const h1 = bigintTo32(mod(BigInt("0x" + Buffer.from(hash).toString("hex")), N));

  let v = Buffer.alloc(32, 0x01);
  let k = Buffer.alloc(32, 0x00);
  const zero = Buffer.from([0x00]);
  const one = Buffer.from([0x01]);

  k = hmac(k, v, zero, x, h1);
  v = hmac(k, v);
  k = hmac(k, v, one, x, h1);
  v = hmac(k, v);

  for (let attempt = 0; attempt < 1000; attempt++) {
    v = hmac(k, v);
    const candidate = BigInt("0x" + v.toString("hex"));
    if (candidate >= 1n && candidate < N) return candidate;
    k = hmac(k, v, zero);
    v = hmac(k, v);
  }
  throw new Error("secp256k1: failed to derive a nonce");
}

export function isValidPrivateKey(privateKey) {
  return typeof privateKey === "bigint" && privateKey >= 1n && privateKey < N;
}

/** @param {string} hex 32-byte private key, with or without 0x. */
export function parsePrivateKey(hex) {
  const clean = String(hex).trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new Error("invalid private key: expected 32 bytes of hex");
  }
  const value = BigInt("0x" + clean);
  if (!isValidPrivateKey(value)) throw new Error("invalid private key: out of range");
  return value;
}

export function privateKeyToPublicKey(privateKey) {
  if (!isValidPrivateKey(privateKey)) throw new Error("invalid private key");
  const point = pointMultiply(privateKey, G);
  if (!point) throw new Error("secp256k1: null public key");
  return point;
}

export function publicKeyToAddress(publicKey) {
  const uncompressed = Buffer.concat([
    bigintTo32(publicKey.x),
    bigintTo32(publicKey.y),
  ]);
  const digest = keccak256(uncompressed);
  return "0x" + Buffer.from(digest.slice(12)).toString("hex");
}

export function privateKeyToAddress(privateKey) {
  return publicKeyToAddress(privateKeyToPublicKey(privateKey));
}

/**
 * Sign a 32-byte digest.
 * @param {Uint8Array} hash
 * @param {bigint} privateKey
 * @returns {{ r: bigint, s: bigint, recovery: number, yParity: number }}
 */
export function signHash(hash, privateKey) {
  if (hash.length !== 32) throw new Error("signHash: expected a 32-byte digest");
  if (!isValidPrivateKey(privateKey)) throw new Error("signHash: invalid private key");

  const digestInt = BigInt("0x" + Buffer.from(hash).toString("hex"));

  for (let attempt = 0; attempt < 32; attempt++) {
    // Extremely unlikely retries use an extra HMAC round via a counter salt.
    const salt = attempt === 0 ? hash : keccak256(Buffer.concat([hash, Buffer.from([attempt])]));
    const nonce = deterministicNonce(privateKey, salt);
    const point = pointMultiply(nonce, G);
    if (!point) continue;

    const r = mod(point.x, N);
    if (r === 0n) continue;

    let s = mod(invMod(nonce, N) * (digestInt + r * privateKey), N);
    if (s === 0n) continue;

    let recovery = Number(point.y & 1n) | (point.x >= N ? 2 : 0);
    if (s > HALF_N) {
      s = N - s;
      recovery ^= 1;
    }
    return { r, s, recovery, yParity: recovery & 1 };
  }
  throw new Error("secp256k1: signing failed");
}

/** Recover the signer address. Used by the self-test and by callers that want
 *  to verify a signature before broadcasting. */
export function recoverAddress(hash, r, s, recovery) {
  if (r <= 0n || r >= N || s <= 0n || s >= N) throw new Error("invalid signature values");
  if (recovery !== 0 && recovery !== 1 && recovery !== 2 && recovery !== 3) {
    throw new Error("invalid recovery id");
  }
  const x = recovery >= 2 ? r + N : r;
  if (x >= P) throw new Error("invalid signature: x out of field");

  const alpha = mod(x * x * x + 7n, P);
  let y = powMod(alpha, (P + 1n) / 4n, P);
  if ((y * y) % P !== alpha) throw new Error("invalid signature: x is not on the curve");
  if (Number(y & 1n) !== (recovery & 1)) y = P - y;
  const R = { x, y };

  const digestInt = mod(BigInt("0x" + Buffer.from(hash).toString("hex")), N);
  const rInverse = invMod(r, N);
  const publicKey = pointAdd(
    pointMultiply(mod(s * rInverse, N), R),
    pointMultiply(mod(-digestInt * rInverse, N), G),
  );
  return publicKeyToAddress(publicKey);
}

/** Deterministic vector check; returns true when the implementation is sound. */
export function selfTest() {
  const one = privateKeyToAddress(1n);
  const two = privateKeyToAddress(2n);
  const expectedOne = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
  const expectedTwo = "0x2b5ad5c4795c026514f8317c7a215e218dccd6cf";
  if (one !== expectedOne || two !== expectedTwo) return false;

  const hash = keccak256("aevum-pay-agent self test");
  const signature = signHash(hash, 123456789n);
  return recoverAddress(hash, signature.r, signature.s, signature.recovery) === privateKeyToAddress(123456789n);
}

export const curve = { P, N, G };
export { timingSafeEqual };
