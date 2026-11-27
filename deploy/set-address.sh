#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Point the web UI and the agent at a deployed AevumPay address.
#
#   ./deploy/set-address.sh 0x1234...
#
# Never writes a private key.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ADDRESS="${1:-}"

if [[ ! "$ADDRESS" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
  echo "usage: $0 0x<40 hex chars>" >&2
  exit 1
fi

python3 - "$ROOT/web/config.js" "$ADDRESS" <<'PY'
import re
import sys

path, address = sys.argv[1], sys.argv[2]
source = open(path, encoding="utf-8").read()
updated, count = re.subn(
    r'(contractAddress:\s*")0x[0-9a-fA-F]{40}(")',
    lambda match: f"{match.group(1)}{address}{match.group(2)}",
    source,
)
if count != 1:
    raise SystemExit(f"error: expected one contractAddress line in {path}, found {count}")
open(path, "w", encoding="utf-8").write(updated)
print(f"updated {path}")
PY

ENV_FILE="$ROOT/agent/.env"
if [[ -f "$ENV_FILE" ]]; then
  if grep -q '^AEVUM_PAY_ADDRESS=' "$ENV_FILE"; then
    python3 - "$ENV_FILE" "$ADDRESS" <<'PY'
import re
import sys

path, address = sys.argv[1], sys.argv[2]
source = open(path, encoding="utf-8").read()
updated = re.sub(r"(?m)^AEVUM_PAY_ADDRESS=.*$", f"AEVUM_PAY_ADDRESS={address}", source)
open(path, "w", encoding="utf-8").write(updated)
PY
  else
    printf '\nAEVUM_PAY_ADDRESS=%s\n' "$ADDRESS" >>"$ENV_FILE"
  fi
else
  cat >"$ENV_FILE" <<EOF
# Aevum testnet only. This file is gitignored.
RPC_URL=https://rpc-test.qday.info
CHAIN_ID=44005
EXPLORER_URL=https://explorer-test.qday.info
AEVUM_PAY_ADDRESS=$ADDRESS
TUSD8_ADDRESS=0x456569838f1d43009A91ebA4263147Afd7233483
# PRIVATE_KEY=0x...   <- add a dedicated testnet key here
EOF
  chmod 600 "$ENV_FILE"
fi
echo "updated $ENV_FILE"

echo
echo "AevumPay address configured: $ADDRESS"
echo "  web:   make web  -> http://localhost:8080"
echo "  agent: node agent/pay-agent.mjs doctor"
