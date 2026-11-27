#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run a complete create -> pay -> status demo against a deployed contract.
#
# Required:
#   AEVUM_PAY_ADDRESS   deployed AevumPay address (agent/.env or environment)
#   PRIVATE_KEY         funded testnet key used for both roles by default
# Optional:
#   MERCHANT_PRIVATE_KEY / PAYER_PRIVATE_KEY  separate roles
#   DEMO_AMOUNT (default 2.5), DEMO_MEMO, DEMO_DUE_IN (default 7d)
#   ./deploy/demo.sh --refund     also refund the invoice at the end
#
# The script never prints a key.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

REFUND=0
for arg in "$@"; do
  case "$arg" in
    --refund) REFUND=1 ;;
    -h | --help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *)
      echo "unknown option: $arg (try --refund)" >&2
      exit 1
      ;;
  esac
done

AGENT=(node "$ROOT/agent/pay-agent.mjs")

if [[ -z "${AEVUM_PAY_ADDRESS:-}" && -f "$ROOT/agent/.env" ]]; then
  # The CLI loads agent/.env itself; this is only for the early guard.
  # shellcheck disable=SC1091
  AEVUM_PAY_ADDRESS="$(grep -E '^AEVUM_PAY_ADDRESS=' "$ROOT/agent/.env" | tail -1 | cut -d= -f2- || true)"
fi
if [[ -z "${AEVUM_PAY_ADDRESS:-}" ]]; then
  echo "error: AEVUM_PAY_ADDRESS is not set." >&2
  echo "       Deploy first (./deploy/deploy.sh) and run ./deploy/set-address.sh 0x..." >&2
  exit 1
fi
if [[ -z "${PRIVATE_KEY:-}" && -z "${PAYER_PRIVATE_KEY:-}" ]]; then
  echo "error: PRIVATE_KEY (or PAYER_PRIVATE_KEY) is not set." >&2
  echo "       Use a dedicated testnet key, funded with tQDAY and tUSD8." >&2
  exit 1
fi

MERCHANT_KEY="${MERCHANT_PRIVATE_KEY:-$PRIVATE_KEY}"
PAYER_KEY="${PAYER_PRIVATE_KEY:-$PRIVATE_KEY}"
AMOUNT="${DEMO_AMOUNT:-2.5}"
MEMO="${DEMO_MEMO:-Aevum Pay demo invoice}"
DUE_IN="${DEMO_DUE_IN:-7d}"

get_field() {
  node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => (raw += chunk));
    process.stdin.on("end", () => {
      try {
        const value = process.argv[1]
          .split(".")
          .reduce((object, key) => (object == null ? undefined : object[key]), JSON.parse(raw));
        process.stdout.write(value == null ? "" : String(value));
      } catch {
        process.stdout.write("");
      }
    });
  ' "$1"
}

section() {
  printf "\n\033[1m── %s\033[0m\n" "$1"
}

section "0/4 · preflight"
BALANCE_JSON="$(PRIVATE_KEY="$PAYER_KEY" "${AGENT[@]}" balance)"
PAYER_ADDRESS="$(printf '%s' "$BALANCE_JSON" | get_field address)"
PAYER_BALANCE="$(printf '%s' "$BALANCE_JSON" | get_field token.balance)"
PAYER_RAW="$(printf '%s' "$BALANCE_JSON" | get_field token.balanceRaw)"
echo "payer:   $PAYER_ADDRESS"
echo "balance: $PAYER_BALANCE tUSD8"

if [[ "${PAYER_RAW:-0}" == "0" ]]; then
  echo >&2
  echo "error: the payer has no tUSD8. Fund $PAYER_ADDRESS from the QDay" >&2
  echo "       testnet faucet, then run this script again." >&2
  exit 1
fi

section "1/4 · merchant creates an invoice"
CREATE_JSON="$(PRIVATE_KEY="$MERCHANT_KEY" "${AGENT[@]}" create \
  --amount "$AMOUNT" --memo "$MEMO" --due-in "$DUE_IN")"
INVOICE_ID="$(printf '%s' "$CREATE_JSON" | get_field invoice.id)"
INVOICE_AMOUNT="$(printf '%s' "$CREATE_JSON" | get_field invoice.amount)"
echo "invoice: #$INVOICE_ID for $INVOICE_AMOUNT tUSD8"
echo "tx:      $(printf '%s' "$CREATE_JSON" | get_field tx.explorerUrl)"

section "2/4 · payer settles it"
PAY_JSON="$(PRIVATE_KEY="$PAYER_KEY" "${AGENT[@]}" pay --id "$INVOICE_ID")"
echo "status:  $(printf '%s' "$PAY_JSON" | get_field invoice.status)"
echo "tx:      $(printf '%s' "$PAY_JSON" | get_field tx.explorerUrl)"
APPROVAL_URL="$(printf '%s' "$PAY_JSON" | get_field approval.0.tx.explorerUrl)"
if [[ -n "$APPROVAL_URL" ]]; then
  echo "approve: $APPROVAL_URL"
fi

section "3/4 · status"
STATUS_JSON="$(PRIVATE_KEY="" "${AGENT[@]}" status --id "$INVOICE_ID")"
printf '%s\n' "$STATUS_JSON"

if [[ "$REFUND" == "1" ]]; then
  section "4/4 · merchant refunds the invoice"
  REFUND_JSON="$(PRIVATE_KEY="$MERCHANT_KEY" "${AGENT[@]}" refund --id "$INVOICE_ID")"
  echo "status:  $(printf '%s' "$REFUND_JSON" | get_field invoice.status)"
  echo "tx:      $(printf '%s' "$REFUND_JSON" | get_field tx.explorerUrl)"
else
  section "4/4 · done"
  echo "Invoice #$INVOICE_ID is settled. The merchant can still refund it:"
  echo "  AEVUM_PAY_ADDRESS=$AEVUM_PAY_ADDRESS PRIVATE_KEY=\$MERCHANT_KEY \\"
  echo "    node agent/pay-agent.mjs refund --id $INVOICE_ID"
fi

echo
echo "Demo complete."
