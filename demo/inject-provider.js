// SPDX-License-Identifier: MIT
//
// Minimal EIP-1193 provider for the demo recording. Injected with Playwright's
// add_init_script before the page loads. It forwards JSON-RPC to the local
// signer bridge and behaves like a wallet that remembers prior authorization.
//
// The bridge URL can be overridden by setting window.__AEVUM_BRIDGE_URL__
// before this script runs (the recording script does that for test ports).
(() => {
  "use strict";

  const BRIDGE_URL = window.__AEVUM_BRIDGE_URL__ || "http://127.0.0.1:8547";
  const CHAIN_ID = "0xabe5";
  const AUTH_KEY = "aevum-demo-wallet-authorized";
  const listeners = new Map();
  const txLog = [];

  function readAuth() {
    try {
      return window.localStorage.getItem(AUTH_KEY) === "1";
    } catch {
      return false;
    }
  }

  function writeAuth(value) {
    try {
      if (value) window.localStorage.setItem(AUTH_KEY, "1");
      else window.localStorage.removeItem(AUTH_KEY);
    } catch {
      /* storage may be blocked; the page will simply ask to connect again */
    }
  }

  function emit(event, payload) {
    const handlers = listeners.get(event);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      try {
        handler(payload);
      } catch {
        /* a listener must not break the provider */
      }
    }
  }

  async function forward(method, params) {
    let response;
    try {
      response = await fetch(BRIDGE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
      });
    } catch {
      const error = new Error("Demo signer bridge is not running on 127.0.0.1:8547");
      error.code = 4900;
      throw error;
    }

    const payload = await response.json().catch(() => null);
    if (!payload) {
      const error = new Error("Demo signer bridge returned an invalid response");
      error.code = -32603;
      throw error;
    }
    if (payload.error) {
      const error = new Error(payload.error.message || "JSON-RPC error");
      error.code = payload.error.code;
      if (payload.error.data !== undefined) error.data = payload.error.data;
      throw error;
    }
    return payload.result;
  }

  const provider = {
    isMetaMask: true,
    isAevumDemo: true,
    chainId: CHAIN_ID,
    selectedAddress: null,

    async request({ method, params = [] } = {}) {
      if (typeof method !== "string") {
        const error = new Error("provider.request requires a method");
        error.code = -32600;
        throw error;
      }

      // Until the user explicitly connects, behave like a locked wallet.
      // This is what makes the Connect wallet step real in the recording.
      if (method === "eth_accounts" && !readAuth()) return [];

      const result = await forward(method, params);

      if (method === "eth_requestAccounts" || method === "eth_accounts") {
        if (Array.isArray(result) && result.length) {
          provider.selectedAddress = result[0];
        }
      }

      if (method === "eth_requestAccounts") {
        writeAuth(true);
        emit("connect", { chainId: CHAIN_ID });
        if (Array.isArray(result) && result.length) {
          emit("accountsChanged", result);
        }
      }

      if (method === "eth_sendTransaction") {
        const tx = params?.[0] ?? {};
        const data = typeof tx.data === "string" ? tx.data : typeof tx.input === "string" ? tx.input : "";
        txLog.push({
          hash: result,
          to: tx.to ?? null,
          selector: /^0x[0-9a-fA-F]{8}/.test(data) ? data.slice(0, 10).toLowerCase() : null,
          at: Date.now(),
        });
        window.__AEVUM_DEMO_TX_HASHES__ = txLog;
      }

      return result;
    },

    on(event, handler) {
      if (typeof handler !== "function") return provider;
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return provider;
    },

    once(event, handler) {
      const wrapped = (payload) => {
        provider.removeListener(event, wrapped);
        handler(payload);
      };
      return provider.on(event, wrapped);
    },

    removeListener(event, handler) {
      listeners.get(event)?.delete(handler);
      return provider;
    },

    off(event, handler) {
      return provider.removeListener(event, handler);
    },

    enable() {
      return provider.request({ method: "eth_requestAccounts" });
    },

    // Legacy send() shape, used by a few older dapps and kept for completeness.
    send(payloadOrMethod, paramsOrCallback) {
      if (typeof payloadOrMethod === "string") {
        return provider.request({ method: payloadOrMethod, params: paramsOrCallback ?? [] });
      }
      return provider.request(payloadOrMethod);
    },
  };

  window.ethereum = provider;
  window.__AEVUM_DEMO_PROVIDER_READY__ = true;
  if (readAuth()) {
    // No await: the app calls eth_accounts during init and will receive the
    // account from the bridge. This event is just for wallets that expect it.
    queueMicrotask(() => emit("connect", { chainId: CHAIN_ID }));
  }
})();
