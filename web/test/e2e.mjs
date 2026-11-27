// Browser end-to-end test for the web UI (not shipped; dev verification).
// - anvil on :8547 with MockERC20 + AevumPay
// - static server on :8100 serving a copy of web/ with local config
// - headless Chromium with an injected EIP-1193 mock that forwards to anvil
// - drives create -> pay -> refund through the actual DOM

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const runtime = mkdtempSync(join(tmpdir(), "aevum-web-"));
const RPC_PORT = Number(process.env.E2E_RPC_PORT ?? 8547);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 8100);
const CDP_PORT = Number(process.env.E2E_CDP_PORT ?? 9333);
const RPC = `http://127.0.0.1:${RPC_PORT}`;
const CHROMIUM = process.env.CHROMIUM ?? "chromium";
const ANVIL = process.env.ANVIL ?? "anvil";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params = []) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result;
}

async function waitReceipt(hash, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const receipt = await rpc("eth_getTransactionReceipt", [hash]);
    if (receipt) return receipt;
    await sleep(120);
  }
  throw new Error("receipt timeout");
}

async function sendUnlocked(from, tx) {
  const hash = await rpc("eth_sendTransaction", [{ from, ...tx }]);
  return { hash, receipt: await waitReceipt(hash) };
}

function artifact(path) {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

// --- tiny ABI helpers (independent of agent lib, keeps the test honest) ---
function word(hex) {
  return hex.replace(/^0x/, "").padStart(64, "0");
}
function addrWord(addr) {
  return addr.replace(/^0x/, "").toLowerCase().padStart(64, "0");
}
function uintWord(n) {
  return BigInt(n).toString(16).padStart(64, "0");
}

async function cdpConnect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let nextId = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else {
      events.push(message);
    }
  };
  const send = (method, params = {}) => {
    const id = ++nextId;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve) => pending.set(id, resolve));
  };
  return { ws, send, events };
}

