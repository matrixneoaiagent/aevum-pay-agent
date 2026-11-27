# Aevum Pay Agent

**Invoices that settle at the speed of software.**

Aevum Pay is an invoice and settlement primitive for **tUSD8** on the **Aevum testnet**
(chain id `44005`). A merchant creates an invoice with an amount, a memo and an optional
deadline. A payer settles it with an ERC-20 `transferFrom`. The merchant can cancel an unpaid
invoice or refund a paid one, and nobody else can.

The same contract is driven by two clients:

- **`web/`** — a dependency-light single-page UI for humans (viem via esm.sh, no build step).
- **`agent/`** — a zero-dependency Node CLI that prints JSON receipts, for agents and cron jobs.

Built for **Aevum Builder Challenge #1**.

```
Chain       44005 (0xABE5)          https://rpc-test.qday.info
Explorer    Blockscout-compatible   https://explorer-test.qday.info
Settlement  0x456569838f1d43009A91ebA4263147Afd7233483  (tUSD8, 6 decimals)
AevumPay    0xd317fa61f125d3dfb67ab40e86d17c0b6a869770  (see "Deployed addresses")
```

---

## Operator checklist

The repository is complete and tested. Four steps remain, all requiring a funded testnet key:

0. **Fund** — claim testnet gas + tUSD8 from a human-gated faucet (see
   [Funding the deployer](#funding-the-deployer-testnet-only)).
1. **Deploy** — `./deploy/deploy.sh` (reads `deploy/.env`).
2. **Wire the address** — `./deploy/set-address.sh 0x<deployed>` (updates `web/config.js` and
   `agent/.env`; it never touches a key).
3. **Record the demo** — follow the 75-second shot list in [Demo script](#demo-script-7590-seconds).

Everything below can be verified before deploying: `make test`, `make agent-test`, `make e2e`,
`make e2e-web`.

---

## Evidence

| Check | Command | Result |
| --- | --- | --- |
| Contract test suite | `cd contracts && forge test -vv` | **41 passed, 0 failed, 0 skipped** |
| Agent crypto/ABI/format tests | `node agent/test/unit.mjs` | **15 passed** |
| Agent end-to-end (anvil + CLI) | `node agent/test/e2e-local.mjs` | **29 checks passed** |
| Browser end-to-end (anvil + Chromium) | `node web/test/e2e.mjs` | **11 checks passed** |
| Deployed bytecode |  `cd contracts && forge build --sizes` | **4,010 bytes** (well under 24 KB) |
| Fuzz run | included in the suite | 256 runs, no failures |

The end-to-end suites deploy the real bytecode to a local anvil chain, fund an ephemeral random
key that is **never printed or persisted**, and then drive the actual CLI and the actual DOM.
They are not mocks of the application.

---

## Deployed addresses

Fill this table after deployment. `./deploy/set-address.sh` wires the address into the
web UI and the CLI automatically; this README is the only place that needs the address by hand.

| Item | Address | Explorer |
| --- | --- | --- |
| **AevumPay** | `0xd317fa61f125d3dfb67ab40e86d17c0b6a869770` | `https://explorer-test.qday.info/address/0xd317fa61f125d3dfb67ab40e86d17c0b6a869770` |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` | https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483 |

### Demo transactions

Fill this table after recording; judges asked for testnet addresses, hashes and explorer links.

| Step | Transaction | Explorer |
| --- | --- | --- |
| Deploy `AevumPay` | `0xe7584506a593fbd702a9314d018ce4e5064add9a0be05659a3d9d2a6bdcb4c67` | `https://explorer-test.qday.info/tx/0xe7584506a593fbd702a9314d018ce4e5064add9a0be05659a3d9d2a6bdcb4c67` |
| Create invoice #9 | `0xf297b7b976b10349ce395d73ab9787d889172df24ed33d7eedb96537a5baf7ba` | `https://explorer-test.qday.info/tx/0xf297b7b976b10349ce395d73ab9787d889172df24ed33d7eedb96537a5baf7ba` |
| Approve 0.25 tUSD8 | `0x9e9853824524e0713d73b7b821cc2b1650338845b2d6e2005adfedb93d2909bd` | `https://explorer-test.qday.info/tx/0x9e9853824524e0713d73b7b821cc2b1650338845b2d6e2005adfedb93d2909bd` |
| Pay invoice #9 | `0xc5a155de6fa207239157a8197eb0b86f8847185aa4122dfe5a4294a688471e9e` | `https://explorer-test.qday.info/tx/0xc5a155de6fa207239157a8197eb0b86f8847185aa4122dfe5a4294a688471e9e` |
| Refund invoice #9 | `0x5431b527b6a65de917a9f86a342b20b9564efbc98084be59f04a02ca542929ba` | `https://explorer-test.qday.info/tx/0x5431b527b6a65de917a9f86a342b20b9564efbc98084be59f04a02ca542929ba` |
| Create invoice #1 (first run) | `0x9199257b9f746109b758090ce63973591c950297261df1c649b8c5c35b07a857` | `https://explorer-test.qday.info/tx/0x9199257b9f746109b758090ce63973591c950297261df1c649b8c5c35b07a857` |

Verification done on-chain before writing any code:

- `eth_chainId` → `0xabe5` = **44005**
- `tUSD8.name()` → `tUSD8`
- `tUSD8.decimals()` → `6`
- latest block base fee → EIP-1559 is live, ~1 s blocks

---

## What it does

| Capability | Contract | Web UI | Agent CLI |
| --- | --- | --- | --- |
| Create invoice (amount, memo, optional due date) | `createInvoice` | Merchant form | `create` |
| List a merchant's invoices | `invoiceCount` + `getInvoice` | "My invoices" | `list` |
| Read one invoice | `getInvoice` | Invoice lookup / `?invoice=N` | `status` |
| Pay with tUSD8 (approve + `transferFrom`) | `payInvoice` | "Approve & pay" | `pay` (auto-approves) |
| Cancel while unpaid (merchant only) | `cancelInvoice` | "Cancel" | `cancel` |
| Refund after payment (merchant only) | `refund` | "Refund" | `refund` |
| Balances and explorer links | — | header + toasts | `balance`, every receipt |
| Config/network diagnostics | — | banners + switch button | `doctor` |

Invoice state machine:

```
                 payInvoice                 refund
   Unpaid ────────────────────▶ Paid ────────────────────▶ Refunded
      │
      │ cancelInvoice (merchant, while unpaid)
      ▼
  Cancelled
```

Expired invoices (`dueAt != 0 && now > dueAt`) cannot be paid, but the merchant can still
cancel them.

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
                     │  stdout = one JSON receipt per command    │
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

Why two clients? Because an invoice is an API object as much as it is a document. The web UI
proves a human can use it; the CLI proves software can. Both speak to the same immutable
contract and produce the same on-chain events.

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
│   ├── config.js               ← paste the deployed address here
│   └── test/e2e.mjs            browser end-to-end (optional, needs Chromium)
├── demo/
│   ├── signer-bridge.mjs       localhost-only EIP-1193 signer for recording
│   ├── inject-provider.js      window.ethereum for the recorded page
│   ├── record-demo.mjs         60–90 s Playwright recording harness
│   └── README.md               testnet-only usage and security notes
├── agent/
│   ├── pay-agent.mjs           CLI entry point
│   ├── lib/                    keccak, rlp, secp256k1, abi, rpc, tx, aevum
│   ├── test/unit.mjs           15 fast checks incl. the EIP-155 vector
│   └── test/e2e-local.mjs      anvil + CLI end-to-end
├── scripts/export-abi.mjs      regenerates web/abi.js + agent/abi.json
├── Makefile
└── LICENSE                     MIT
```

---

## Quickstart

### Prerequisites

- [Foundry](https://book.getfoundry.sh/getting-started/installation) (`forge`, `cast`, `anvil`).
  Verified with forge `1.7.1` and solc `0.8.24`.
- Node.js **20+** (the agent uses `fetch`, `node:crypto`, and native keccak when available).
- Python 3 for the static web server (any static file server works).

```bash
git clone <repository> aevum-pay && cd aevum-pay

# Contracts
cd contracts && forge test -vv        # 41 tests
cd ..

# Agent primitives (no network needed)
node agent/test/unit.mjs              # 15 checks

# Full local end-to-end: deploys to anvil, exercises the CLI
node agent/test/e2e-local.mjs         # 29 checks
```

Or use the Makefile: `make test`, `make agent-test`, `make e2e`.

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
| https://faucet.qday.info | 5 tQDAY | Cloudflare Turnstile challenge |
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

**Merchant flow**

1. Enter an amount in tUSD8 (6 decimals), an optional memo (≤512 bytes) and an optional due
   date.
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

**Commands**

```bash
node agent/pay-agent.mjs doctor
node agent/pay-agent.mjs create --amount 2.5 --memo "Landing page sprint" --due-in 7d
node agent/pay-agent.mjs pay --id 1
node agent/pay-agent.mjs status --id 1
node agent/pay-agent.mjs list --limit 10
node agent/pay-agent.mjs balance
node agent/pay-agent.mjs cancel --id 2
node agent/pay-agent.mjs refund --id 1
```

`--due-in` accepts `30m`, `12h`, `7d`, `2w`; `--due` accepts an ISO date or unix seconds.
`--memo -` reads the memo from stdin. `--dry-run` simulates with `eth_call` and broadcasts
nothing. Progress lines go to **stderr**, so stdout is always exactly one JSON object.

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
    "id": "1",
    "merchant": "0x2222222222222222222222222222222222222222",
    "payer": "0x1111111111111111111111111111111111111111",
    "amount": "2.5",
    "amountRaw": "2500000",
    "memo": "Landing page sprint",
    "status": "Paid",
    "statusCode": 1,
    "createdAt": 1795800000,
    "createdAtIso": "2026-11-27T18:40:00.000Z",
    "dueAt": 1796404800,
    "dueAtIso": "2026-12-04T18:40:00.000Z",
    "paidAt": 1795800300,
    "paidAtIso": "2026-11-27T18:45:00.000Z",
    "expired": false,
    "payable": false
  },
  "approval": [
    {
      "action": "approve",
      "amount": "2.5",
      "amountRaw": "2500000",
      "tx": {
        "hash": "0xaaaa…",
        "explorerUrl": "https://explorer-test.qday.info/tx/0xaaaa…",
        "blockNumber": 4276001,
        "gasUsed": "46000",
        "status": "success"
      }
    }
  ],
  "tx": {
    "hash": "0xbbbb…",
    "explorerUrl": "https://explorer-test.qday.info/tx/0xbbbb…",
    "from": "0x1111111111111111111111111111111111111111",
    "blockNumber": 4276002,
    "gasUsed": "91000",
    "status": "success"
  },
  "explorerUrl": "https://explorer-test.qday.info/tx/0xbbbb…"
}
```

Safety properties of the CLI:

- Reads `eth_chainId` and refuses to sign if it differs from `CHAIN_ID`.
- Simulates every write with `eth_call` before broadcasting; decodes custom errors such as
  `InvoiceExpired(1, 1796404800)`.
- Never logs `PRIVATE_KEY`; errors are returned as JSON with `ok: false`.
- Approves the **exact** invoice amount, resetting to zero first for USDT-style tokens.
- Waits for a receipt and fails loudly on `status = 0`.

---

## Demo script (75–90 seconds)

> **Automated recording:** `demo/record-demo.mjs` starts a local EIP-1193
> signer bridge, serves `web/` itself, drives the full connect → create →
> approve + pay → Paid → refund → Refunded flow, opens the explorer in a second
> tab, and writes `demo/video/aevum-pay-demo.webm` plus a JSON summary. See
> [`demo/README.md`](demo/README.md). The shot list below is the narration
> guide for that recording (or for a manual take).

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
once — the state machine enforces it."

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
- **Deadline semantics**: payable while `block.timestamp <= dueAt`; expired invoices revert with
  `InvoiceExpired`. `dueAt = 0` means no deadline.
- **Memo bound**: 512 bytes, preventing unbounded storage griefing.
- **ETH rejected**: no `receive`/`fallback`, so accidental native transfers revert.

**What is deliberately out of scope**

- **Not audited.** Testnet software; do not use with real funds.
- **Standard ERC-20 only.** Fee-on-transfer or rebasing tokens would break the 1:1 refund
  accounting. tUSD8 is a standard 6-decimal token.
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

---

## Testing

```bash
# 41 contract tests: create/pay/cancel/refund, wrong caller, double pay,
# double refund, expired, memo bounds, events, reentrancy, false-return token,
# non-contract token, ETH rejection, accounting, fuzz.
cd contracts && forge test -vv

# 15 agent checks: keccak vectors, pure-JS fallback vs native, address vectors,
# sign/recover, the canonical EIP-155 vector, ABI selectors, amount/date parsing.
node agent/test/unit.mjs

# 29 end-to-end checks against anvil: deploy, fund, create, status, approve+pay,
# double-pay rejection, list, refund, cancel, dry-run, validation errors.
node agent/test/e2e-local.mjs

# 11 browser checks: connect, create, load, approve+pay, refund, no console errors.
node web/test/e2e.mjs
```

The end-to-end scripts use anvil's unlocked dev account to deploy and a freshly generated random
key for the signer. The key is never printed, never written to disk, and is discarded when the
process exits. No public network is touched.

`forge test -vv` summary from the verified run:

```
Ran 41 tests for test/AevumPay.t.sol:AevumPayTest
Suite result: ok. 41 passed; 0 failed; 0 skipped
```

---

## License

MIT — see [LICENSE](LICENSE).

Testnet software. No real funds. Not audited.
