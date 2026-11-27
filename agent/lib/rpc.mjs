// SPDX-License-Identifier: MIT
// Minimal JSON-RPC 2.0 client with timeouts and transport-level retries.

export class RpcError extends Error {
  constructor(message, { code = null, data = null, method = null } = {}) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
    this.method = method;
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Rpc {
  constructor(url, { timeoutMs = 30_000, retries = 2, label = "rpc" } = {}) {
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this.label = label;
    this.nextId = 1;
  }

  async request(method, params = []) {
    let lastError = null;

    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const response = await fetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!response.ok) {
          const text = await response.text().catch(() => "");
          lastError = new RpcError(
            `${this.label}: HTTP ${response.status} ${text.slice(0, 200)}`.trim(),
            { method },
          );
          if (response.status === 429 || response.status >= 500) {
            await sleep(400 * (attempt + 1));
            continue;
          }
          throw lastError;
        }

        const payload = await response.json();
        if (payload.error) {
          throw new RpcError(
            `${this.label}: ${payload.error.message ?? "JSON-RPC error"}`,
            { code: payload.error.code, data: payload.error.data ?? null, method },
          );
        }
        return payload.result;
      } catch (error) {
        if (error instanceof RpcError && !/HTTP (429|5\d\d)/.test(error.message)) throw error;
        lastError = error;
        if (attempt < this.retries) await sleep(400 * (attempt + 1));
      }
    }

    throw lastError instanceof RpcError
      ? lastError
      : new RpcError(`${this.label}: ${lastError?.message ?? "request failed"}`, { method });
  }
}