async function main() {
  rmSync(runtime, { recursive: true, force: true });
  mkdirSync(runtime, { recursive: true });
  cpSync(join(root, "web"), runtime, { recursive: true });

  const anvil = spawn(ANVIL, ["--port", String(RPC_PORT), "--chain-id", "31337", "--silent"], {
    stdio: "ignore",
  });

  const http = spawn("python3", ["-m", "http.server", String(WEB_PORT), "--bind", "127.0.0.1"], {
    cwd: runtime,
    stdio: "ignore",
  });

  const chrome = spawn(
    CHROMIUM,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${join(runtime, ".chrome-profile")}`,
      "--window-size=1440,1200",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let cdp;
  try {
    // wait for anvil
    for (let i = 0; i < 100; i++) {
      try {
        await rpc("eth_chainId");
        break;
      } catch {
        await sleep(150);
      }
    }

    const [account] = await rpc("eth_accounts");
    const tokenArtifact = artifact("contracts/out/MockERC20.sol/MockERC20.json");
    const payArtifact = artifact("contracts/out/AevumPay.sol/AevumPay.json");

    const tokenDeploy = await sendUnlocked(account, {
      data:
        tokenArtifact.bytecode.object +
        // constructor(string,string,uint8): head 3 words + tails
        // use a simple encoder inline
        (() => {
          const name = Buffer.from("tUSD8");
          const symbol = Buffer.from("tUSD8");
          const head = [
            uintWord(0x60),
            uintWord(0xa0),
            uintWord(6),
          ].join("");
          const tail1 = uintWord(name.length) + name.toString("hex").padEnd(64, "0");
          const tail2 = uintWord(symbol.length) + symbol.toString("hex").padEnd(64, "0");
          return head + tail1 + tail2;
        })(),
    });
    const tokenAddress = tokenDeploy.receipt.contractAddress;

    const payDeploy = await sendUnlocked(account, {
      data: payArtifact.bytecode.object + addrWord(tokenAddress),
    });
    const payAddress = payDeploy.receipt.contractAddress;

    // mint 1000 tUSD8 to the wallet account
    await sendUnlocked(account, {
      to: tokenAddress,
      data: "0x40c10f19" + addrWord(account) + uintWord(1000n * 10n ** 6n),
    });

    // local config for the static copy
    writeFileSync(
      join(runtime, "config.js"),
      `export const CONFIG = {
  chain: {
    id: 31337,
    idHex: "0x7a69",
    name: "Anvil Local",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrl: "${RPC}",
    explorerUrl: "http://127.0.0.1:4000",
  },
  contractAddress: "${payAddress}",
  token: { address: "${tokenAddress}", symbol: "tUSD8", decimals: 6 },
  txPath: "/tx/",
  addressPath: "/address/",
};
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export function isConfigured() { return true; }
export function explorerTx(hash) { return "http://127.0.0.1:4000/tx/" + hash; }
export function explorerAddress(address) { return "http://127.0.0.1:4000/address/" + address; }
`,
    );

    // wait for static server
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${WEB_PORT}/`);
        if (res.ok) break;
      } catch {
        await sleep(150);
      }
    }

    // connect CDP
    let pageWs = null;
    for (let i = 0; i < 100; i++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        const page = targets.find((t) => t.type === "page");
        if (page) {
          pageWs = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        /* retry */
      }
      await sleep(200);
    }
    if (!pageWs) throw new Error("chromium CDP not available");

    cdp = await cdpConnect(pageWs);
    const { send, events } = cdp;

    await send("Runtime.enable");
    await send("Log.enable");
    await send("Page.enable");

    const mock = `
      window.ethereum = {
        isMock: true,
        request: async ({ method, params }) => {
          const forward = async (m, p) => {
            const response = await fetch(${JSON.stringify(RPC)}, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: m, params: p }),
            });
            const payload = await response.json();
            if (payload.error) {
              const error = new Error(payload.error.message);
              error.code = payload.error.code;
              error.data = payload.error.data;
              throw error;
            }
            return payload.result;
          };
          if (method === "eth_requestAccounts" || method === "eth_accounts") return [${JSON.stringify(account)}];
          if (method === "eth_chainId") return "0x7a69";
          if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
          return forward(method, params);
        },
        on: () => {},
        removeListener: () => {},
      };
      window.confirm = () => true;
      window.__testErrors = [];
      window.addEventListener("error", (event) => window.__testErrors.push(String(event.message)));
      window.addEventListener("unhandledrejection", (event) => window.__testErrors.push(String(event.reason)));
    `;
    await send("Page.addScriptToEvaluateOnNewDocument", { source: mock });
    await send("Page.navigate", { url: `http://127.0.0.1:${WEB_PORT}/` });
    await sleep(3500);

    async function evaluate(expression) {
      const response = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (response.result?.exceptionDetails) {
        throw new Error(response.result.exceptionDetails.text + " " + JSON.stringify(response.result.exceptionDetails.exception?.description ?? ""));
      }
      return response.result?.result?.value;
    }

    async function waitFor(expression, label, timeout = 25000) {
      const end = Date.now() + timeout;
      let last = null;
      while (Date.now() < end) {
        last = await evaluate(expression);
        if (last) return last;
        await sleep(200);
      }
      throw new Error(`timeout waiting for ${label} (last=${last})`);
    }

    const results = [];
    const check = (name, condition, detail = "") => {
      if (!condition) throw new Error(`FAILED ${name} ${detail}`);
      results.push(name);
      console.log(`  ✓ ${name}`);
    };

    await waitFor(`document.getElementById("connect") !== null`, "dom");
    console.log("page loaded");

    // no config banner in local mode
    check(
      "config banner hidden",
      await evaluate(`document.getElementById("config-banner").classList.contains("hidden")`),
    );

    // connect
    await evaluate(`document.getElementById("connect").click()`);
    await waitFor(
      `document.getElementById("connect").textContent.includes("0xf39F") || document.getElementById("connect").textContent.includes("0xf39f")`,
      "wallet connect",
    );
    check("wallet connected", true);
    console.log("  balance:", await evaluate(`document.getElementById("balance-value").textContent`));

    // create invoice
    await evaluate(`
      document.getElementById("amount").value = "12.5";
      document.getElementById("memo").value = "Browser invoice";
      document.getElementById("create-form").requestSubmit();
    `);
    await waitFor(
      `document.getElementById("my-invoices").textContent.includes("12.5")`,
      "invoice list",
      30000,
    );
    check("invoice appears in merchant list", true);
    const invoiceId = await evaluate(
      `document.querySelector("#my-invoices .invoice")?.dataset.id`,
    );
    check("invoice id parsed", invoiceId === "1", String(invoiceId));

    // load in payer panel
    await evaluate(`
      document.getElementById("invoice-id").value = "1";
      document.getElementById("lookup-form").requestSubmit();
    `);
    await waitFor(
      `document.querySelector("#invoice-detail .detail-amount")?.textContent.includes("12.5")`,
      "invoice detail",
    );
    check(
      "detail shows memo",
      await evaluate(`document.querySelector("#invoice-detail .detail-memo").textContent.includes("Browser invoice")`),
    );

    // pay
    await evaluate(`document.getElementById("pay-btn").click()`);
    await waitFor(
      `document.querySelector("#invoice-detail .status")?.textContent.trim().toLowerCase() === "paid"`,
      "paid status",
      40000,
    );
    check("invoice paid via UI", true);
    await waitFor(
      `document.getElementById("balance-value").textContent.includes("987.5")`,
      "balance after pay",
    );
    check("balance updated after pay", true);

    // refund via list action
    await evaluate(`document.querySelector('#my-invoices button[data-action="refund"]').click()`);
    await waitFor(
      `document.querySelector("#invoice-detail .status")?.textContent.trim().toLowerCase() === "refunded"`,
      "refunded status",
      40000,
    );
    check("refund via UI", true);
    await waitFor(
      `document.getElementById("balance-value").textContent.includes("1,000") || document.getElementById("balance-value").textContent.includes("1000")`,
      "balance after refund",
    );
    check("balance restored after refund", true);

    const pageErrors = await evaluate(`window.__testErrors`);
    check("no page errors", Array.isArray(pageErrors) && pageErrors.length === 0, JSON.stringify(pageErrors));

    const consoleErrors = events.filter(
      (event) =>
        (event.method === "Runtime.exceptionThrown") ||
        (event.method === "Log.entryAdded" && event.params?.entry?.level === "error") ||
        (event.method === "Runtime.consoleAPICalled" && event.params?.type === "error"),
    );
    check("no console errors", consoleErrors.length === 0, JSON.stringify(consoleErrors).slice(0, 600));

    // screenshot (clear toasts, top of page)
    await evaluate(`document.getElementById("toasts").innerHTML = ""; window.scrollTo(0, 0);`);
    await sleep(400);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(
      join(runtime, "web-e2e.png"),
      Buffer.from(shot.result.data, "base64"),
    );
    console.log(`screenshot: ${join(runtime, "web-e2e.png")}`);

    console.log(`\nAll ${results.length} browser checks passed.`);
  } finally {
    cdp?.ws?.close();
    chrome.kill("SIGKILL");
    http.kill("SIGTERM");
    anvil.kill("SIGTERM");
    await sleep(500);
    if (!process.env.KEEP_WEB_E2E) rmSync(runtime, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("\nWEB E2E FAILED:", error.message);
  console.error("Requires: anvil + chromium on PATH (or ANVIL=/path CHROMIUM=/path).");
  process.exitCode = 1;
});
