# Aevum Pay Agent

**Invoices that settle at the speed of software.**

An invoice and settlement primitive for **tUSD8** on the **Aevum testnet** (QDay, chain `44005`):
one verified contract, a web UI for humans, and a zero-dependency CLI for agents.

<sub>`Aevum Builder Challenge #1` · [DoraHacks build 52170](https://dorahacks.io/build/52170) · MIT · testnet only</sub>

<sub>41 Foundry tests · 23 agent checks · 34 CLI e2e · 11 browser e2e · 14/14 live deployment checks</sub>

---

## What you see in 30 seconds

1. **The live app** — <https://matrixneoaiagent.github.io/aevum-pay-agent/?invoice=9> reads invoice **#9** straight from chain 44005: **0.25 tUSD8**, memo `Agent invoice — live demo`, status **Refunded**. No wallet needed to read.
2. **The demo (70 s)** — a real create → approve → pay → refund cycle with the tx hashes on screen: <https://matrixneoaiagent.github.io/aevum-pay-agent/demo.mp4>
3. **The contract** — [`0xd317…9770`](https://explorer-test.qday.info/address/0xd317fa61f125d3dfb67ab40e86d17c0b6a869770) is source-verified on Blockscout: 4,010 bytes, runtime hash `0x7e08…78cc`, matching this repo byte for byte.
4. **The agent** — `AEVUM_PAY_ADDRESS=0xd317fa61f125d3dfb67ab40e86d17c0b6a869770 node agent/pay-agent.mjs status --id 9` prints one JSON receipt; `pay` refuses any invoice above `MAX_SPEND_TUSD8` *before* it signs.
5. **The proof** — `node scripts/check-deployment.mjs` re-checks 14 facts about the live deployment, keylessly, in about five seconds.

![Aevum Pay web UI showing invoice #9 on Aevum testnet: 0.25 tUSD8, status Refunded, merchant and payer addresses, and the live tUSD8 balance in the header.](docs/screenshot.png)

---

## The problem

Stablecoin payments are fast, but the *invoice* around them is not. A merchant still sends a PDF or a
chat message, the payer copies an address, and the receipt is a screenshot. Software agents make this
worse: an agent can move money, but it has no on-chain object that says **who is owed what, for what,
by when, and what happens if it is wrong**.

Aevum Pay turns the invoice itself into a contract object:

- **Merchant** creates an invoice with an amount, an on-chain memo and an optional deadline.
- **Payer** settles it with an ERC-20 `transferFrom` — the funds are held by the contract, not a custodian.
- **Merchant** can cancel an unpaid invoice or refund a paid one, in full, to the recorded payer.
- **Nobody else** can do any of those things, and no admin key can rewrite an invoice after the fact.

The same contract is driven by two clients: a single-page UI for humans and a JSON CLI for agents and
cron jobs. Both produce the same events, so an indexer sees one history.

---

## Hackathon requirements → where they are met

The submission page asks for a delivery package. This is the mapping:

| Requirement (hackathon page) | Where it is met |
| --- | --- |
| Public GitHub repo, clean readable code | This repository, MIT licensed, small readable history; nothing generated except the vendored `forge-std`, the demo video and one screenshot. |
| Evidence of Aevum/QDay integration | `AevumPay` deployed on chain `44005`, settles the QDay `tUSD8` token `0x4565…3483`, nine invoices created, all transactions public on Blockscout. |
| Live deployment or functional prototype | Hosted UI (GitHub Pages) + live testnet contract + a local one-command path (`make web`). No Docker needed. |
| Video pitch & demo | 70-second recording of the real flow; the 3–5 minute live-call script is in [Demo script](#demo-script-7590-seconds). |
| Project documentation: problem, architecture, workflows, tech stack | This README: problem above, architecture below, contract reference, agent reference, limitations. |
| No malicious code | No proxy, no owner, no delegatecall, no external calls except `transfer`/`transferFrom` on the immutable token, no telemetry in the UI or CLI. |
| All code built during the build window | Every original commit is dated **2026-11-27**, inside 16 Nov – 11 Dec. See [What existed before this hackathon](#what-existed-before-this-hackathon). |
| Testnet only, test tokens | Chain `44005` only; tUSD8 comes from the QDay faucet. No mainnet deployment, no real funds. |

---

## Judge verification

Five commands, no private key, no mainnet. Expected output is shown as a comment.

```bash
git clone https://github.com/matrixneoaiagent/aevum-pay-agent
cd aevum-pay-agent

# 1. Contract suite — 41 tests, offline, no RPC
cd contracts && forge test -vv | tail -3
#   Suite result: ok. 41 passed; 0 failed; 0 skipped
cd ..

# 2. Agent primitives — 23 checks, offline (keccak, secp256k1, ABI, RFC-6979, policy)
node agent/test/unit.mjs
#   23 unit checks passed.

# 3. Live deployment — 14 checks, read-only, no key
node scripts/check-deployment.mjs
#   14/14 checks passed (9 contract functions).
#   The live deployment matches this repository.

# 4. CLI end-to-end — deploys the real bytecode to anvil and drives the CLI (34 checks)
node agent/test/e2e-local.mjs
#   All 34 end-to-end checks passed.

# 5. Browser end-to-end — anvil + headless Chromium (11 checks)
node web/test/e2e.mjs
#   All 11 browser checks passed.
```

`make test-all` runs all five in order. The e2e suites deploy the real bytecode to a local anvil chain
and use a freshly generated key that is never printed or persisted; they are not mocks.

If `forge` is missing: `curl -L https://foundry.paradigm.xyz | bash && foundryup`.
On NixOS, `nix shell nixpkgs#foundry -c make test` works without installing anything globally.

### Spot-check the live chain with `cast`

```bash
RPC=https://rpc-test.qday.info
C=0xd317fa61f125d3dfb67ab40e86d17c0b6a869770

cast call $C "invoiceCount()(uint256)" --rpc-url $RPC
# 9

cast call $C "getInvoice(uint256)(address,address,uint256,uint64,uint64,uint64,uint8,string)" 9 --rpc-url $RPC
# 0x83AC14cE92A533C0e20136CeCC109D8b1504Ee21
# 0x83AC14cE92A533C0e20136CeCC109D8b1504Ee21
# 250000 [2.5e5]
# 1795801504 [1.795e9]
# 0
# 1795801524 [1.795e9]
# 3
# "Agent invoice — live demo"
```

`3` is `Refunded`. The contract currently holds **0.7 tUSD8** — exactly the sum of the three invoices
that are `Paid` and not yet refunded (0.25 + 0.20 + 0.25). `scripts/check-deployment.mjs` asserts that
invariant on every run, which is also a check that one invoice cannot spend another's funds.

### Read-only CLI check with no key

```bash
AEVUM_PAY_ADDRESS=0xd317fa61f125d3dfb67ab40e86d17c0b6a869770 \
  node agent/pay-agent.mjs status --id 9
# {"ok": true, "action": "status", ..., "invoice": {"id": "9", "status": "Refunded", ...}}
```

---

## Safety: what it can and cannot do

### On-chain authority

| Action | Who may do it | Rule enforced by the contract |
| --- | --- | --- |
| `createInvoice` | anyone | `amount > 0`, memo ≤ 512 bytes, `dueAt` is 0 or in the future |
| `payInvoice` | anyone | status `Unpaid`, not expired, caller has tUSD8 + allowance |
| `cancelInvoice` | **merchant only** | status `Unpaid` |
| `refund` | **merchant only** | status `Paid`; full amount to the recorded payer |
| Move funds any other way | **nobody** | no owner, no sweep, no withdraw, no proxy, no delegatecall |
| Change the token | **nobody** | `token` is `immutable`; set once in the constructor |
| Pause / freeze / blacklist | **nobody in this contract** | no such function (the *token* has its own pause/blacklist — see limitations) |
| Upgrade the rules | **nobody** | not a proxy; the bytecode is fixed |
| Take a fee | **nobody** | no fee switch; the contract never keeps a cut |
| Accept ETH | **nobody** | no `receive`/`fallback`; accidental ETH transfers revert |

### What the agent can and cannot do

| Agent action | Allowed | Guard |
| --- | --- | --- |
| Create an invoice for its own address | yes | `createInvoice` |
| Pay an invoice | yes, up to the cap | `MAX_SPEND_TUSD8` / `--max-amount`, checked **before** approval, signature or broadcast |
| Pay above the cap | **no** | exits non-zero with `"type": "policy"`, no transaction, funds untouched |
| Cancel or refund someone else's invoice | **no** | contract reverts `NotMerchant` |
| Refund to a different address | **no** | the contract pays the recorded payer only |
| Spend another invoice's escrow | **no** | refunds transfer exactly the invoice amount; no sweep exists |
| Change contract rules or fees | **no** | no admin surface exists |
| Sign on the wrong chain | **no** | reads `eth_chainId` and refuses to sign on a mismatch |
| Broadcast a transaction that would revert | no (default) | every write is simulated with `eth_call` first; `--dry-run` stops there |

**Blast radius.** The agent key is a hot testnet key. If it leaks, an attacker can spend that wallet's
tUSD8 up to the configured per-payment cap, and can create/cancel/refund invoices *that it owns*. It
cannot touch another merchant's invoices, cannot upgrade the contract, and cannot move escrow that
belongs to other invoices. In production the same pattern extends to a scoped session key with an
allowance and an expiry, which is on the roadmap.

---

## What existed before this hackathon

Full disclosure, because the rules require all code to be built during the build window.

| Component | Origin | Notes |
| --- | --- | --- |
| `contracts/src/AevumPay.sol` | Written for this challenge, 27 Nov 2026 | Original. No template, no copied contract. |
| `contracts/src/libraries/SafeERC20.sol`, `interfaces/IERC20.sol` | Written for this challenge | Minimal original reimplementation of the well-known SafeERC20 pattern; not copied from OpenZeppelin. |
| `contracts/test/*` (41 tests, 3 mocks) | Written for this challenge | Includes the reentrancy and false-return token mocks. |
| `web/` (UI, hand-written HTML/CSS/JS) | Written for this challenge | No framework, no starter UI, no component library. |
| `agent/` (CLI + crypto/ABI/RLP/secp256k1) | Written for this challenge from public specifications (EIP-155, EIP-191, RFC 6979, Ethereum ABI) | Zero npm dependencies. |
| `deploy/`, `demo/`, `scripts/` | Written for this challenge | Recording harness and keyless deployment checker. |
| `contracts/lib/forge-std` | Vendored upstream dependency | MIT / Apache-2.0, by Foundry. Not our work. |
| `viem 2.58.8` | Upstream library, loaded from esm.sh at runtime | MIT. A vendored copy exists **only** for deterministic demo recording; the app code is unchanged. |
| QDay starter kit / docs | Used as a network reference only (chain id, token address, gas notes) | No starter-kit code was copied into this repo. |
| Demo video | Recorded 27 Nov 2026 on the live testnet | Real transactions; no mockups. |

The five original commits are dated **2026-11-27** (`671e420` → `ddfeadd`), inside the 16 Nov – 11 Dec
build window. Nothing in this repository predates the hackathon. The contract was deployed once, on
testnet, and has never been upgraded. This is not a rebrand of another hackathon entry.

---

## Architecture

```
                     ┌──────────────────────────────────────────┐
   human  ──────────▶│  web/  ·  single-page UI, no build step  │
                     │  viem (esm.sh) · injected wallet         │
                     │  merchant console · payer console        │
                     └───────────────────┬──────────────────────┘
                                         │ EIP-1193 + JSON-RPC
                     ┌───────────────────▼──────────────────────┐
   agent  ──────────▶│  agent/pay-agent.mjs                     │
   (cron, worker,    │  zero dependencies: keccak (native/JS),   │
    another agent)   │  ABI, RLP, RFC-6979 secp256k1, EIP-155    │
                     │  spend policy · stdout = one JSON receipt │
                     └───────────────────┬──────────────────────┘
                                         │
                     ┌───────────────────▼──────────────────────┐
                     │  Aevum testnet RPC  ·  chain id 44005     │
                     └───────────────────┬──────────────────────┘
                                         │
                     ┌───────────────────▼──────────────────────┐
                     │  AevumPay.sol                             │
                     │  · invoice storage + status machine       │
                     │  · CEI + reentrancy lock                  │
                     │  · vendored SafeERC20                     │
                     │  · no owner · no proxy · no fee switch    │
                     └───────────────────┬──────────────────────┘
                                         │ transfer / transferFrom
                     ┌───────────────────▼──────────────────────┐
                     │  tUSD8 ERC-20 · 6 decimals                │
                     │  0x4565…3483                              │
                     └──────────────────────────────────────────┘
```

**Invoice state machine**

```
                 payInvoice                 refund
   Unpaid ────────────────────▶ Paid ────────────────────▶ Refunded
      │
      │ cancelInvoice (merchant, while unpaid)
      ▼
  Cancelled
```

Expired invoices (`dueAt != 0 && now > dueAt`) cannot be paid, but the merchant can still cancel them.

**Why two clients?** An invoice is an API object as much as it is a document. The web UI proves a human
can use it; the CLI proves software can. Both speak to the same immutable contract and emit the same
events.

---

## Repository layout

```
.
├── contracts/                  Foundry project (solc 0.8.24, Paris EVM)
│   ├── src/
│   │   ├── AevumPay.sol        the invoice contract
│   │   ├── interfaces/IERC20.sol
│   │   └── libraries/SafeERC20.sol
│   ├── test/
│   │   ├── AevumPay.t.sol      41 tests (unit, revert, event, reentrancy, fuzz)
│   │   └── mocks/              MockERC20, ReentrantERC20, FalseReturnERC20
│   ├── lib/forge-std/          vendored (no git submodules, builds offline)
│   └── foundry.toml
├── deploy/
│   ├── Deploy.s.sol            Foundry deploy script (TUSD8_ADDRESS, PRIVATE_KEY)
│   ├── deploy.sh               deploy + read address from the broadcast artifact
│   ├── demo.sh                 create → pay → status on testnet
│   └── set-address.sh          writes the address into web/config.js + agent/.env
├── web/
│   ├── index.html              single page
│   ├── styles.css              hand-written, responsive, no framework
│   ├── app.js                  wallet, contract calls, rendering
│   ├── abi.js                  generated from the Foundry artifact
│   ├── config.js               live deployment address
│   └── test/e2e.mjs            browser end-to-end (needs Chromium)
├── docs/                       GitHub Pages copy of web/ + demo.mp4 + screenshot
├── demo/
│   ├── signer-bridge.mjs       localhost-only EIP-1193 signer for recording
│   ├── inject-provider.js      window.ethereum for the recorded page
│   ├── record-demo.mjs         60–90 s recording harness
│   └── README.md               testnet-only usage and security notes
├── agent/
│   ├── pay-agent.mjs           CLI entry point
│   ├── lib/                    keccak, rlp, secp256k1, abi, rpc, tx, policy, aevum
│   ├── test/unit.mjs           23 fast checks incl. the EIP-155 vector and spend policy
│   └── test/e2e-local.mjs      anvil + CLI end-to-end (34 checks)
├── scripts/
│   ├── export-abi.mjs          regenerates web/abi.js + agent/abi.json
│   └── check-deployment.mjs    keyless verification of the live deployment
├── Makefile
└── LICENSE                     MIT
```

---

## Deployed addresses

| Item | Address | Explorer |
| --- | --- | --- |
| **AevumPay** (verified) | `0xd317fa61f125d3dfb67ab40e86d17c0b6a869770` | <https://explorer-test.qday.info/address/0xd317fa61f125d3dfb67ab40e86d17c0b6a869770> |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` | <https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483> |

- Deployer / demo account: `0x83AC14cE92A533C0e20136CeCC109D8b1504Ee21` (testnet only).
- Deploy transaction: [`0xe75845…4c67`](https://explorer-test.qday.info/tx/0xe7584506a593fbd702a9314d018ce4e5064add9a0be05659a3d9d2a6bdcb4c67), block 4,276,437, status **ok**.
- Source verified on Blockscout: solc `0.8.24+commit.e11b9ed9`, EVM `paris`, optimizer **on, 200 runs**.

### Demo transactions (all `ok` on Blockscout)

Invoice **#9** — the flow in the video (0.25 tUSD8):

| Step | Transaction | Block | Explorer |
| --- | --- | --- | --- |
| Create | `0xf297b7b976b10349ce395d73ab9787d889172df24ed33d7eedb96537a5baf7ba` | 4,277,671 | [`/tx/0xf297…f7ba`](https://explorer-test.qday.info/tx/0xf297b7b976b10349ce395d73ab9787d889172df24ed33d7eedb96537a5baf7ba) |
| Approve 0.25 | `0x9e9853824524e0713d73b7b821cc2b1650338845b2d6e2005adfedb93d2909bd` | 4,277,684 | [`/tx/0x9e98…09bd`](https://explorer-test.qday.info/tx/0x9e9853824524e0713d73b7b821cc2b1650338845b2d6e2005adfedb93d2909bd) |
| Pay | `0xc5a155de6fa207239157a8197eb0b86f8847185aa4122dfe5a4294a688471e9e` | 4,277,691 | [`/tx/0xc5a1…1e9e`](https://explorer-test.qday.info/tx/0xc5a155de6fa207239157a8197eb0b86f8847185aa4122dfe5a4294a688471e9e) |
| Refund | `0x5431b527b6a65de917a9f86a342b20b9564efbc98084be59f04a02ca542929ba` | 4,277,706 | [`/tx/0x5431…29ba`](https://explorer-test.qday.info/tx/0x5431b527b6a65de917a9f86a342b20b9564efbc98084be59f04a02ca542929ba) |

Invoice **#1** — the first end-to-end run (0.5 tUSD8, expired deadline):

| Step | Transaction | Block |
| --- | --- | --- |
| Create | `0x9199257b9f746109b758090ce63973591c950297261df1c649b8c5c35b07a857` | 4,276,490 |
| Approve 0.5 | `0x75544a684defc0c3f6db2dfec4fddf52f2ad0684e12cf1ac1714bd8de7befb10` | 4,276,495 |
| Pay | `0x13cb35b0998b576e5a5103fa7e52a597ddb43eb6d56ada86a82b1811e2b56353` | 4,276,498 |
| Refund | `0xd2e279a890e387b04d005433c56adcab8c66f715b38f3e8e057fcb59f8cbb351` | 4,276,504 |

Verified before writing the contract: `eth_chainId` → `0xabe5` = 44005, `tUSD8.name()` → `tUSD8`,
`tUSD8.decimals()` → 6, EIP-1559 live, ~1 s blocks.

---

## Quickstart

### Prerequisites

- [Foundry](https://book.getfoundry.sh/getting-started/installation) (`forge`, `cast`, `anvil`).
  Verified with forge `1.7.1` and solc `0.8.24`.
- Node.js **20+** (the agent uses `fetch`, `node:crypto`, and native keccak when available).
- Python 3 for the static web server (any static file server works).

```bash
git clone https://github.com/matrixneoaiagent/aevum-pay-agent aevum-pay && cd aevum-pay

cd contracts && forge test -vv    # 41 tests
cd ..

node agent/test/unit.mjs          # 23 checks
node scripts/check-deployment.mjs # 14 live checks, no key
```

Or use the Makefile: `make test`, `make agent-test`, `make check-deploy`, `make e2e`, `make test-all`.

> **NixOS note:** generic Foundry binaries are dynamically linked and will not run directly.
> Install Foundry through Nix (`nix shell nixpkgs#foundry -c forge test -vv`) or use the
> provided `./.tools/bin` shim if present. The Makefile prepends `./.tools/bin` to `PATH`.

---

## Deploy

Use a **dedicated testnet-only key**. Fund it with testnet tQDAY for gas; the contract itself
needs no deposit.

```bash
cp deploy/.env.example deploy/.env
$EDITOR deploy/.env          # PRIVATE_KEY=0x...  (testnet only)

./deploy/deploy.sh
```

`deploy.sh`:

1. loads `deploy/.env` (never echoes the key),
2. refuses to run without `PRIVATE_KEY`,
3. simulates, broadcasts, and reads the deployed address from
   `contracts/broadcast/Deploy.s.sol/44005/run-latest.json`,
4. prints the explorer link and the exact next command.

The script enforces `EXPECTED_CHAIN_ID=44005` before broadcasting, so a misconfigured RPC cannot
silently deploy to another network. Set `EXPECTED_CHAIN_ID=0` only for a deliberate local run.

Optional source verification (Blockscout):

```bash
VERIFY=1 ./deploy/deploy.sh
```

### Funding the deployer (testnet only)

Faucets on chain 44005 are human-gated; there is no headless claim path. The practical options:

| Faucet | Gives | Notes |
| --- | --- | --- |
| [QDay Discord](https://discord.gg/bYPhjmrSfK): join, `#verify`, `/faucet <address>` | **1 tQDAY + 5 tUSD8** | Once per Discord account and address; best path for the demo |
| <https://faucet.qday.info> | 5 tQDAY | Cloudflare Turnstile challenge |
| Trellis email faucet (same site) | 1 tUSD8 / 24 h | Requires a Trellis wallet account |

5 tUSD8 is enough: the demo invoice is **2.5 tUSD8** and a refund returns it. Deployment costs
well under 0.01 tQDAY at ~1 gwei. If your only funded address holds 1 tUSD8, use
`DEMO_AMOUNT=0.5 ./deploy/demo.sh` and enter `0.5` in the web form.

Then wire the address into both clients:

```bash
./deploy/set-address.sh 0x<deployed-address>
```

This edits exactly one line in `web/config.js` and one line in `agent/.env`. It never writes a
key. Without this step the UI shows a "contract not configured" banner and the CLI errors with
an actionable hint.

### Deploying without a key (local only)

`Deploy.s.sol` also supports Foundry's unlocked mode for anvil:

```bash
anvil --chain-id 31337
# deploy MockERC20 first, then:
cd contracts
TUSD8_ADDRESS=0x<token> EXPECTED_CHAIN_ID=31337 \
  forge script ../deploy/Deploy.s.sol:DeployAevumPay \
  --rpc-url http://127.0.0.1:8545 --unlocked \
  --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --broadcast
```

Never use unlocked mode on a public network.

---

## Web UI

```bash
make web
# Serving web/ on http://localhost:8080
```

Open `http://localhost:8080`. No build step, no npm install. viem is pinned to
`viem@2.58.8` on esm.sh; everything else is local.

**Wallet and network**

- "Connect wallet" calls `eth_requestAccounts` through the injected provider.
- If the wallet is on another chain, a red "Wrong network" pill appears with a
  **Switch network** button. It calls `wallet_switchEthereumChain` with `0xABE5` and falls back
  to `wallet_addEthereumChain` with the Aevum RPC and explorer (error `4902`).
- If no wallet is installed, the page stays usable in **read-only mode**: invoice lookups work
  over the public RPC; write buttons explain what is missing instead of failing silently.
- Responsive down to 390 px; the layout was checked at mobile, tablet and desktop widths with
  no horizontal overflow and no console errors.

**Merchant flow**

1. Enter an amount in tUSD8 (6 decimals), an optional memo (≤512 bytes) and an optional due date.
2. "Create invoice" simulates, sends, waits for the receipt, decodes the `InvoiceCreated` event
   and shows the new invoice id plus a transaction link.
3. "My invoices" scans `invoiceCount` backwards (newest 100), filters by the connected merchant
   and offers Cancel (unpaid) or Refund (paid).

**Payer flow**

1. Paste an id or open a shared link `?invoice=3`.
2. The card shows amount, memo, merchant, payer, created/due dates and live status.
3. "Approve & pay" reads the current allowance. If it is too low it sends an exact-amount
   `approve`, waits for the receipt, then simulates and sends `payInvoice`. Two wallet
   confirmations, two toasts, two explorer links.
4. Balances refresh after every transaction.

Amounts are parsed with `parseUnits(..., 6)` — never with floats.

---

## Agent CLI

```bash
node agent/pay-agent.mjs --help
```

The agent is **zero-dependency**: keccak-256 (native with a pure-JS fallback), ABI encoding,
RLP, RFC-6979 deterministic ECDSA with low-s normalization, EIP-155 transactions — all in
`agent/lib/`. There is no `npm install`, no ethers, no viem on the server side.

**Configuration** (`agent/.env` or environment):

| Variable | Default | Purpose |
| --- | --- | --- |
| `RPC_URL` | `https://rpc-test.qday.info` | JSON-RPC endpoint |
| `CHAIN_ID` | `44005` | verified against `eth_chainId` before any write |
| `PRIVATE_KEY` | — | testnet-only signer for write commands |
| `AEVUM_PAY_ADDRESS` | — | deployed contract (or `CONTRACT_ADDRESS`) |
| `TUSD8_ADDRESS` | `0x4565…3483` | settlement token |
| `EXPLORER_URL` | `https://explorer-test.qday.info` | links in receipts |
| `TX_TIMEOUT_MS` | `180000` | receipt wait |
| `MAX_SPEND_TUSD8` | _unset_ | hard cap for `pay`; over-cap invoices are refused unsigned |

**Commands**

```bash
node agent/pay-agent.mjs doctor
node agent/pay-agent.mjs create --amount 2.5 --memo "Landing page sprint" --due-in 7d
node agent/pay-agent.mjs pay --id 1
node agent/pay-agent.mjs pay --id 1 --max-amount 0.5
node agent/pay-agent.mjs status --id 1
node agent/pay-agent.mjs list --limit 10
node agent/pay-agent.mjs balance
node agent/pay-agent.mjs cancel --id 2
node agent/pay-agent.mjs refund --id 1
node agent/pay-agent.mjs policy --id 1
```

`--due-in` accepts `30m`, `12h`, `7d`, `2w`; `--due` accepts an ISO date or unix seconds.
`--memo -` reads the memo from stdin. `--dry-run` simulates with `eth_call` and broadcasts
nothing. Progress lines go to **stderr**, so stdout is always exactly one JSON object.

### Spend policy: the cap that stops a runaway agent

`pay` compares the invoice amount with `MAX_SPEND_TUSD8` (or `--max-amount`) **before** it reads the
allowance, signs an approval or broadcasts anything:

```bash
MAX_SPEND_TUSD8=1 node agent/pay-agent.mjs pay --id 5
```

```json
{
  "ok": false,
  "error": {
    "type": "policy",
    "message": "spend policy: invoice #5 costs 2.5 tUSD8, above the 1 tUSD8 cap (MAX_SPEND_TUSD8). Nothing was signed or broadcast.",
    "policy": { "capped": true, "allowed": false, "amount": "2.5", "cap": "1", "remaining": "0" }
  }
}
```

`policy --id N` answers the question without attempting a payment, so an orchestrator can decide
before it asks the signer to do anything:

```bash
$ MAX_SPEND_TUSD8=0.1 node agent/pay-agent.mjs policy --id 9
{
  "ok": true,
  "action": "policy",
  "policy": { "capped": true, "cap": "0.1", "source": "MAX_SPEND_TUSD8", ... },
  "invoice": { "id": "9", "amount": "0.25", "status": "Refunded", ... },
  "verdict": { "allowed": false, "amount": "0.25", "cap": "0.1", "remaining": "0" }
}
```

**Safety properties of the CLI**

- Reads `eth_chainId` and refuses to sign if it differs from `CHAIN_ID`.
- Enforces the spend cap before any signature; the refusal is a JSON error with `type: "policy"`.
- Simulates every write with `eth_call` before broadcasting; decodes custom errors such as
  `InvoiceExpired(1, 1796404800)`.
- Never logs `PRIVATE_KEY`; errors are returned as JSON with `ok: false`.
- Approves the **exact** invoice amount, resetting to zero first for USDT-style tokens.
- Waits for a receipt and fails loudly on `status = 0`.

**Example receipt** (`pay`; values illustrative):

```json
{
  "ok": true,
  "action": "pay",
  "network": {
    "name": "Aevum Testnet",
    "chainId": 44005,
    "contract": "0xYourDeployedContract",
    "token": "0x456569838f1d43009A91ebA4263147Afd7233483",
    "tokenSymbol": "tUSD8",
    "tokenDecimals": 6
  },
  "payer": "0x1111111111111111111111111111111111111111",
  "invoice": {
    "id": "1", "merchant": "0x2222…", "payer": "0x1111…",
    "amount": "2.5", "amountRaw": "2500000",
    "memo": "Landing page sprint", "status": "Paid", "statusCode": 1,
    "createdAt": 1795800000, "createdAtIso": "2026-11-27T18:40:00.000Z",
    "dueAt": 1796404800, "dueAtIso": "2026-12-04T18:40:00.000Z",
    "paidAt": 1795800300, "paidAtIso": "2026-11-27T18:45:00.000Z",
    "expired": false, "payable": false
  },
  "policy": { "capped": true, "allowed": true, "amount": "2.5", "cap": "5", "remaining": "2.5" },
  "approval": [{ "action": "approve", "amount": "2.5", "tx": { "hash": "0xaaaa…", "status": "success" } }],
  "tx": { "hash": "0xbbbb…", "explorerUrl": "https://explorer-test.qday.info/tx/0xbbbb…", "status": "success" },
  "explorerUrl": "https://explorer-test.qday.info/tx/0xbbbb…"
}
```

---

## Demo script (75–90 seconds)

> **Automated recording:** `demo/record-demo.mjs` starts a local EIP-1193
> signer bridge, serves `web/` itself, drives the full connect → create →
> approve + pay → Paid → refund → Refunded flow, opens the explorer in a second
> tab, and writes `demo/video/aevum-pay-demo.webm` plus a JSON summary. See
> [`demo/README.md`](demo/README.md). The shot list below is the narration
> guide for that recording (or for a manual take, and for the 3–5 minute live
> call if we are invited to Demo Day).

**Before recording**

- Contract deployed; `./deploy/set-address.sh` run. For a manual take,
  `make web` on port 8080; the automated recorder starts its own server.
- Wallet funded with testnet tQDAY and tUSD8 (5 tUSD8 is plenty); two accounts if you want distinct merchant/payer
  roles (a single account also works — the contract allows self-payment).
- Terminal at the repo root with `agent/.env` configured, font size ~18, clean prompt.
- Browser at 110% zoom, explorer tab pre-opened, notifications silenced.
- Optional second take: run `./deploy/demo.sh` first to confirm the flow and warm the nonce.

| Time | Shot | Do | Say |
| --- | --- | --- | --- |
| 0:00–0:07 | Hero | Page top, cursor still | "Invoices today are PDFs and bank transfers. Aevum Pay turns them into on-chain objects with rules." |
| 0:07–0:15 | Wallet | Click **Connect wallet**, approve | "One click connects and adds Aevum testnet — chain 44005." |
| 0:15–0:31 | Merchant | Amount `0.5`, memo `Aevum Pay demo — agent invoice`, click **Create invoice**, let the toast land | "The merchant writes amount and memo on-chain. There is no admin key that can rewrite it." |
| 0:31–0:38 | Invoice card | Point at **#1**, status **Unpaid**, tx link | "The invoice is a receipt and an API object at the same time." |
| 0:38–0:45 | Payer | Open `?invoice=N` (or paste the id) | "The payer only needs a link." |
| 0:45–1:02 | Pay | Click **Approve & pay**, approve twice, status flips to **Paid**, balance drops | "Two signatures: approve exactly the invoice amount, then settle. Funds are held by the contract, not a custodian." |
| 1:02–1:08 | Explorer | Click the tx toast, show status/from/to, go back | "Every step is a real transaction on chain 44005." |
| 1:08–1:22 | Terminal | Run `node agent/pay-agent.mjs create --amount 1 --memo "agent invoice"` then `pay --id 2`; JSON receipt scrolls | "The same workflow is one call for an agent. JSON out, auto-approval, explorer links — no SDK, no npm install." |
| 1:22–1:30 | Close | Back to the browser; show **Refund** button (optional click) | "Refunds are merchant-only and full. 41 tests, MIT licensed. Aevum Pay." |

If you have 90 seconds, add a refund after 1:22 and say: "Only the merchant can refund, and only
once — the state machine enforces it." For Demo Day, add a 30-second segment on the spend cap:
`pay --id 5 --max-amount 1` → JSON refusal, no transaction.

---

## Contract reference

### `AevumPay.sol`

```solidity
constructor(IERC20 token)

createInvoice(uint256 amount, string memo, uint64 dueAt) returns (uint256 id)
payInvoice(uint256 id)
cancelInvoice(uint256 id)
refund(uint256 id)

getInvoice(uint256 id) returns (
    address merchant, address payer, uint256 amount,
    uint64 createdAt, uint64 dueAt, uint64 paidAt,
    Status status, string memo
)
isPayable(uint256 id) returns (bool)
invoiceCount() returns (uint256)
token() returns (address)
MAX_MEMO_BYTES() returns (uint256)   // 512
```

`Status` is `Unpaid = 0, Paid = 1, Cancelled = 2, Refunded = 3`.

**Access rules**

| Function | Who | When |
| --- | --- | --- |
| `createInvoice` | anyone | `amount > 0`, memo ≤ 512 bytes, `dueAt == 0` or in the future |
| `payInvoice` | anyone | status `Unpaid`, not expired; caller needs tUSD8 + allowance |
| `cancelInvoice` | merchant only | status `Unpaid` |
| `refund` | merchant only | status `Paid` |

**Events**

```solidity
InvoiceCreated(uint256 indexed id, address indexed merchant, uint256 amount, uint64 dueAt, string memo)
InvoicePaid(uint256 indexed id, address indexed payer, uint256 amount)
InvoiceCancelled(uint256 indexed id, address indexed merchant)
InvoiceRefunded(uint256 indexed id, address indexed merchant, address indexed payer, uint256 amount)
```

**Errors** (custom, gas-efficient): `ZeroAmount`, `ZeroAddress`, `MemoTooLong(length, max)`,
`DueAtInPast(dueAt)`, `InvoiceNotFound(id)`, `NotMerchant(id, caller)`,
`InvalidStatus(id, status)`, `InvoiceExpired(id, dueAt)`, `Reentrancy`, plus SafeERC20 errors.

---

## Chain compatibility notes (verified on 44005)

- **EVM:** the chain runs **Shanghai**. This project compiles for **Paris**, a strict subset with
  no `PUSH0`, so the same bytecode also runs on older EVMs. (The official starter kit targets
  Shanghai; Paris is compatible with it.)
- **`eth_getLogs` is capped at 1,000 blocks.** Aevum Pay never scans logs on its hot paths: the
  UI and CLI decode events from the transaction receipt and enumerate invoice ids. An indexer can
  chunk logs at 1,000 blocks if one is added later.
- **tUSD8 is a USDC FiatToken v2.1-style token** (EIP-2612 `permit`, EIP-3009 signed transfers,
  pause/blacklist). Aevum Pay uses only `transfer`, `transferFrom`, `balanceOf` and `allowance`;
  the agent resets an allowance to zero first when a change requires it, which is also safe for
  USDT-style tokens.
- **Gas:** ~1 gwei, ~1 s blocks, 30M block gas limit. The agent sends legacy type-0 transactions,
  matching the starter kit's recommendation for scripts.
- **Multicall3** is deployed at `0xcA11bde05977b3631167028862bE2a173976CA11`, but the UI keeps
  its dependency surface small and does not require it.

## Security model

**What is enforced on-chain**

- **No owner, no admin, no proxy, no fee switch.** The token address is `immutable`. There is no
  function that can move funds except `payInvoice` (pull, into the contract) and `refund`
  (merchant-only, to the recorded payer, full amount).
- **Checks-effects-interactions on every path.** `payInvoice` and `refund` write the final state
  before calling the token, then transfer.
- **Reentrancy lock** in addition to CEI, tested with a malicious ERC-20 that re-enters
  `payInvoice` from inside `transferFrom`.
- **SafeERC20**: rejects non-contract token addresses, bubbles token reverts, and treats
  `false`-returning tokens as failures. Tested with `FalseReturnERC20`.
- **Invoice isolation**: each invoice records its own amount; `refund` transfers exactly that
  amount. The contract never sweeps its balance, so one invoice cannot spend another's funds.
  `scripts/check-deployment.mjs` asserts this invariant against the live contract.
- **Deadline semantics**: payable while `block.timestamp <= dueAt`; expired invoices revert with
  `InvoiceExpired`. `dueAt = 0` means no deadline.
- **Memo bound**: 512 bytes, preventing unbounded storage griefing.
- **ETH rejected**: no `receive`/`fallback`, so accidental native transfers revert.

**Agent-side controls**

- Dedicated testnet key, never logged, never written by the CLI.
- Exact-amount approvals; reset-to-zero first for USDT-style tokens.
- Hard per-payment cap (`MAX_SPEND_TUSD8` / `--max-amount`), enforced before signing.
- Chain-id check before every write; `eth_call` simulation before every broadcast; `--dry-run`.
- One JSON object on stdout, so a supervisor can parse and log every action.

**What is deliberately out of scope**

- **Not audited.** Testnet software; do not use with real funds.
- **Standard ERC-20 only.** Fee-on-transfer or rebasing tokens would break the 1:1 refund
  accounting. tUSD8 is a standard 6-decimal token.
- **The token itself is upgradeable/pausable.** tUSD8 is a FiatToken-style contract with pause and
  blacklist powers held by its issuer. Aevum Pay cannot override that, and no design can.
- **Full refunds only.** No partial refunds, no tipping, no installments.
- **No on-chain enumeration.** `list` scans `invoiceCount` ids and filters client-side (newest
  100 in the UI, newest 500 in the CLI by default). At production scale this belongs in an
  indexer using the events above.
- **Merchant identity is an address.** There is no profile or dispute layer; the invoice memo is
  the contract between the parties.
- **Invoice ids are sequential** and start at 1, which makes links short and readable.

---

## Design decisions

- **No OpenZeppelin.** The contract needs four ERC-20 functions and one guard. Vendoring a
  ~60-line `SafeERC20` and a 10-line lock keeps the dependency surface at zero and makes the
  audit surface small. The whole project builds offline (forge-std is vendored too).
- **Legacy EIP-155 transactions in the agent.** Every EVM chain accepts them, including testnets
  that predate EIP-1559. The agent still reads the chain's gas price and verifies the chain id.
- **The agent prints JSON on stdout and logs on stderr.** It composes with `jq`, cron, queues and
  other agents without a parser for human text.
- **The UI uses human-readable viem calls and no framework.** One HTML file, one CSS file, one
  JS module. `abi.js` is generated from the Foundry artifact by
  `node scripts/export-abi.mjs`, so the frontend cannot drift from the contract.
- **Events are the integration surface.** The UI decodes `InvoiceCreated` to learn the new id
  without a second RPC round-trip; indexers can reconstruct every invoice from logs alone.
- **Every claim is checkable.** `check-deployment.mjs` turns the README's deployment claims into
  assertions, so a stale address or a changed bytecode fails loudly instead of aging silently.

---

## Path to production

**Who pays.** Merchant teams and agent operators who already settle in stablecoins and want an
invoice object instead of a spreadsheet: API businesses billing in USDC, agent marketplaces paying
out task by task, and small merchants who want a shareable payment link with a refund rule.

**Business model.** The contract is free and has no fee switch. Revenue would come from the
operational layer, not the primitive: a hosted invoice dashboard and API (subscription), an
indexer/webhook service, and later an optional settlement fee on a *new* contract version that
merchants opt into. Keeping the base contract fee-free is deliberate — it makes the security story
simple and the integration cheap.

**Distribution.** QDay mainnet builder program (the challenge's fast track), the QDay Discord, and
agent frameworks that need a payment primitive. Every integration is a public repo or a public
invoice, which keeps the funnel measurable.

**Roadmap, in order**

1. **Indexer + webhooks** — remove the 100/500-id client scan and push `InvoicePaid` events.
2. **Partial refunds and tips** — the most requested merchant feature; new contract version.
3. **Session keys and scoped allowances** — ERC-4337 smart account with a per-invoice session key,
   an expiry and the same `MAX_SPEND` policy enforced on-chain instead of in the CLI.
4. **ERC-8004 identity** — attach a merchant identity record so payers can verify who they pay.
5. **Mainnet** — after an external audit, on QDay mainnet at launch (February, per the challenge).

**Known risks.** No audit yet; single-token design; no dispute layer; the token issuer can pause or
blacklist tUSD8, which no payment contract can prevent. These are stated here rather than hidden.

---

## Testing

```bash
# 41 contract tests: create/pay/cancel/refund, wrong caller, double pay,
# double refund, expired, memo bounds, events, reentrancy, false-return token,
# non-contract token, ETH rejection, accounting, fuzz.
cd contracts && forge test -vv

# 23 agent checks: keccak vectors, pure-JS fallback vs native, address vectors,
# sign/recover, the canonical EIP-155 vector, ABI selectors, amount/date parsing,
# and the spend-policy boundary cases.
node agent/test/unit.mjs

# 34 end-to-end checks against anvil: deploy, fund, create, status, spend-cap
# refusal, approve+pay, double-pay rejection, list, refund, cancel, dry-run,
# validation errors.
node agent/test/e2e-local.mjs

# 11 browser checks: connect, create, load, approve+pay, refund, no console errors.
node web/test/e2e.mjs
```

`forge test -vv` summary from the verified run:

```
Ran 41 tests for test/AevumPay.t.sol:AevumPayTest
Suite result: ok. 41 passed; 0 failed; 0 skipped
```

The end-to-end scripts use anvil's unlocked dev account to deploy and a freshly generated random
key for the signer. The key is never printed, never written to disk, and is discarded when the
process exits. No public network is touched.

---

## License

MIT — see [LICENSE](LICENSE).

Testnet software. No real funds. Not audited.
