// Small JSON-RPC client over fetch. Counts requests so long runs stay under the public RPC limit
// (500 requests per 5 minutes on the public Atlantic endpoint).
export class RpcError extends Error {
  constructor(method, error) {
    super(`${method}: ${error?.message ?? 'RPC error'}`);
    this.name = 'RpcError';
    this.method = method;
    this.code = error?.code;
    this.data = error?.data;
    this.rpcMessage = error?.message ?? '';
  }
}

export function createRpc(url, { timeoutMs = 20000, retries = 2 } = {}) {
  let id = 0;
  let count = 0;
  async function call(method, params = []) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      count++;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
          signal: ctl.signal,
        });
        if (res.status === 429 || res.status >= 500) {
          lastErr = new Error(`HTTP ${res.status} from RPC`);
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        const body = await res.json();
        if (body.error) throw new RpcError(method, body.error);
        return body.result;
      } catch (err) {
        if (err instanceof RpcError) throw err;
        lastErr = err;
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`${method}: ${lastErr?.message ?? 'request failed'}`);
  }
  return { call, url, requestCount: () => count };
}

/** Hostname only, so reports never carry an API key embedded in a private RPC URL. */
export function rpcHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'unparsed-url';
  }
}
