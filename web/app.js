// SPDX-License-Identifier: MIT
// Aevum Pay — front-end logic. Plain ES modules + viem from esm.sh.
// No bundler, no build step, no framework.

import {
  createPublicClient,
  createWalletClient,
  custom,
  formatUnits,
  getAddress,
  http,
  parseAbi,
  parseEventLogs,
  parseUnits,
} from "https://esm.sh/viem@2.58.8";

import { AEVUM_PAY_ABI } from "./abi.js";
import { CONFIG, explorerAddress, explorerTx, isConfigured } from "./config.js";

// ---------------------------------------------------------------------------
// Constants & state
// ---------------------------------------------------------------------------

const CHAIN = {
  id: CONFIG.chain.id,
  name: CONFIG.chain.name,
  nativeCurrency: CONFIG.chain.nativeCurrency,
  rpcUrls: { default: { http: [CONFIG.chain.rpcUrl] } },
  blockExplorers: {
    default: { name: "Aevum Explorer", url: CONFIG.chain.explorerUrl },
  },
};

const CONTRACT = CONFIG.contractAddress;
const TOKEN = CONFIG.token.address;
const DECIMALS = CONFIG.token.decimals;
const CONFIGURED = isConfigured();
const ZERO = "0x0000000000000000000000000000000000000000";

const ERC20_ABI = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const publicClient = createPublicClient({
  chain: CHAIN,
  transport: http(CONFIG.chain.rpcUrl, { timeout: 20_000 }),
});

const state = {
  account: null,
  chainId: null,
  walletClient: null,
  balance: 0n,
  invoices: [],
  current: null,
  busy: false,
};

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function shortAddress(address) {
  if (!address) return "";
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function groupDigits(whole) {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatAmount(raw, maxFraction = 6) {
  const text = formatUnits(BigInt(raw), DECIMALS);
  const [whole, fraction = ""] = text.split(".");
  const grouped = groupDigits(whole);
  const trimmed = fraction.slice(0, maxFraction).replace(/0+$/, "");
  return trimmed ? `${grouped}.${trimmed}` : grouped;
}

function formatDate(unixSeconds) {
  if (!unixSeconds) return "—";
  return new Date(Number(unixSeconds) * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function statusMeta(code) {
  return (
    [
      { name: "Unpaid", className: "unpaid" },
      { name: "Paid", className: "paid" },
      { name: "Cancelled", className: "cancelled" },
      { name: "Refunded", className: "refunded" },
    ][Number(code)] ?? { name: "Unknown", className: "cancelled" }
  );
}

function errorMessage(error) {
  try {
    const revert = error?.walk?.();
    if (revert?.name === "ContractFunctionRevertedError") {
      if (revert.data?.errorName) {
        const args = revert.data.args?.length ? `(${revert.data.args.join(", ")})` : "";
        return `${revert.data.errorName}${args}`;
      }
      if (revert.reason) return revert.reason;
    }
  } catch {
    /* fall through */
  }
  if (error?.code === 4001) return "Request rejected in wallet";
  return error?.shortMessage || error?.message || String(error);
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function toast(message, kind = "info", hash = null) {
  const container = $("toasts");
  const element = document.createElement("div");
  element.className = `toast ${kind}`;
  element.innerHTML = `<div class="toast-body">${escapeHtml(message)}${
    hash
      ? `<a href="${explorerTx(hash)}" target="_blank" rel="noopener">View transaction ↗</a>`
      : ""
  }</div>`;
  container.appendChild(element);
  setTimeout(() => element.classList.add("out"), 7_000);
  setTimeout(() => element.remove(), 7_600);
}

async function copyText(text, label = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, "success");
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
    toast(label, "success");
  }
}

function setButtonBusy(button, label) {
  if (!button) return;
  button.disabled = true;
  button.dataset.idleLabel = button.textContent;
  button.textContent = label;
}

function resetButton(button, label) {
  if (!button) return;
  button.disabled = false;
  button.textContent = label ?? button.dataset.idleLabel ?? "Continue";
}

// ---------------------------------------------------------------------------
// Wallet
// ---------------------------------------------------------------------------

const hasWallet = () => typeof window.ethereum !== "undefined";

async function readChainId() {
  if (!hasWallet()) return null;
  const hex = await window.ethereum.request({ method: "eth_chainId" });
  return Number(hex);
}

function walletReady() {
  return Boolean(state.account) && state.chainId === CHAIN.id && CONFIGURED;
}

async function connect() {
  if (!hasWallet()) {
    $("wallet-banner").classList.remove("hidden");
    toast("No injected wallet found. Install MetaMask, Rabby or Frame.", "error");
    return;
  }

  setButtonBusy($("connect"), "Connecting…");
  try {
    const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    if (!accounts?.length) throw new Error("Wallet returned no account");

    state.account = getAddress(accounts[0]);
    state.chainId = await readChainId();
    state.walletClient = createWalletClient({
      account: state.account,
      chain: CHAIN,
      transport: custom(window.ethereum),
    });

    updateWalletUi();
    if (walletReady()) {
      await Promise.all([refreshBalance(), refreshInvoices()]);
    } else if (state.chainId !== CHAIN.id) {
      toast("Wallet is on another network. Switch to Aevum Testnet.", "error");
    }
  } catch (error) {
    toast(errorMessage(error), "error");
  } finally {
    resetButton($("connect"), "Connect wallet");
    updateWalletUi();
  }
}

async function switchNetwork() {
  if (!hasWallet()) return;
  setButtonBusy($("switch-network"), "Switching…");
  try {
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: CONFIG.chain.idHex }],
      });
    } catch (error) {
      const code = error?.code;
      if (code === 4902 || code === -32603 || /unrecognized|not added/i.test(error?.message ?? "")) {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: CONFIG.chain.idHex,
              chainName: CONFIG.chain.name,
              nativeCurrency: CONFIG.chain.nativeCurrency,
              rpcUrls: [CONFIG.chain.rpcUrl],
              blockExplorerUrls: [CONFIG.chain.explorerUrl],
            },
          ],
        });
      } else {
        throw error;
      }
    }

    state.chainId = await readChainId();
    updateWalletUi();
    if (state.chainId === CHAIN.id) {
      toast("Connected to Aevum Testnet", "success");
      await Promise.all([refreshBalance(), refreshInvoices()]);
    }
  } catch (error) {
    toast(errorMessage(error), "error");
  } finally {
    resetButton($("switch-network"), "Switch network");
    updateWalletUi();
  }
}

