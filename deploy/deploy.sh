#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Deploy AevumPay to Aevum testnet (or any EVM chain) with Foundry.
#
#   cp deploy/.env.example deploy/.env   # then add your testnet PRIVATE_KEY
#   ./deploy/deploy.sh
#
# The deployer key is read from the environment (or deploy/.env) and is never
# echoed. Use a dedicated testnet-only key.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Load env files without overriding variables already set by the caller.
for env_file in "$ROOT/deploy/.env" "$ROOT/.env"; do
  if [[ -f "$env_file" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$env_file"
    set +a
  fi
done

FORGE="${FORGE:-forge}"
if ! command -v "$FORGE" >/dev/null 2>&1; then
  if [[ -x "$ROOT/.tools/bin/forge" ]]; then
    FORGE="$ROOT/.tools/bin/forge"
  else
    echo "error: forge not found. Install Foundry: https://book.getfoundry.sh/getting-started/installation" >&2
    exit 1
  fi
fi

TUSD8_ADDRESS="${TUSD8_ADDRESS:-0x456569838f1d43009A91ebA4263147Afd7233483}"
RPC_URL="${RPC_URL:-https://rpc-test.qday.info}"
EXPECTED_CHAIN_ID="${EXPECTED_CHAIN_ID:-44005}"
EXPLORER_URL="${EXPLORER_URL:-https://explorer-test.qday.info}"

if [[ -z "${PRIVATE_KEY:-}" ]]; then
  cat >&2 <<'EOF'
error: PRIVATE_KEY is not set.

  1. cp deploy/.env.example deploy/.env
  2. Put a dedicated testnet-only key in deploy/.env:
       PRIVATE_KEY=0x...
  3. Fund that address with testnet tQDAY for gas (Discord /faucet gives 1 tQDAY + 5 tUSD8).
  4. Run ./deploy/deploy.sh again.

Never use a mainnet key here.
EOF
  exit 1
fi

echo "==> Deploying AevumPay"
echo "    rpc:   $RPC_URL"
echo "    token: $TUSD8_ADDRESS"
echo "    chain: $EXPECTED_CHAIN_ID (expected)"

cd "$ROOT/contracts"

VERIFY_ARGS=()
if [[ "${VERIFY:-0}" == "1" ]]; then
  VERIFY_ARGS=(
    --verify
    --verifier blockscout
    --verifier-url "${VERIFIER_URL:-https://explorer-test.qday.info/api/}"
  )
  echo "    verify: blockscout (${VERIFIER_URL:-https://explorer-test.qday.info/api/})"
fi

TUSD8_ADDRESS="$TUSD8_ADDRESS" \
EXPECTED_CHAIN_ID="$EXPECTED_CHAIN_ID" \
PRIVATE_KEY="$PRIVATE_KEY" \
  "$FORGE" script ../deploy/Deploy.s.sol:DeployAevumPay \
    --rpc-url "$RPC_URL" \
    --broadcast \
    "${VERIFY_ARGS[@]}" \
    -vv

# Read the address from the broadcast artifact rather than scraping logs.
BROADCAST_FILE="$ROOT/contracts/broadcast/Deploy.s.sol/${EXPECTED_CHAIN_ID}/run-latest.json"
ADDRESS=""
if [[ -f "$BROADCAST_FILE" ]]; then
  ADDRESS="$(node -e '
    const fs = require("fs");
    const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const tx = (j.transactions || []).find((t) => t.contractName === "AevumPay" && t.contractAddress);
    process.stdout.write(tx ? tx.contractAddress : "");
  ' "$BROADCAST_FILE")"
fi

echo
if [[ -n "$ADDRESS" ]]; then
  echo "==> AevumPay is live at $ADDRESS"
  echo "    explorer: ${EXPLORER_URL}/address/${ADDRESS}"
  echo
  echo "Next:"
  echo "    ./deploy/set-address.sh $ADDRESS"
  echo "    make demo"
else
  echo "==> Deployment finished, but the address could not be read from $BROADCAST_FILE"
  echo "    Copy the 'AevumPay deployed at:' line above."
fi
