// SPDX-License-Identifier: MIT
// Fast, network-free tests for the agent's crypto + ABI primitives.
// Usage: node agent/test/unit.mjs

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { ContractInterface, decodeParams, encodeParams } from "../lib/abi.mjs";
import { aevumArtifact } from "../lib/aevum.mjs";
import { formatUnits, parseDue, parseUnits, statusName } from "../lib/format.mjs";
import { keccak256, keccak256Js } from "../lib/keccak.mjs";
import {
  SPEND_POLICY_ERROR,
  describeRefusal,
  evaluateSpend,
  parseSpendCap,
} from "../lib/policy.mjs";
import {
  privateKeyToAddress,
  recoverAddress,
  selfTest,
  signHash,
} from "../lib/secp256k1.mjs";
import { signLegacyTransaction } from "../lib/tx.mjs";

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}\n${error.message}`);
    process.exitCode = 1;
  }
}

const hex = (bytes) => "0x" + Buffer.from(bytes).toString("hex");
const randomDigest = () => new Uint8Array(randomBytes(32));

console.log("keccak");
test("keccak256('') matches the known vector", () => {
  assert.equal(
    hex(keccak256("")),
    "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
  );
});
test("keccak256('abc') matches the known vector", () => {
  assert.equal(
    hex(keccak256("abc")),
    "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45",
  );
});
test("pure-JS fallback matches native for 200 random lengths", () => {
  for (let i = 0; i < 200; i++) {
    const bytes = new Uint8Array(randomBytes(i));
    assert.equal(hex(keccak256Js(bytes)), hex(keccak256(bytes)), `length ${i}`);
  }
});

console.log("secp256k1");
test("built-in self test", () => assert.equal(selfTest(), true));
test("private key 1 -> 0x7e5f...5bdf", () => {
  assert.equal(privateKeyToAddress(1n), "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf");
});
test("private key 2 -> 0x2b5a...d6cf", () => {
  assert.equal(privateKeyToAddress(2n), "0x2b5ad5c4795c026514f8317c7a215e218dccd6cf");
});
test("sign -> recover 50 random keys", () => {
  for (let i = 0; i < 50; i++) {
    const key = BigInt("0x" + randomBytes(32).toString("hex"));
    if (key === 0n) continue;
    const digest = randomDigest();
    const signature = signHash(digest, key);
    assert.ok(signature.s <= (2n ** 256n - 1n) / 2n, "low-s");
    assert.equal(
      recoverAddress(digest, signature.r, signature.s, signature.recovery),
      privateKeyToAddress(key),
    );
  }
});

console.log("EIP-155 transaction encoding");
test("canonical EIP-155 example matches byte-for-byte", () => {
  const key = BigInt("0x4646464646464646464646464646464646464646464646464646464646464646");
  const signed = signLegacyTransaction(
    {
      nonce: 9n,
      gasPrice: 20n * 10n ** 9n,
      gasLimit: 21_000n,
      to: "0x3535353535353535353535353535353535353535",
      value: 10n ** 18n,
      data: "0x",
      chainId: 1,
    },
    key,
  );
  assert.equal(
    signed.raw,
    "0xf86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a76400008025a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83",
  );
});

console.log("ABI");
test("function selectors match cast", () => {
  const iface = new ContractInterface(aevumArtifact.abi);
  const selector = (name) => "0x" + Buffer.from(iface.functions.get(name).selector).toString("hex");
  assert.equal(selector("createInvoice"), "0xc337ded7");
  assert.equal(selector("payInvoice"), "0xac60a6cd");
  assert.equal(selector("getInvoice"), "0x3a23cc0a");
  assert.equal(selector("refund"), "0x278ecde1");
});
test("uint256/string/uint64 calldata round-trips", () => {
  const types = ["uint256", "string", "uint64"];
  const values = [12_500_000n, "hello world", 1_800_000_000n];
  assert.deepEqual(decodeParams(types, "0x" + encodeParams(types, values)), values);
});
test("getInvoice result decodes", () => {
  const iface = new ContractInterface(aevumArtifact.abi);
  const encoded = encodeParams(
    ["address", "address", "uint256", "uint64", "uint64", "uint64", "uint8", "string"],
    [
      "0x1111111111111111111111111111111111111111",
      "0x2222222222222222222222222222222222222222",
      12_500_000n,
      1_700_000_000n,
      0n,
      0n,
      0,
      "memo",
    ],
  );
  const { named } = iface.decode("getInvoice", "0x" + encoded);
  assert.equal(named.amount, 12_500_000n);
  assert.equal(named.status, 0n);
  assert.equal(named.memo, "memo");
});
test("custom error decodes", () => {
  const iface = new ContractInterface(aevumArtifact.abi);
  const notMerchant = [...iface.errors.entries()].find(([, item]) => item.name === "NotMerchant");
  const encodedArgs = encodeParams(["uint256", "address"], [7n, "0x3333333333333333333333333333333333333333"]);
  const decoded = iface.decodeRevert(notMerchant[0] + encodedArgs);
  assert.match(decoded, /NotMerchant\(7, 0x3333/);
});

console.log("format");
test("parseUnits / formatUnits", () => {
  assert.equal(parseUnits("12.5", 6), 12_500_000n);
  assert.equal(parseUnits("0.000001", 6), 1n);
  assert.equal(parseUnits("1000", 6), 1_000_000_000n);
  assert.equal(formatUnits(12_500_000n, 6), "12.5");
  assert.equal(formatUnits(1n, 6), "0.000001");
  assert.equal(formatUnits(1_000_000_000n, 6), "1000");
  assert.throws(() => parseUnits("1.1234567", 6));
  assert.throws(() => parseUnits("0", 6));
});
test("parseDue handles durations, ISO dates and none", () => {
  const now = 1_800_000_000;
  assert.equal(parseDue({}, now), 0);
  assert.equal(parseDue({ "due-in": "1d" }, now), now + 86_400);
  assert.equal(parseDue({ "due-in": "2h" }, now), now + 7_200);
  assert.equal(parseDue({ due: "2030-01-01T00:00:00Z" }, now), 1_893_456_000);
  assert.equal(parseDue({ due: "0" }, now), 0);
  assert.throws(() => parseDue({ due: "2001-01-01" }, now));
  assert.throws(() => parseDue({ "due-in": "7 years" }, now));
});
test("status names", () => {
  assert.equal(statusName(0), "Unpaid");
  assert.equal(statusName(3), "Refunded");
});

console.log("spend policy");
test("no cap configured means unlimited", () => {
  assert.equal(parseSpendCap(undefined, 6), null);
  assert.equal(parseSpendCap("", 6), null);
  const verdict = evaluateSpend({ amountRaw: 999_000_000n, capRaw: null, decimals: 6, symbol: "tUSD8" });
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.capped, false);
  assert.equal(verdict.cap, null);
});
test("cap parses to base units", () => {
  assert.equal(parseSpendCap("2.5", 6), 2_500_000n);
  assert.equal(parseSpendCap("0.000001", 6), 1n);
  assert.equal(parseSpendCap("10", 6), 10_000_000n);
});
test("invalid caps are rejected", () => {
  assert.throws(() => parseSpendCap("0", 6), /not a valid cap/);
  assert.throws(() => parseSpendCap("-1", 6), /not a valid cap/);
  assert.throws(() => parseSpendCap("1.1234567", 6), /not a valid cap/);
  assert.throws(() => parseSpendCap("abc", 6), /not a valid cap/);
});
test("amount below the cap is allowed", () => {
  const verdict = evaluateSpend({
    amountRaw: 1_000_000n,
    capRaw: 2_500_000n,
    decimals: 6,
    symbol: "tUSD8",
    source: "MAX_SPEND_TUSD8",
  });
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.amount, "1");
  assert.equal(verdict.cap, "2.5");
  assert.equal(verdict.remaining, "1.5");
});
test("amount equal to the cap is allowed", () => {
  const verdict = evaluateSpend({ amountRaw: 2_500_000n, capRaw: 2_500_000n, decimals: 6, symbol: "tUSD8" });
  assert.equal(verdict.allowed, true);
  assert.equal(verdict.remaining, "0");
});
test("amount above the cap is refused", () => {
  const verdict = evaluateSpend({
    amountRaw: 12_500_000n,
    capRaw: 2_500_000n,
    decimals: 6,
    symbol: "tUSD8",
  });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.amount, "12.5");
  assert.equal(verdict.cap, "2.5");
  assert.equal(verdict.remaining, "0");
});
test("refusal explains what happened and that nothing was signed", () => {
  const verdict = evaluateSpend({
    amountRaw: 12_500_000n,
    capRaw: 2_500_000n,
    decimals: 6,
    symbol: "tUSD8",
    source: "--max-amount",
  });
  const message = describeRefusal(verdict, 7);
  assert.match(message, /invoice #7/);
  assert.match(message, /12\.5 tUSD8/);
  assert.match(message, /2\.5 tUSD8 cap/);
  assert.match(message, /--max-amount/);
  assert.match(message, /Nothing was signed or broadcast/);
});
test("policy error has a stable machine-readable name", () => {
  assert.equal(SPEND_POLICY_ERROR, "SpendPolicyExceeded");
});

console.log(`\n${passed} unit checks passed.`);
