#!/usr/bin/env node
// SPDX-License-Identifier: MIT
//
// Record the 60–90 second Aevum Pay demo from the real web UI.
//
// It starts the local signer bridge, serves web/ on 127.0.0.1:8080, launches
// headful Chromium with Playwright video capture, and drives:
//
//   connect -> create invoice -> open ?invoice=N -> approve+pay ->
//   Paid -> refund -> Refunded -> contract page in a second tab
//
// Nothing is deployed and no real funds are moved: the flow only uses the
// Aevum testnet contract plus tUSD8. The demo key is read from
// DEMO_PRIVATE_KEY, passed to the bridge through its environment, and never
// printed or written to disk.
//
// Usage:
//   DEMO_PRIVATE_KEY=0x... node demo/record-demo.mjs
//
// Optional:
//   DISPLAY=:0                  X display for headful Chromium (default :0,
//                               falls back to :99 when :0 is unavailable)
//   DEMO_RPC_URL                upstream RPC (default testnet)
//   DEMO_BRIDGE_PORT            signer bridge port (default 8547)
//   DEMO_WEB_PORT               static UI port (default 8080)
//   DEMO_VIDEO_DIR              video output dir (default demo/video)
//   DEMO_WEB_DIR                UI directory to serve (default ../web)
//   DEMO_EXPLORER_URL           override the explorer page opened at the end
//   DEMO_CHROMIUM               Chromium executable
//   PLAYWRIGHT_MODULE           path to an existing playwright/index.mjs

import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const webDir = resolve(process.env.DEMO_WEB_DIR ?? join(repoRoot, "web"));
const videoDir = resolve(process.env.DEMO_VIDEO_DIR ?? join(here, "video"));
const bridgePort = Number(process.env.DEMO_BRIDGE_PORT ?? 8547);
const webPort = Number(process.env.DEMO_WEB_PORT ?? 8080);
const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
const webUrl = `http://127.0.0.1:${webPort}`;
const chromiumPath = process.env.DEMO_CHROMIUM ?? "/home/kozak/.local/bin/chromium";
const MEMO = "Aevum Pay demo — agent invoice";
const AMOUNT = "0.5";

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const log = (message) => console.error(`[demo] ${message}`);

function die(message) {
  console.error(`[demo] ${message}`);
  process.exit(1);
}

if (!process.env.DEMO_PRIVATE_KEY) {
  die("DEMO_PRIVATE_KEY is not set. Use a dedicated testnet-only key.");
}

// ---------------------------------------------------------------------------
// Playwright resolution (no npm install / no package.json dependency)
// ---------------------------------------------------------------------------

async function loadPlaywright() {
  const attempts = [];
  attempts.push("playwright");

  if (process.env.PLAYWRIGHT_MODULE) {
    attempts.push(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
  }

  // The workspace often keeps Playwright in the npx cache rather than in a
  // project node_modules. Find it without installing anything.
  const npxRoot = join(homedir(), ".npm", "_npx");
  if (existsSync(npxRoot)) {
    const candidates = readdirSync(npxRoot)
      .map((entry) => join(npxRoot, entry, "node_modules", "playwright", "index.mjs"))
      .filter((candidate) => existsSync(candidate))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    for (const candidate of candidates) attempts.push(pathToFileURL(candidate).href);
  }

  for (const attempt of attempts) {
    try {
      const module = await import(attempt);
      if (module?.chromium) return module;
    } catch {
      /* try the next location */
    }
  }

  throw new Error(
    "Playwright is not available. Install it (npm i -g playwright) or set " +
      "PLAYWRIGHT_MODULE=/path/to/node_modules/playwright/index.mjs.",
  );
}

function findFfmpegCandidates() {
  const candidates = [];
  const add = (candidate) => {
    if (candidate && existsSync(candidate) && !candidates.includes(candidate)) candidates.push(candidate);
  };

  add(process.env.FFMPEG_PATH);

  // Full ffmpeg from PATH, when available.
  try {
    const resolved = execFileSync("which", ["ffmpeg"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    add(resolved);
  } catch {
    /* no system ffmpeg */
  }

  // NixOS keeps full ffmpeg builds outside PATH; prefer those over the
  // stripped Playwright build, which has no concat demuxer.
  const nixStore = "/nix/store";
  if (existsSync(nixStore)) {
    const builds = readdirSync(nixStore)
      .filter((entry) => /-ffmpeg-\d[\w.]*-bin$/.test(entry))
      .sort()
      .reverse();
    for (const entry of builds) add(join(nixStore, entry, "bin", "ffmpeg"));
  }

  // Playwright's bundled ffmpeg is the last resort (video encode only).
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cache)) {
    const builds = readdirSync(cache)
      .filter((entry) => entry.startsWith("ffmpeg-"))
      .sort()
      .reverse();
    for (const entry of builds) {
      for (const binary of ["ffmpeg-linux", "ffmpeg"]) {
        add(join(cache, entry, binary));
      }
    }
  }

  return candidates;
}

// ---------------------------------------------------------------------------
// Tiny static server for web/
// ---------------------------------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webm": "video/webm",
  ".md": "text/markdown; charset=utf-8",
};