function updateWalletUi() {
  const pill = $("network-pill");
  const label = $("network-label");
  const switchButton = $("switch-network");
  const balanceChip = $("balance-chip");
  const connectButton = $("connect");
  const createButton = $("create-btn");
  const hint = $("create-hint");

  const wrongNetwork = Boolean(state.account) && state.chainId !== CHAIN.id;

  pill.classList.toggle("wrong", wrongNetwork);
  label.textContent = wrongNetwork ? "Wrong network" : CHAIN.name;
  switchButton.classList.toggle("hidden", !wrongNetwork);
  balanceChip.classList.toggle("hidden", !state.account);
  connectButton.textContent = state.account ? shortAddress(state.account) : "Connect wallet";
  connectButton.title = state.account ? state.account : "Connect an injected wallet";
  connectButton.classList.toggle("secondary", Boolean(state.account));

  const canCreate = walletReady();
  createButton.disabled = !canCreate || state.busy;
  if (!CONFIGURED) {
    hint.textContent = "Deploy the contract and paste its address into web/config.js.";
  } else if (!state.account) {
    hint.textContent = "Connect a wallet to create invoices.";
  } else if (wrongNetwork) {
    hint.textContent = "Switch to Aevum Testnet to create invoices.";
  } else {
    hint.textContent = "The amount and memo are written on-chain.";
  }

  if (state.account) {
    $("balance-value").textContent = formatAmount(state.balance, 4);
    $("balance-symbol").textContent = CONFIG.token.symbol;
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function readInvoice(id) {
  const result = await publicClient.readContract({
    address: CONTRACT,
    abi: AEVUM_PAY_ABI,
    functionName: "getInvoice",
    args: [BigInt(id)],
  });

  const [merchant, payer, amount, createdAt, dueAt, paidAt, status, memo] = result;
  const now = Math.floor(Date.now() / 1000);

  return {
    id: Number(id),
    merchant,
    payer: payer === ZERO ? null : payer,
    amount: BigInt(amount),
    createdAt: Number(createdAt),
    dueAt: Number(dueAt),
    paidAt: Number(paidAt),
    status: Number(status),
    memo,
    expired: Number(dueAt) !== 0 && now > Number(dueAt),
  };
}

async function refreshBalance() {
  if (!state.account || !CONFIGURED) return;
  try {
    const balance = await publicClient.readContract({
      address: TOKEN,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [state.account],
    });
    state.balance = balance;
    updateWalletUi();
  } catch (error) {
    console.warn("balance refresh failed", error);
  }
}

async function refreshInvoices() {
  const container = $("my-invoices");
  if (!CONFIGURED) {
    container.innerHTML = `<div class="empty small"><p>Contract not configured.</p></div>`;
    return;
  }
  if (!state.account) {
    container.innerHTML = `<div class="empty small"><p>Connect your wallet to see invoices you created.</p></div>`;
    return;
  }

  container.innerHTML = `<div class="empty small"><p>Loading invoices…</p></div>`;

  try {
    const count = Number(
      await publicClient.readContract({
        address: CONTRACT,
        abi: AEVUM_PAY_ABI,
        functionName: "invoiceCount",
      }),
    );

    const limit = 100;
    const ids = [];
    for (let id = count; id >= 1 && ids.length < limit; id--) ids.push(id);

    const invoices = await mapLimit(ids, 6, async (id) => {
      try {
        return await readInvoice(id);
      } catch {
        return null;
      }
    });

    const mine = invoices.filter(
      (invoice) => invoice && invoice.merchant.toLowerCase() === state.account.toLowerCase(),
    );
    state.invoices = mine;
    renderInvoices(count, ids.length);
  } catch (error) {
    container.innerHTML = `<div class="empty small"><p>Could not load invoices: ${escapeHtml(
      errorMessage(error),
    )}</p></div>`;
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderInvoices(totalCount = 0, scanned = 0) {
  const container = $("my-invoices");
  if (!state.invoices.length) {
    container.innerHTML = `<div class="empty small">
      <p>No invoices yet.</p>
      <p class="muted small">Create your first invoice above. It will appear here.</p>
    </div>`;
    return;
  }

  const truncated = totalCount > scanned;
  container.innerHTML =
    state.invoices
      .map((invoice) => {
        const status = statusMeta(invoice.status);
        const canCancel = invoice.status === 0;
        const canRefund = invoice.status === 1;
        return `<article class="invoice" data-id="${invoice.id}">
          <div class="invoice-top">
            <span class="invoice-id">#${invoice.id}</span>
            <span class="status ${status.className}">${status.name}</span>
          </div>
          <div class="invoice-amount">${escapeHtml(formatAmount(invoice.amount))} <small>${CONFIG.token.symbol}</small></div>
          <p class="invoice-memo" title="${escapeHtml(invoice.memo)}">${escapeHtml(
            invoice.memo || "No memo",
          )}</p>
          <div class="invoice-meta">${escapeHtml(formatDate(invoice.createdAt))}${
            invoice.dueAt ? ` · due ${escapeHtml(formatDate(invoice.dueAt))}` : ""
          }</div>
          <div class="invoice-actions">
            <button class="btn ghost xs" data-action="view" data-id="${invoice.id}">Open</button>
            <button class="btn ghost xs" data-action="copy" data-id="${invoice.id}">Copy link</button>
            ${
              canCancel
                ? `<button class="btn danger xs" data-action="cancel" data-id="${invoice.id}">Cancel</button>`
                : ""
            }
            ${
              canRefund
                ? `<button class="btn ghost xs" data-action="refund" data-id="${invoice.id}">Refund</button>`
                : ""
            }
          </div>
        </article>`;
      })
      .join("") +
    (truncated
      ? `<p class="muted small">Showing the newest ${scanned} of ${totalCount} invoices.</p>`
      : "");
}

function renderDetail(invoice) {
  const status = statusMeta(invoice.status);
  const isMerchant = state.account && invoice.merchant.toLowerCase() === state.account.toLowerCase();
  const isPayer = state.account && invoice.payer?.toLowerCase() === state.account.toLowerCase();
  const expired = invoice.status === 0 && invoice.expired;
  const payable = invoice.status === 0 && !expired;

  const actionHtml = (() => {
    if (!CONFIGURED) return `<p class="detail-note">Contract address is not configured yet.</p>`;
    if (!payable) {
      if (invoice.status === 0 && expired) {
        return `<p class="detail-note"><strong>Expired.</strong> This invoice passed its due date and can no longer be paid.</p>`;
      }
      if (invoice.status === 1) {
        return `<p class="detail-note">Settled${invoice.paidAt ? ` on ${escapeHtml(formatDate(invoice.paidAt))}` : ""}. The merchant can still refund it.</p>`;
      }
      if (invoice.status === 3) return `<p class="detail-note">Refunded in full to the payer.</p>`;
      return `<p class="detail-note">This invoice was cancelled by the merchant.</p>`;
    }
    if (!state.account) {
      return `<button class="btn primary" id="pay-btn" type="button">Connect wallet to pay</button>
        <p class="detail-note">Or pay from a terminal with <code>node agent/pay-agent.mjs pay --id ${invoice.id}</code>.</p>`;
    }
    if (state.chainId !== CHAIN.id) {
      return `<button class="btn primary" id="pay-btn" type="button">Switch network to pay</button>`;
    }
    return `<button class="btn primary" id="pay-btn" type="button">Approve &amp; pay ${escapeHtml(
      formatAmount(invoice.amount),
    )} ${CONFIG.token.symbol}</button>
      <p class="detail-note" id="allowance-note">Checking your tUSD8 allowance…</p>`;
  })();

  $("invoice-detail").innerHTML = `<div class="detail-card">
    <div class="detail-top">
      <span class="detail-id">INVOICE #${invoice.id}</span>
      <span class="status ${status.className}">${status.name}</span>
    </div>
    <div class="detail-amount">${escapeHtml(formatAmount(invoice.amount))} <small>${
      CONFIG.token.symbol
    }</small></div>
    <p class="detail-memo">${escapeHtml(invoice.memo || "No memo")}</p>

    <dl class="detail-grid">
      <div><dt>Merchant</dt><dd><a href="${explorerAddress(
        invoice.merchant,
      )}" target="_blank" rel="noopener">${escapeHtml(invoice.merchant)}</a></dd></div>
      <div><dt>Payer</dt><dd>${
        invoice.payer
          ? `<a href="${explorerAddress(invoice.payer)}" target="_blank" rel="noopener">${escapeHtml(
              invoice.payer,
            )}</a>`
          : "—"
      }</dd></div>
      <div><dt>Created</dt><dd>${escapeHtml(formatDate(invoice.createdAt))}</dd></div>
      <div><dt>Due</dt><dd>${invoice.dueAt ? escapeHtml(formatDate(invoice.dueAt)) : "No deadline"}</dd></div>
    </dl>

    ${
      isMerchant
        ? `<p class="detail-note">You are the merchant. ${payable ? "You can cancel this invoice while it is unpaid." : ""}</p>`
        : isPayer && invoice.status === 1
          ? `<p class="detail-note">You paid this invoice.</p>`
          : ""
    }

    <div class="detail-actions">
      ${actionHtml}
      <button class="btn ghost" id="copy-link" type="button">Copy link</button>
    </div>
  </div>`;

  $("copy-link")?.addEventListener("click", () => {
    const url = `${location.origin}${location.pathname}?invoice=${invoice.id}`;
    copyText(url, `Invoice #${invoice.id} link copied`);
  });

  const payButton = $("pay-btn");
  if (payButton) {
    payButton.addEventListener("click", () => {
      if (!state.account) return connect();
      if (state.chainId !== CHAIN.id) return switchNetwork();
      return payCurrent(payButton);
    });
  }

  if (state.account && payable && walletReady()) {
    updateAllowanceNote(invoice);
  }
}

async function updateAllowanceNote(invoice) {
  try {
    const allowance = await publicClient.readContract({
      address: TOKEN,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [state.account, CONTRACT],
    });
    const note = $("allowance-note");
    if (!note) return;
    note.textContent =
      allowance >= invoice.amount
        ? `Allowance ready (${formatAmount(allowance)} ${CONFIG.token.symbol}). Confirm the payment in your wallet.`
        : `You will approve exactly ${formatAmount(invoice.amount)} ${CONFIG.token.symbol}, then confirm the payment.`;
  } catch {
    /* non-critical */
  }
}

function renderDetailError(message, id) {
  $("invoice-detail").innerHTML = `<div class="empty">
    <p>${escapeHtml(message)}</p>
    ${id ? `<p class="muted small">Invoice #${escapeHtml(id)}</p>` : ""}
  </div>`;
}

// ---------------------------------------------------------------------------
// Invoice actions
// ---------------------------------------------------------------------------

async function loadInvoice(id, { push = true } = {}) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) {
    renderDetailError("Enter a positive invoice id.");
    return;
  }
  if (!CONFIGURED) {
    renderDetailError("The contract address is not configured yet.");
    return;
  }

  $("invoice-detail").innerHTML = `<div class="empty"><p>Loading invoice #${numeric}…</p></div>`;
  try {
    const invoice = await readInvoice(numeric);
    state.current = invoice;
    renderDetail(invoice);
    if (push) {
      const url = new URL(location.href);
      url.searchParams.set("invoice", String(numeric));
      history.replaceState(null, "", url);
    }
    $("invoice-id").value = String(numeric);
  } catch (error) {
    state.current = null;
    const reason = /not found|InvoiceNotFound/i.test(errorMessage(error))
      ? `Invoice #${numeric} does not exist.`
      : `Could not load invoice #${numeric}: ${errorMessage(error)}`;
    renderDetailError(reason, numeric);
  }
}

async function createInvoice(event) {
  event.preventDefault();
  if (state.busy) return;
  if (!walletReady()) {
    if (!state.account) return connect();
    if (state.chainId !== CHAIN.id) return switchNetwork();
    return;
  }

  const amountText = $("amount").value.trim();
  const memo = $("memo").value.trim();
  const dueValue = $("due").value;

  let amount;
  try {
    amount = parseUnits(amountText, DECIMALS);
    if (amount <= 0n) throw new Error("Amount must be greater than zero");
  } catch {
    toast(`Enter a valid amount with up to ${DECIMALS} decimals`, "error");
    $("amount").focus();
    return;
  }

  let dueAt = 0n;
  if (dueValue) {
    const seconds = Math.floor(new Date(dueValue).getTime() / 1000);
    if (!Number.isFinite(seconds) || seconds <= Math.floor(Date.now() / 1000)) {
      toast("Due date must be in the future", "error");
      $("due").focus();
      return;
    }
    dueAt = BigInt(seconds);
  }

  if (new TextEncoder().encode(memo).length > 512) {
    toast("Memo is longer than the 512-byte contract limit", "error");
    return;
  }

  state.busy = true;
  const button = $("create-btn");
  setButtonBusy(button, "Confirm in wallet…");

  try {
    const { request } = await publicClient.simulateContract({
      address: CONTRACT,
      abi: AEVUM_PAY_ABI,
      functionName: "createInvoice",
      args: [amount, memo, dueAt],
      account: state.account,
    });

    const hash = await state.walletClient.writeContract(request);
    toast("Invoice transaction submitted", "pending", hash);

    const receipt = await publicClient.waitForTransactionReceipt({
      hash,
      confirmations: 1,
      timeout: 120_000,
    });

    let invoiceId = null;
    try {
      const events = parseEventLogs({
        abi: AEVUM_PAY_ABI,
        eventName: "InvoiceCreated",
        logs: receipt.logs,
      });
      invoiceId = events[0]?.args?.id ?? null;
    } catch {
      /* fall back to the count */
    }

    if (invoiceId === null) {
      const count = await publicClient.readContract({
        address: CONTRACT,
        abi: AEVUM_PAY_ABI,
        functionName: "invoiceCount",
      });
      invoiceId = count;
    }

    toast(`Invoice #${invoiceId} created`, "success", hash);
    $("create-form").reset();
    await Promise.all([refreshInvoices(), refreshBalance()]);
    await loadInvoice(invoiceId);
  } catch (error) {
    toast(errorMessage(error), "error");
  } finally {
    state.busy = false;
    resetButton(button, "Create invoice");
    updateWalletUi();
  }
}

async function payCurrent(button) {
  if (!state.current || state.busy) return;
  if (!walletReady()) {
    if (!state.account) return connect();
    if (state.chainId !== CHAIN.id) return switchNetwork();
    return;
  }

  const invoice = state.current;
  state.busy = true;
  const setLabel = (text) => {
    button.textContent = text;
    button.disabled = true;
  };

  try {
    setLabel("Checking allowance…");
    const allowance = await publicClient.readContract({
      address: TOKEN,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [state.account, CONTRACT],
    });

    let approvalHash = null;
    if (allowance < invoice.amount) {
      setLabel("Approve in wallet…");
      approvalHash = await state.walletClient.writeContract({
        address: TOKEN,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [CONTRACT, invoice.amount],
        account: state.account,
        chain: CHAIN,
      });
      toast(`Approving ${formatAmount(invoice.amount)} ${CONFIG.token.symbol}`, "pending", approvalHash);
      await publicClient.waitForTransactionReceipt({
        hash: approvalHash,
        confirmations: 1,
        timeout: 120_000,
      });
      toast("Approval confirmed", "success", approvalHash);
    }

    setLabel("Confirm payment in wallet…");
    const { request } = await publicClient.simulateContract({
      address: CONTRACT,
      abi: AEVUM_PAY_ABI,
      functionName: "payInvoice",
      args: [BigInt(invoice.id)],
      account: state.account,
    });

    const hash = await state.walletClient.writeContract(request);
    toast("Payment submitted", "pending", hash);
    await publicClient.waitForTransactionReceipt({
      hash,
      confirmations: 1,
      timeout: 120_000,
    });
    toast(`Invoice #${invoice.id} paid`, "success", hash);

    await Promise.all([refreshBalance(), refreshInvoices(), loadInvoice(invoice.id)]);
  } catch (error) {
    toast(errorMessage(error), "error");
  } finally {
    state.busy = false;
    button.disabled = false;
    button.textContent = `Approve & pay ${formatAmount(invoice.amount)} ${CONFIG.token.symbol}`;
    updateWalletUi();
  }
}

async function cancelInvoice(id) {
  if (state.busy) return;
  if (!walletReady()) return;
  if (!window.confirm(`Cancel invoice #${id}? This cannot be undone.`)) return;

  state.busy = true;
  try {
    const { request } = await publicClient.simulateContract({
      address: CONTRACT,
      abi: AEVUM_PAY_ABI,
      functionName: "cancelInvoice",
      args: [BigInt(id)],
      account: state.account,
    });
    const hash = await state.walletClient.writeContract(request);
    toast("Cancel submitted", "pending", hash);
    await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 120_000 });
    toast(`Invoice #${id} cancelled`, "success", hash);
    await Promise.all([refreshInvoices(), loadInvoice(id)]);
  } catch (error) {
    toast(errorMessage(error), "error");
  } finally {
    state.busy = false;
  }
}

async function refundInvoice(id) {
  if (state.busy) return;
  if (!walletReady()) return;
  const invoice = state.invoices.find((item) => item.id === Number(id)) ?? state.current;
  const amountText = invoice ? `${formatAmount(invoice.amount)} ${CONFIG.token.symbol}` : "the full amount";
  if (!window.confirm(`Refund ${amountText} to the payer of invoice #${id}?`)) return;

  state.busy = true;
  try {
    const { request } = await publicClient.simulateContract({
      address: CONTRACT,
      abi: AEVUM_PAY_ABI,
      functionName: "refund",
      args: [BigInt(id)],
      account: state.account,
    });
    const hash = await state.walletClient.writeContract(request);
    toast("Refund submitted", "pending", hash);
    await publicClient.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 120_000 });
    toast(`Invoice #${id} refunded`, "success", hash);
    await Promise.all([refreshInvoices(), refreshBalance(), loadInvoice(id)]);
  } catch (error) {
    toast(errorMessage(error), "error");
  } finally {
    state.busy = false;
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function wireEvents() {
  $("connect").addEventListener("click", () => {
    if (state.account) return copyText(state.account, "Wallet address copied");
    return connect();
  });
  $("switch-network").addEventListener("click", switchNetwork);
  $("create-form").addEventListener("submit", createInvoice);
  $("refresh-invoices").addEventListener("click", refreshInvoices);

  $("lookup-form").addEventListener("submit", (event) => {
    event.preventDefault();
    loadInvoice($("invoice-id").value.trim());
  });

  $("my-invoices").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const id = Number(button.dataset.id);
    switch (button.dataset.action) {
      case "view":
        loadInvoice(id);
        $("invoice-detail").scrollIntoView({ behavior: "smooth", block: "center" });
        break;
      case "copy":
        copyText(`${location.origin}${location.pathname}?invoice=${id}`, `Invoice #${id} link copied`);
        break;
      case "cancel":
        cancelInvoice(id);
        break;
      case "refund":
        refundInvoice(id);
        break;
      default:
        break;
    }
  });

  $("copy-agent").addEventListener("click", () => {
    copyText($("agent-snippet").innerText, "Agent commands copied");
  });

  if (hasWallet()) {
    window.ethereum.on?.("accountsChanged", async (accounts) => {
      if (!accounts?.length) {
        state.account = null;
        state.walletClient = null;
        state.balance = 0n;
        state.invoices = [];
        updateWalletUi();
        renderInvoices();
        $("my-invoices").innerHTML = `<div class="empty small"><p>Wallet disconnected.</p></div>`;
        return;
      }
      state.account = getAddress(accounts[0]);
      state.walletClient = createWalletClient({
        account: state.account,
        chain: CHAIN,
        transport: custom(window.ethereum),
      });
      updateWalletUi();
      await Promise.all([refreshBalance(), refreshInvoices()]);
    });

    window.ethereum.on?.("chainChanged", async () => {
      state.chainId = await readChainId();
      updateWalletUi();
      if (walletReady()) await Promise.all([refreshBalance(), refreshInvoices()]);
    });
  }
}

