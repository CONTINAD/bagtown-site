// Live trades for one mint: websocket logs -> getTransaction -> per-owner balance deltas.
import { CONFIG } from './config.js';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58MAP = Object.fromEntries([...B58].map((c, i) => [c, BigInt(i)]));

export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}
export function b58decode(str) {
  let n = 0n;
  for (const c of str) { const v = B58MAP[c]; if (v === undefined) return null; n = n * 58n + v; }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(n & 255n); n >>= 8n; }
  return n === 0n ? out : null;
}
export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export async function rpcHttp(method, params) {
  let lastErr;
  for (const url of CONFIG.rpcHttp) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json();
      if (j.result !== undefined) return j.result;
      lastErr = j.error?.message;
    } catch (e) { lastErr = String(e); }
  }
  throw new Error(lastErr || method + ' failed');
}

/**
 * onTrade({ sig, deltas: [{ owner, delta }] }), onStatus('connecting'|'live'|'offline', detail)
 */
export function connectLive(mint, decimals, onTrade, onStatus) {
  let ws, closed = false, wsIdx = 0, retry = 0, lastMsg = 0;
  const queue = []; let busy = 0;
  const seen = new Set();
  const stat = window.__live = { msgs: 0, logs: 0, txOk: 0, txFail: 0, lastErr: '' };

  function open() {
    const url = CONFIG.rpcWs[wsIdx % CONFIG.rpcWs.length];
    onStatus('connecting');
    try { ws = new WebSocket(url); } catch { return fail(); }
    let subscribed = false;
    const t = setTimeout(() => { if (!subscribed) { try { ws.close(); } catch {} } }, 8000);
    ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe',
      params: [{ mentions: [mint] }, { commitment: 'confirmed' }] }));
    ws.onmessage = (e) => {
      lastMsg = performance.now(); stat.msgs++;
      const d = JSON.parse(e.data);
      if (d.id === 1 && d.result !== undefined) { subscribed = true; clearTimeout(t); retry = 0; onStatus('live'); return; }
      const v = d.params?.result?.value;
      if (v && !v.err) { stat.logs++; enqueue(v.signature); }
    };
    ws.onerror = () => {};
    ws.onclose = () => { clearTimeout(t); if (!closed) fail(); };
  }
  function enqueue(sig) {
    if (seen.has(sig)) return;
    seen.add(sig); if (seen.size > 4000) seen.clear();
    queue.push(sig);
    if (queue.length > CONFIG.maxQueue) queue.splice(0, queue.length - CONFIG.maxQueue);
    pump();
  }
  // Polling: works on free RPC where log subscriptions go quiet.
  let lastSig = null, pollFails = 0;
  async function poll() {
    if (closed) return;
    try {
      const opts = { limit: lastSig ? 40 : 8, commitment: 'confirmed' };
      if (lastSig) opts.until = lastSig;
      const list = await rpcHttp('getSignaturesForAddress', [mint, opts]);
      if (list.length) lastSig = list[0].signature;
      for (const x of list.reverse()) if (!x.err) enqueue(x.signature);
      pollFails = 0; stat.polls = (stat.polls || 0) + 1;
      onStatus('live');
    } catch (e) { stat.lastErr = String(e.message || e); if (++pollFails > 3) onStatus('offline'); }
    setTimeout(poll, document.hidden ? 10000 : CONFIG.pollMs);
  }
  function fail() {
    if (stat.polls) return setTimeout(open, 30000);
    onStatus('offline');
    wsIdx++; retry++;
    setTimeout(open, Math.min(20000, 1000 * 2 ** Math.min(retry, 4)));
  }
  async function pump() {
    while (busy < CONFIG.txConcurrency && queue.length) {
      const sig = queue.shift(); busy++;
      fetchTx(sig).then((t) => { if (t && t.deltas.length) onTrade(t); })
        .catch(() => {}).finally(() => { busy--; pump(); });
    }
  }
  async function fetchTx(sig) {
    let tx = null;
    for (let i = 0; i < 3 && !tx; i++) {
      tx = await rpcHttp('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed',
        maxSupportedTransactionVersion: CONFIG.maxTxVersion }]).catch((e) => { stat.lastErr = String(e.message || e); return null; });
      if (!tx) await new Promise((r) => setTimeout(r, 700));
    }
    if (!tx?.meta) { stat.txFail++; return null; }
    stat.txOk++;
    const sum = new Map();
    const add = (list, sign) => {
      for (const b of list || []) {
        if (b.mint !== mint || !b.owner) continue;
        const amt = Number(b.uiTokenAmount.amount) / 10 ** decimals;
        sum.set(b.owner, (sum.get(b.owner) || 0) + sign * amt);
      }
    };
    add(tx.meta.postTokenBalances, 1); add(tx.meta.preTokenBalances, -1);
    const deltas = [...sum].filter(([, d]) => Math.abs(d) > 1e-9).map(([owner, delta]) => ({ owner, delta }));
    return { sig, deltas, time: tx.blockTime };
  }

  // Watchdog: a quiet socket for 90s gets recycled.
  const dog = setInterval(() => {
    if (ws && ws.readyState === 1 && lastMsg && performance.now() - lastMsg > 90000) { lastMsg = 0; ws.close(); }
  }, 15000);

  if (CONFIG.rpcWs.length) open();
  poll();
  return () => { closed = true; clearInterval(dog); try { ws.close(); } catch {} };
}
