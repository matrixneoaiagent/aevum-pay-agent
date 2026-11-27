# Demo recording harness (testnet only)

This directory records the Aevum Pay demo on **Aevum testnet, chain 44005**:
the real `web/` UI, the real deployed contract, and a small local signer that
implements the wallet the browser needs. It never deploys anything and never
moves real funds.

```
Contract  0xd317fa61f125d3dfb67ab40e86d17c0b6a869770
tUSD8     0x456569838f1d43009A91ebA4263147Afd7233483
RPC       https://rpc-test.qday.info
```

## The key is never stored

`record-demo.mjs` reads **`DEMO_PRIVATE_KEY`** from the environment, passes it to
the bridge through the child process environment, and never prints it, writes
it, or puts it on a command line. The bridge only ever logs the public address.
Use a dedicated testnet-only key. Do not reuse a mainnet key.

The bridge binds to `127.0.0.1` only. It signs `eth_sendTransaction` for that one
address and refuses everything else (no raw transaction relay, no contract
creation, no key export).

## Run the recording

Prerequisites:

- Node.js 20+
- Playwright available to Node (it is already in the npx cache on this machine;
  the script finds it automatically). If yours is elsewhere:
  `PLAYWRIGHT_MODULE=/path/to/node_modules/playwright/index.mjs`
- Chromium at `/home/kozak/.local/bin/chromium` (override with `DEMO_CHROMIUM`)
- An X display for headful Chromium. `DISPLAY=:0` is the default; the script
  falls back to `:99` if `:0` is not available.

```bash
cd /tmp/opencode/qday

DEMO_PRIVATE_KEY=0x<testnet-key> \
DISPLAY=:0 \
node demo/record-demo.mjs
```

The key must hold a little testnet tQDAY for gas and at least **0.5 tUSD8** for
the invoice. The refund returns the tUSD8 at the end; gas is the only real cost.

Stop any existing process on ports 8080 and 8547 first (`make web`, a previous
recording, or an anvil instance). The recorder starts both servers itself.

The UI only sends `approve()` when the current tUSD8 allowance is below the
invoice amount. The recorder prints `allowanceBefore` in its summary and warns
on stderr if an old allowance would make the video pay-only. If that happens,
use a fresh testnet key (or reset the allowance) if you want the full
approve + pay sequence on camera.

What the script does:

1. starts `demo/signer-bridge.mjs` on `127.0.0.1:8547`;
2. serves `web/` on `127.0.0.1:8080` with a tiny built-in static server;
3. launches headful Chromium with Playwright video at 1280×720;
4. injects `demo/inject-provider.js` as `window.ethereum`;
5. drives connect → create 0.5 tUSD8 invoice with memo
   `Aevum Pay demo — agent invoice` → open `?invoice=N` → approve + pay →
   wait for **Paid** → refund → wait for **Refunded**;
6. opens the contract page on the explorer in a second tab for ~4 s;
7. merges the Playwright video segments and prints a JSON summary on stdout.

Progress goes to stderr, so stdout is exactly one JSON object. The summary
contains the invoice id, the create/approve/pay/refund transaction hashes, the
explorer URL, the video path, and the page-error list.

The video is written to `demo/video/` (ignored by git). The deterministic
`aevum-pay-demo.webm` is the merged result; the per-tab Playwright segments are
kept as a backup. `final-refunded.png` and `explorer.png` are handy for a
thumbnail.

Playwright records one video per tab, so the explorer segment is a second file.
The recorder concatenates them with a full `ffmpeg` found on `PATH`, in the Nix
store, or via `FFMPEG_PATH`. If only Playwright's stripped ffmpeg is available,
it keeps the main UI segment as the final video and leaves the explorer segment
separate.

## Standalone signer bridge

```bash
DEMO_PRIVATE_KEY=0x<testnet-key> node demo/signer-bridge.mjs
curl -s http://127.0.0.1:8547/health
# {"ok":true,"address":"0x…","chainId":44005}
```

Supported EIP-1193 / JSON-RPC surface:

| Method | Behaviour |
| --- | --- |
| `eth_requestAccounts`, `eth_accounts` | `[address]` |
| `eth_chainId` | `0xabe5` |
| `net_version` | `"44005"` |
| `eth_sendTransaction` | fills nonce, 1 gwei gas price, gas, chain 44005; signs legacy EIP-155 locally; returns the hash |
| `wallet_switchEthereumChain`, `wallet_addEthereumChain` | `null` |
| `eth_blockNumber`, `eth_getBalance`, `eth_call`, `eth_estimateGas`, `eth_gasPrice`, `eth_getTransactionCount`, `eth_getTransactionReceipt`, `eth_getCode`, `eth_feeHistory` | proxied to the testnet RPC |
| a few extra read-only methods used by viem while preparing a transaction | proxied |

CORS is open to any origin (the UI is served from a different localhost port);
only `POST` and `OPTIONS` are accepted for JSON-RPC.

## How the provider makes "Connect wallet" real

The bridge answers `eth_accounts` with the address, as required by the demo.
The page-level provider in `inject-provider.js` behaves like a wallet that is
**locked until the user approves a connection**: `eth_accounts` returns `[]`
until `eth_requestAccounts` succeeds, then the authorization is remembered in
`localStorage` so the `?invoice=N` reload stays connected. It also records each
sent transaction in `window.__AEVUM_DEMO_TX_HASHES__` so the recorder can put
the real hashes in its summary.

## No third-party CDN during recording

`web/app.js` imports viem from `https://esm.sh/viem@2.58.8`. For deterministic
recordings, `demo/vendor/viem-2.58.8.esm.js` is the unmodified esm.sh browser
bundle of that exact version (MIT), and the recorder fulfills the esm.sh request
from disk with Playwright routing. The application code is unchanged. If the
vendor file is removed, the recorder falls back to the real esm.sh URL.

Source: `https://esm.sh/viem@2.58.8/es2022/viem.bundle.mjs`
SHA-256: `7c292ccd1d36e9eb2ddded9c4be8d194f60eeed8ab0d465261773052b8cd44b8`
(only the trailing `sourceMappingURL` line was removed; the code is untouched).

## Terminal segment

After the browser flow, use the same testnet key for a short CLI receipt. The
summary prints the exact command:

```bash
node agent/pay-agent.mjs status --id <invoice-id>
```

`agent/pay-agent.mjs` reads `PRIVATE_KEY`, not `DEMO_PRIVATE_KEY`, so pass it
explicitly if your `agent/.env` is not already configured:

```bash
PRIVATE_KEY=0x<testnet-key> node agent/pay-agent.mjs status --id <invoice-id>
```

`status` is read-only; it does not need a key. For a write in the terminal
segment, use `balance` or `list`, or show the already-recorded `refund` receipt.

## Local end-to-end test (no real funds)

The harness was verified on anvil with chain id 44005, the real contract
bytecode, and a disposable random key. The same recipe:

1. start `anvil --chain-id 44005 --base-fee 0`;
2. deploy `MockERC20` + `AevumPay` and mint 1000 tUSD8 to a random signer;
3. copy `web/` to a temp directory with `config.js` pointing at anvil and the
   local addresses;
4. run `DEMO_RPC_URL=http://127.0.0.1:8545 DEMO_WEB_DIR=<temp-web>
   DEMO_VIDEO_DIR=/tmp/aevum-demo DEMO_PRIVATE_KEY=<dummy> node demo/record-demo.mjs`.

The local run exercises the bridge, provider injection, DOM flow, refund
confirmation, video capture and summary. It does not touch the public network.
