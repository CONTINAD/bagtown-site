// Snapshot every holder of each city's mint into snap/<mint>.bin + snap/<mint>.json
// Runs in a GitHub Action (Node 20+). Public RPC only; no keys.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const RPCS = (process.env.RPC_URLS || 'https://api.mainnet-beta.solana.com').split(',');
const MAX_TOWERS = Number(process.env.MAX_TOWERS || 20000);
const cities = JSON.parse(readFileSync(new URL('../cities.json', import.meta.url))).cities;
mkdirSync(new URL('../snap/', import.meta.url), { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function rpc(method, params) {
  for (let i = 0; i < 8; i++) {
    const url = RPCS[i % RPCS.length];
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const j = await r.json();
      if (j.result !== undefined) return j.result;
      console.warn(method, j.error?.message);
    } catch (e) { console.warn(method, String(e)); }
    await sleep(1500 * (i + 1));
  }
  throw new Error(method + ' failed');
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(buf) {
  let n = BigInt('0x' + Buffer.from(buf).toString('hex')); let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s;
}

async function snapCity(c) {
  const mint = c.mint;
  const acc = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const program = acc.value.owner;
  const info = acc.value.data.parsed.info;
  const decimals = info.decimals; const supply = Number(info.supply) / 10 ** decimals;

  const filters = [{ memcmp: { offset: 0, bytes: mint } }];
  if (program.startsWith('Tokenkeg')) filters.unshift({ dataSize: 165 });
  const accounts = await rpc('getProgramAccounts', [program,
    { encoding: 'base64', dataSlice: { offset: 32, length: 40 }, filters }]);

  const byOwner = new Map();
  for (const a of accounts) {
    const b = Buffer.from(a.account.data[0], 'base64');
    const amt = Number(b.readBigUInt64LE(32)) / 10 ** decimals;
    if (amt <= 0) continue;
    const k = b.subarray(0, 32).toString('hex');
    byOwner.set(k, (byOwner.get(k) || 0) + amt);
  }
  const rows = [...byOwner].sort((x, y) => y[1] - x[1]);

  // Market data + pools (pool vaults are owned by the pair account)
  let dex = null, pools = [];
  try {
    const d = await fetch('https://api.dexscreener.com/latest/dex/tokens/' + mint).then((r) => r.json());
    const pairs = (d.pairs || []).filter((p) => p.chainId === 'solana');
    pools = pairs.map((p) => p.pairAddress);
    const p = pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0] || pairs[0];
    if (p) dex = { name: p.baseToken.name, symbol: p.baseToken.symbol, priceUsd: Number(p.priceUsd),
      mcap: p.marketCap || p.fpv || null, image: p.info?.imageUrl || null, pair: p.pairAddress, dex: p.dexId };
  } catch (e) { console.warn('dexscreener', String(e)); }

  const top = rows.slice(0, MAX_TOWERS);
  const bin = Buffer.alloc(top.length * 36);
  const special = {};
  top.forEach(([hex, amt], i) => {
    const key = Buffer.from(hex, 'hex');
    key.copy(bin, i * 36); bin.writeFloatLE(amt, i * 36 + 32);
    const addr = b58(key);
    if (pools.includes(addr)) special[i] = 'pool';
  });
  // pump.fun bonding curve: the biggest holder before graduation is the curve itself
  if (!Object.keys(special).length && dex?.dex === 'pumpfun') special[0] = 'pool';

  const meta = { mint, program, decimals, supply, holders: rows.length, towers: top.length,
    heldByTowers: top.reduce((s, r) => s + r[1], 0), at: new Date().toISOString(), special, ...dex };
  writeFileSync(new URL(`../snap/${mint}.bin`, import.meta.url), bin);
  writeFileSync(new URL(`../snap/${mint}.json`, import.meta.url), JSON.stringify(meta));
  console.log(c.mint, meta.symbol, 'holders', rows.length, 'towers', top.length, 'special', special);
}

for (const c of cities) {
  try { await snapCity(c); } catch (e) { console.error(c.mint, e.message); process.exitCode = 1; }
}