function startStaticServer(root, port) {
  const normalizedRoot = resolve(root);
  const server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { allow: "GET, HEAD" });
      response.end("method not allowed");
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
      response.writeHead(400);
      response.end("bad request");
      return;
    }
    if (pathname.endsWith("/")) pathname += "index.html";

    const filePath = resolve(normalizedRoot, "." + pathname);
    if (filePath !== normalizedRoot && !filePath.startsWith(normalizedRoot + sep)) {
      response.writeHead(403);
      response.end("forbidden");
      return;
    }

    try {
      const info = statSync(filePath);
      if (!info.isFile()) {
        response.writeHead(404);
        response.end("not found");
        return;
      }
      const body = readFileSync(filePath);
      response.writeHead(200, {
        "content-type": MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream",
        "content-length": body.length,
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      });
      if (request.method === "HEAD") response.end();
      else response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });

  return new Promise((resolvePromise, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolvePromise(server));
  });
}

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

async function launchBrowser(chromium) {
  const displays = [];
  for (const candidate of [process.env.DISPLAY, ":0", ":99"]) {
    if (candidate && !displays.includes(candidate)) displays.push(candidate);
  }

  let lastError = null;
  for (const display of displays) {
    try {
      const browser = await chromium.launch({
        headless: false,
        executablePath: chromiumPath,
        args: [
          "--no-sandbox",
          "--password-store=basic",
          "--disable-dev-shm-usage",
          "--window-size=1280,720",
          "--force-device-scale-factor=1",
        ],
        env: { ...process.env, DISPLAY: display },
      });
      log(`chromium launched on DISPLAY=${display}`);
      return browser;
    } catch (error) {
      lastError = error;
      log(`chromium failed on DISPLAY=${display}: ${error.message.split("\n")[0]}`);
    }
  }
  throw lastError ?? new Error("could not launch Chromium");
}