async function init() {
  $("network-chain").textContent = String(CHAIN.id);
  $("contract-link").textContent = CONFIGURED ? CONTRACT : "not configured";
  $("contract-link").href = CONFIGURED ? explorerAddress(CONTRACT) : "#";
  $("token-link").textContent = `${CONFIG.token.address.slice(0, 6)}…${CONFIG.token.address.slice(-4)}`;
  $("token-link").href = explorerAddress(CONFIG.token.address);

  if (!CONFIGURED) $("config-banner").classList.remove("hidden");
  if (!hasWallet()) $("wallet-banner").classList.remove("hidden");

  wireEvents();
  updateWalletUi();

  const params = new URLSearchParams(location.search);
  const deepLink = params.get("invoice");
  if (deepLink) loadInvoice(deepLink, { push: false });

  if (hasWallet() && CONFIGURED) {
    try {
      const accounts = await window.ethereum.request({ method: "eth_accounts" });
      if (accounts?.length) {
        state.account = getAddress(accounts[0]);
        state.chainId = await readChainId();
        state.walletClient = createWalletClient({
          account: state.account,
          chain: CHAIN,
          transport: custom(window.ethereum),
        });
        updateWalletUi();
        if (walletReady()) await Promise.all([refreshBalance(), refreshInvoices()]);
      }
    } catch {
      /* wallet not authorized yet */
    }
  }

  setInterval(() => {
    if (walletReady()) refreshBalance();
  }, 30_000);
}

init();