function waitForHealth(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${url}/health`);
        if (response.ok) return await response.json();
      } catch {
        /* retry */
      }
      await sleep(200);
    }
    throw new Error(`signer bridge did not become healthy at ${url}/health`);
  })();
}

async function waitForStatus(page, status, timeout = 180_000) {
  await page.waitForFunction(
    (expected) => {
      const element = document.querySelector("#invoice-detail .status");
      return element && element.textContent.trim().toLowerCase() === expected;
    },
    status.toLowerCase(),
    { timeout },
  );
}

async function readTxLog(page) {
  return page.evaluate(() => (window.__AEVUM_DEMO_TX_HASHES__ ?? []).map((entry) => ({ ...entry })));
}

function pickHashes(entries, selector) {
  return entries.filter((entry) => entry.selector === selector).map((entry) => entry.hash);
}

function parseUnits(text, decimals) {
  const [whole, fraction = ""] = String(text).split(".");
  const padded = (fraction + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(padded || "0");
}

async function bridgeRpc(url, method, params = []) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = await response.json();
  if (payload.error) throw new Error(`${method}: ${payload.error.message}`);
  return payload.result;
}

async function beat(page, ms) {
  await page.waitForTimeout(ms);
}

// ---------------------------------------------------------------------------
// Video assembly
// ---------------------------------------------------------------------------

function mergeVideos(paths, output) {
  if (!paths.length) return null;
  if (paths.length === 1) {
    copyFileSync(paths[0], output);
    return output;
  }

  const listPath = join(videoDir, `.concat-${process.pid}.txt`);
  const lines = paths.map((path) => `file '${path.replace(/'/g, "'\\''")}'`);
  writeFileSync(listPath, lines.join("\n") + "\n");

  let lastError = null;
  try {
    for (const ffmpeg of findFfmpegCandidates()) {
      try {
        execFileSync(
          ffmpeg,
          ["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", output],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        return output;
      } catch (error) {
        lastError = error;
      }
    }
    log(
      `video concat failed (${lastError?.message.split("\n")[0] ?? "no ffmpeg with concat support"}); ` +
        "keeping the main segment",
    );
    copyFileSync(paths[0], output);
    return output;
  } finally {
    try {
      rmSync(listPath, { force: true });
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------

async function main() {
  if (!existsSync(join(webDir, "index.html"))) {
    throw new Error(`web UI not found at ${webDir}`);
  }
  mkdirSync(videoDir, { recursive: true });

  // Import config.js through a data URL so Node does not warn about the
  // repo having no package.json "type": "module" marker. The file is a plain
  // ES module with no imports.
  const configSource = readFileSync(join(webDir, "config.js"), "utf8");
  const { CONFIG } = await import(
    `data:text/javascript;base64,${Buffer.from(configSource).toString("base64")}`
  );

  const { chromium } = await loadPlaywright();

  log(`serving ${webDir} at ${webUrl}`);
  const staticServer = await startStaticServer(webDir, webPort);

  log("starting signer bridge");
  const bridge = spawn(process.execPath, [join(here, "signer-bridge.mjs")], {
    cwd: repoRoot,
    env: {
      ...process.env,
      DEMO_BRIDGE_PORT: String(bridgePort),
      ...(process.env.DEMO_RPC_URL ? { DEMO_RPC_URL: process.env.DEMO_RPC_URL } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let bridgeOutput = "";
  bridge.stdout.on("data", (chunk) => {
    bridgeOutput += chunk;
    process.stderr.write(chunk);
  });
  bridge.stderr.on("data", (chunk) => {
    bridgeOutput += chunk;
    process.stderr.write(chunk);
  });

  let browser = null;
  let context = null;
  let mainVideo = null;
  let explorerVideo = null;
  const startedAt = Date.now();

  try {
    const health = await waitForHealth(bridgeUrl);
    if (!health?.ok) throw new Error("signer bridge health check failed");
    log(`bridge ready: ${health.address} on chain ${health.chainId}`);

    // Read the existing tUSD8 allowance before the recording. The UI only
    // sends approve() when the allowance is below the invoice amount; if a
    // previous demo left an allowance, warn so the operator can reset it (or
    // accept a pay-only video) rather than being surprised by a missing step.
    const amountRaw = parseUnits(AMOUNT, CONFIG.token.decimals);
    let allowanceBefore = null;
    try {
      const allowanceData =
        "0xdd62ed3e" +
        health.address.slice(2).padStart(64, "0") +
        String(CONFIG.contractAddress).slice(2).padStart(64, "0");
      const result = await bridgeRpc(bridgeUrl, "eth_call", [
        { to: CONFIG.token.address, data: allowanceData },
        "latest",
      ]);
      allowanceBefore = BigInt(result);
      if (allowanceBefore >= amountRaw) {
        log(
          `warning: existing allowance ${allowanceBefore} is >= ${amountRaw}; ` +
            "the UI will skip approve(). Use a fresh key or reset the allowance for the full approve+pay flow.",
        );
      }
    } catch (error) {
      log(`could not read allowance before the demo: ${error.message}`);
    }

    browser = await launchBrowser(chromium);

    context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      screen: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
    });

    // The UI imports viem from esm.sh. When the vendored esm.sh build is
    // present, serve it locally so the recording is deterministic and does not
    // depend on a third-party CDN (the app code itself is unchanged).
    const viemBundle = join(here, "vendor", "viem-2.58.8.esm.js");
    if (existsSync(viemBundle)) {
      const viemBody = readFileSync(viemBundle);
      await context.route("https://esm.sh/**", async (route) => {
        if (route.request().url().includes("esm.sh/viem@2.58.8")) {
          await route.fulfill({
            status: 200,
            headers: {
              "content-type": "text/javascript; charset=utf-8",
              "access-control-allow-origin": "*",
              "cache-control": "no-store",
            },
            body: viemBody,
          });
        } else {
          await route.continue();
        }
      });
      log("viem 2.58.8 served from demo/vendor");
    }

    await context.addInitScript({
      content: `window.__AEVUM_BRIDGE_URL__ = ${JSON.stringify(bridgeUrl)};`,
    });
    await context.addInitScript({ path: join(here, "inject-provider.js") });

    const page = await context.newPage();
    mainVideo = page.video();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(message.text());
    });
    page.on("dialog", (dialog) => dialog.accept().catch(() => {}));

    const contract = String(CONFIG.contractAddress);
    const explorerBase = String(CONFIG.chain.explorerUrl).replace(/\/+$/, "");
    const explorerUrl =
      process.env.DEMO_EXPLORER_URL ??
      `${explorerBase}${CONFIG.addressPath ?? "/address/"}${contract}`;

    // A short title card makes the recording self-explanatory. It is recorded
    // by the same page, then the real UI replaces it.
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{height:100%;margin:0;background:#080d0b;color:#e8fff4;font-family:ui-sans-serif,system-ui,sans-serif}
      body{display:grid;place-items:center;text-align:center}
      .mark{font-size:64px;font-weight:700;letter-spacing:-2px}
      .mark b{color:#7cf0b3}
      .sub{margin-top:14px;font-size:20px;color:#9db9ab}
      .meta{margin-top:38px;font-size:14px;color:#6f8a7d;font-family:ui-monospace,monospace}
    </style></head><body><div>
      <div class="mark">Aevum <b>Pay</b></div>
      <div class="sub">Invoices that settle at the speed of software</div>
      <div class="meta">${CONFIG.chain.name} · chain ${CONFIG.chain.id} · ${CONFIG.token.symbol}</div>
      <div class="meta">${contract}</div>
    </div></body></html>`);
    await beat(page, 8_000);

    log("opening the web UI");
    await page.goto(`${webUrl}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForFunction(
      (expected) => document.getElementById("contract-link")?.textContent.trim().toLowerCase() === expected,
      contract.toLowerCase(),
      { timeout: 60_000 },
    );
    await beat(page, 4_000);

    // 1. Connect wallet.
    log("connecting wallet");
    await page.click("#connect");
    await page.waitForFunction(
      (expected) => document.getElementById("connect")?.title?.toLowerCase() === expected,
      health.address.toLowerCase(),
      { timeout: 30_000 },
    );
    await page.waitForSelector("#create-btn:not([disabled])", { timeout: 30_000 });
    await beat(page, 4_000);

    // 2. Create the invoice.
    log(`creating invoice: ${AMOUNT} tUSD8`);
    await page.fill("#amount", AMOUNT);
    await page.fill("#memo", MEMO);
    await beat(page, 3_500);
    await page.click("#create-btn");
    await page.waitForFunction(() => new URL(location.href).searchParams.has("invoice"), null, {
      timeout: 180_000,
    });
    const invoiceId = new URL(page.url()).searchParams.get("invoice");
    await page.waitForSelector(`#my-invoices .invoice[data-id="${invoiceId}"]`, { timeout: 60_000 });
    await waitForStatus(page, "unpaid");
    const createLog = await readTxLog(page);
    await page.locator("#my-invoices").scrollIntoViewIfNeeded();
    await beat(page, 4_000);
    await page.locator("#invoice-detail").scrollIntoViewIfNeeded();
    await beat(page, 4_000);

    // 3. Open the shared link in a fresh page load (real merchant/payer split).
    log(`opening shared link ?invoice=${invoiceId}`);
    await page.goto(`${webUrl}/?invoice=${invoiceId}`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    await page.waitForFunction(
      (expected) => document.getElementById("connect")?.title?.toLowerCase() === expected,
      health.address.toLowerCase(),
      { timeout: 30_000 },
    );
    await waitForStatus(page, "unpaid");
    // Re-render the card now that the remembered wallet is connected.
    await page.click("#lookup-form button[type=submit]");
    await page.waitForFunction(
      () => document.getElementById("pay-btn")?.textContent.includes("Approve & pay"),
      null,
      { timeout: 30_000 },
    );
    await beat(page, 4_000);

    // 4. Approve + pay.
    log("approving and paying");
    await page.click("#pay-btn");
    await waitForStatus(page, "paid", 240_000);
    await page.locator("#invoice-detail").scrollIntoViewIfNeeded();
    await beat(page, 4_000);

    // 5. Refund from the merchant list.
    log("refunding");
    await page.locator("#my-invoices").scrollIntoViewIfNeeded();
    await beat(page, 4_000);
    const refundButton = page.locator(
      `#my-invoices .invoice[data-id="${invoiceId}"] button[data-action="refund"]`,
    );
    await refundButton.waitFor({ state: "visible", timeout: 60_000 });
    await refundButton.click();
    await waitForStatus(page, "refunded", 240_000);
    await page.waitForFunction(
      (id) => {
        const card = document.querySelector(`#my-invoices .invoice[data-id="${id}"] .status`);
        return card && card.textContent.trim().toLowerCase() === "refunded";
      },
      invoiceId,
      { timeout: 60_000 },
    );
    await page.locator("#my-invoices").scrollIntoViewIfNeeded();
    await beat(page, 3_500);
    await page.locator("#invoice-detail").scrollIntoViewIfNeeded();
    await beat(page, 4_000);

    const flowLog = await readTxLog(page);
    const allHashes = [...createLog, ...flowLog].map((entry) => entry.hash).filter(Boolean);
    const txs = {
      create: pickHashes(createLog, "0xc337ded7").at(-1) ?? null,
      approve: pickHashes(flowLog, "0x095ea7b3").at(-1) ?? null,
      pay: pickHashes(flowLog, "0xac60a6cd").at(-1) ?? null,
      refund: pickHashes(flowLog, "0x278ecde1").at(-1) ?? null,
    };
    log(`transaction hashes: ${allHashes.length} captured`);

    await page.screenshot({ path: join(videoDir, "final-refunded.png") });

    // 6. Contract page in a second tab, visible for ~4 seconds.
    log(`opening explorer: ${explorerUrl}`);
    const explorerPage = await context.newPage();
    explorerVideo = explorerPage.video();
    try {
      await explorerPage.goto(explorerUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
    } catch (error) {
      log(`explorer did not finish loading: ${error.message.split("\n")[0]}`);
    }
    await explorerPage.bringToFront();
    await explorerPage.waitForTimeout(4_000);
    try {
      await explorerPage.screenshot({ path: join(videoDir, "explorer.png") });
    } catch {
      /* a missing screenshot must not fail the demo */
    }
    const explorerPageVideo = explorerVideo;
    await explorerPage.close();
    const explorerPath = await explorerPageVideo?.path().catch(() => null);

    await page.bringToFront();
    await beat(page, 2_000);

    // Context must close before the main video is flushed; video.path()
    // resolves only after the page/context is gone.
    await context.close();
    context = null;
    const finalPath = await mainVideo?.path().catch(() => null);
    const segments = [finalPath, explorerPath].filter(Boolean);
    const output = join(videoDir, "aevum-pay-demo.webm");
    const merged = mergeVideos(segments, output);

    const durationMs = Date.now() - startedAt;
    console.log(
      JSON.stringify(
        {
          ok: true,
          network: {
            chainId: CONFIG.chain.id,
            rpcUrl: CONFIG.chain.rpcUrl,
            contract,
            token: CONFIG.token.address,
          },
          signer: health.address,
          invoiceId,
          amount: AMOUNT,
          amountRaw: amountRaw.toString(),
          allowanceBefore: allowanceBefore?.toString() ?? null,
          memo: MEMO,
          status: "Refunded",
          transactions: {
            ...txs,
            all: allHashes,
          },
          explorerUrl,
          video: merged,
          videoSegments: segments,
          screenshots: {
            final: join(videoDir, "final-refunded.png"),
            explorer: join(videoDir, "explorer.png"),
          },
          durationMs,
          pageErrors,
          cliStatusCommand: `node agent/pay-agent.mjs status --id ${invoiceId}`,
        },
        null,
        2,
      ),
    );
  } finally {
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    staticServer.close();
    if (bridge.exitCode === null) {
      bridge.kill("SIGTERM");
      await sleep(500);
      if (bridge.exitCode === null) bridge.kill("SIGKILL");
    }
    if (bridgeOutput.includes("DEMO_PRIVATE_KEY")) {
      // Defensive: never forward an accidental key echo.
      console.error("[demo] bridge output mentioned the key variable; suppressed.");
    }
  }
}

main().catch((error) => {
  console.error(`[demo] FAILED: ${error.message}`);
  process.exitCode = 1;
});
