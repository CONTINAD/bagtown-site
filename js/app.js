import * as THREE from 'three';
import { City, FLOOR } from './city.js';
import { connectLive, b58encode, b58decode, toHex, rpcHttp } from './live.js';
import { CONFIG } from './config.js';

const $ = (id) => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const isPhone = matchMedia('(max-width: 820px)').matches;
const lowPower = isPhone || (navigator.hardwareConcurrency || 8) <= 4;

const fmt = (n) => {
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e10 ? 1 : 2).replace(/\.0+$/, '') + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.0+$/, '') + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
  if (a >= 1) return n.toFixed(0);
  return n.toPrecision(2);
};
const usd = (n) => n == null ? '–' : '$' + fmt(n);
const int = (n) => Math.round(n).toLocaleString('en-US');
const short = (a) => a.slice(0, 4) + '…' + a.slice(-4);
const pct = (x) => x >= 0.1 ? x.toFixed(1) + '%' : x >= 0.001 ? x.toFixed(3) + '%' : '<0.001%';
const ago = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

const city = new City($('city'), { lowPower, reducedMotion });
let S = null;           // state for the current town
let stopLive = null;

// ---------------------------------------------------------------- load
async function loadTown(mint) {
  const [meta, buf] = await Promise.all([
    fetch(`snap/${mint}.json`, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('meta'); return r.json(); }),
    fetch(`snap/${mint}.bin`, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error('bin'); return r.arrayBuffer(); }),
  ]);
  const n = buf.byteLength / 36, dv = new DataView(buf), bytes = new Uint8Array(buf);
  const amounts = new Float64Array(n), owners = new Array(n), index = new Map();
  for (let i = 0; i < n; i++) {
    amounts[i] = dv.getFloat32(i * 36 + 32, true);
    const hex = toHex(bytes.subarray(i * 36, i * 36 + 32));
    owners[i] = hex; index.set(hex, i);
  }
  return { meta, amounts, owners, index, addr: new Map(), trades: 0, residents: meta.holders };
}
const addrOf = (i) => {
  if (!S.addr.has(i)) {
    const hex = S.owners[i]; const b = new Uint8Array(32);
    for (let k = 0; k < 32; k++) b[k] = parseInt(hex.substr(k * 2, 2), 16);
    S.addr.set(i, b58encode(b));
  }
  return S.addr.get(i);
};

async function start(mint) {
  stopLive?.(); clearLabels();
  $('loader').classList.remove('done');
  try { S = await loadTown(mint); } catch (e) {
    $('loader').classList.add('error');
    $('loader').querySelector('span').textContent = 'The census for this town is missing. Try the other preview city.';
    return;
  }
  S.mint = mint;
  const sym = S.meta.symbol || 'TOKEN';
  document.title = `Bagtown: $${sym} has ${int(S.meta.holders)} residents`;
  $('sResidents').textContent = int(S.meta.holders);
  $('sMcap').textContent = usd(S.meta.mcap);
  $('sTrades').textContent = '0';
  $('census').textContent = `Census ${ago(S.meta.at)}: ${int(S.meta.holders)} wallets, the top ${int(S.meta.towers)} drawn as buildings.`;
  $('logList').innerHTML = '<li class="empty">Waiting for the first trade.</li>';
  hideCard(); $('findMsg').textContent = '';

  const { radius } = city.build(S.amounts, S.meta.special);
  S.radius = radius;
  intro(radius);
  $('loader').classList.add('done');
  makeLabels();

  stopLive = connectLive(mint, S.meta.decimals, onTrade, onStatus);
  pollMarket();

  const w = qs.get('w');
  if (w) setTimeout(() => findWallet(w, true), reducedMotion ? 50 : 3400);
}

function intro(R) {
  const cam = city.camera, ctl = city.controls;
  const far = isPhone ? 3.1 : 2.05;
  const az = 0.78, polar = isPhone ? 0.92 : 0.98;
  ctl.target.set(0, 0, 0);
  const end = new THREE.Vector3(R * far * Math.sin(polar) * Math.sin(az), R * far * Math.cos(polar), R * far * Math.sin(polar) * Math.cos(az));
  ctl.minDistance = 4; ctl.maxDistance = R * 6;
  if (reducedMotion) { cam.position.copy(end); return; }
  cam.position.set(0.01, R * far * 1.35, 0.02);
  city.tween(end, new THREE.Vector3(0, 0, 0), 3.4);
  city.userActive = performance.now() - 8000;
}

// ---------------------------------------------------------------- labels
const LBL = [];
const pops = [];
function clearLabels() { $('labels').innerHTML = ''; LBL.length = 0; pops.length = 0; }
function makeLabels() {
  const special = S.meta.special || {};
  const picks = [];
  if (special[0]) picks.push({ i: 0, title: 'The pool', sub: `${pct(S.amounts[0] / S.meta.supply * 100)} of supply` });
  let n = 0;
  for (let i = 0; i < S.amounts.length && n < (isPhone ? 1 : 3); i++) {
    if (special[i]) continue;
    picks.push({ i, title: `Plot ${i + 1}`, sub: `${fmt(S.amounts[i])} $${S.meta.symbol}` }); n++;
  }
  for (const p of picks) addLabel(p);
}
function addLabel({ i, title, sub, you }) {
  const el = document.createElement('div');
  el.className = 'callout' + (you ? ' you' : '');
  el.innerHTML = `<div class="stem"></div><div class="txt"><b></b><span></span></div>`;
  el.querySelector('b').textContent = title; el.querySelector('span').textContent = sub;
  $('labels').append(el);
  const L = { i, el, you }; LBL.push(L); return L;
}
const v3 = new THREE.Vector3();
let uiRects = [], uiT = 0;
const underUI = (x, y) => uiRects.some((r) => x > r.left - 40 && x < r.right + 40 && y > r.top - 30 && y < r.bottom + 70);
function placeLabels() {
  if (performance.now() - uiT > 500) {
    uiT = performance.now();
    uiRects = ['.wordmark', '.tag', '.cityline', '.stats', '.find', '.log', '.card'].map((q) => document.querySelector(q))
      .filter((el) => el && !el.hidden).map((el) => el.getBoundingClientRect());
  }
  const placed = [];
  for (const L of [...LBL].sort((a, b) => (b.you ? 1 : 0) - (a.you ? 1 : 0))) {
    const p = city.project(city.topOf(L.i, v3));
    let show = !p.behind && city.h[L.i] >= city.hTarget[L.i] * 0.9;
    if (show && placed.some((q) => Math.abs(q.x - p.x) < 120 && Math.abs(q.y - p.y) < 44)) show = false;
    if (show && !L.you && underUI(p.x, p.y - 50)) show = false;
    if (show) placed.push(p);
    L.el.style.opacity = show ? 1 : 0;
    L.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
  }
  const now = performance.now();
  for (let k = pops.length - 1; k >= 0; k--) {
    const P = pops[k]; const age = (now - P.t0) / 2400;
    if (age >= 1) { P.el.remove(); pops.splice(k, 1); continue; }
    const p = city.project(city.topOf(P.i, v3));
    P.el.style.opacity = p.behind || underUI(p.x, p.y - 20) ? 0 : Math.min(1, (1 - age) * 2.2);
    P.el.style.transform = `translate(${p.x}px, ${p.y - 10 - age * 34}px) translate(-50%, -100%)`;
  }
}
function pop(i, text, sell) {
  if (pops.length > (isPhone ? 3 : 6)) { pops[0].el.remove(); pops.shift(); }
  const el = document.createElement('div');
  el.className = 'pop' + (sell ? ' sell' : ''); el.textContent = text;
  $('labels').append(el); pops.push({ i, el, t0: performance.now() });
}

// ---------------------------------------------------------------- live
function onStatus(s) {
  const el = $('status');
  el.classList.toggle('live', s === 'live');
  el.querySelector('span').textContent = s === 'live' ? 'Live' : s === 'connecting' ? 'Connecting' : 'Reconnecting';
}
function onTrade({ deltas }) {
  if (!S) return;
  S.trades++; $('sTrades').textContent = int(S.trades);
  for (const { owner, delta } of deltas) {
    const b = b58decode(owner); if (!b) continue;
    const hex = toHex(b);
    let i = S.index.get(hex);
    if (i !== undefined && city.isPool[i]) continue;
    const sym = S.meta.symbol;
    if (i === undefined) {
      if (delta <= 0) continue;           // a seller outside the drawn town
      i = city.addResident(delta);
      if (i < 0) continue;
      S.owners[i] = hex; S.index.set(hex, i); S.amounts[i] = delta; S.addr.set(i, owner);
      S.residents++; $('sResidents').textContent = int(S.residents);
      logLine(true, delta, owner, `New resident on plot ${int(i + 1)}`);
    } else {
      const before = city.amount[i]; const after = Math.max(0, before + delta);
      S.amounts[i] = after;
      const f0 = city.floors(i);
      city.setAmount(i, after);
      const f1 = after > 0 ? city.floors(i) : 0;
      if (after <= 0) { logLine(false, delta, owner, `Plot ${int(i + 1)} sold out. Lot vacant`); S.residents--; $('sResidents').textContent = int(S.residents); }
      else if (f1 !== f0) logLine(delta > 0, delta, owner, `Plot ${int(i + 1)} ${delta > 0 ? 'up' : 'down'} to ${f1} floor${f1 === 1 ? '' : 's'}`);
      else logLine(delta > 0, delta, owner, `Plot ${int(i + 1)} ${delta > 0 ? 'topped up' : 'trimmed'}`);
    }
    city.flash(i, 2600, Math.min(1, Math.log10(1 + Math.abs(delta) / S.meta.supply * 1e5) / 4));
    pop(i, `${delta > 0 ? '+' : '−'}${fmt(Math.abs(delta))}`, delta < 0);
    if (i === city.selIdx || i === city.youIdx) showCard(i);
  }
}
function logLine(up, delta, owner, msg) {
  const list = $('logList');
  list.querySelector('.empty')?.remove();
  const li = document.createElement('li');
  li.className = (up ? 'up' : 'down') + (reducedMotion ? '' : ' fresh');
  li.innerHTML = `<span class="amt"></span><span class="msg"></span>`;
  li.querySelector('.amt').textContent = `${delta > 0 ? '+' : '−'}${fmt(Math.abs(delta))}`;
  const m = li.querySelector('.msg'); m.textContent = msg;
  const s = document.createElement('small'); s.textContent = short(owner); m.append(s);
  list.prepend(li);
  while (list.children.length > 6) list.lastChild.remove();
}

async function pollMarket() {
  const mint = S.mint;
  try {
    const d = await fetch('https://api.dexscreener.com/latest/dex/tokens/' + mint).then((r) => r.json());
    const p = (d.pairs || []).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
    if (p && S.mint === mint) { S.meta.priceUsd = Number(p.priceUsd); S.meta.mcap = p.marketCap || p.fdv; $('sMcap').textContent = usd(S.meta.mcap); }
  } catch {}
  setTimeout(() => { if (S?.mint === mint) pollMarket(); }, 30000);
}

// ---------------------------------------------------------------- card
function showCard(i, opts = {}) {
  const pool = !!city.isPool[i];
  const sym = S.meta.symbol;
  const amt = city.amount[i];
  const addr = addrOf(i);
  $('cKicker').textContent = pool ? 'Liquidity pool' : i === city.youIdx ? 'Your building' : `Ranked ${int(i + 1)} of ${int(S.residents)}`;
  $('cTitle').textContent = pool ? 'The pool' : `Plot ${int(i + 1)}`;
  const facts = [
    ['Wallet', `<a href="https://solscan.io/account/${addr}" target="_blank" rel="noopener">${short(addr)}</a>`],
    ['Holds', `${fmt(amt)} $${sym}`],
    ['Share of supply', pct(amt / S.meta.supply * 100)],
  ];
  if (S.meta.priceUsd) facts.push(['Worth', '$' + (amt * S.meta.priceUsd).toLocaleString('en-US', { maximumFractionDigits: amt * S.meta.priceUsd < 10 ? 2 : 0 })]);
  if (!pool) facts.push(['Height', amt > 0 ? `${city.floors(i)} floor${city.floors(i) === 1 ? '' : 's'}` : 'Vacant lot']);
  $('cFacts').innerHTML = facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  const acts = $('cActions'); acts.innerHTML = '';
  if (i === city.youIdx && amt > 0) {
    const save = button('Save postcard', true); save.onclick = () => postcard(i);
    const x = document.createElement('a'); x.className = 'btn';
    x.textContent = 'Post on X'; x.target = '_blank'; x.rel = 'noopener';
    const url = `${location.origin}${location.pathname}?city=${S.mint}&w=${addr}`;
    x.href = 'https://x.com/intent/post?text=' + encodeURIComponent(`I own plot ${int(i + 1)} in Bagtown: ${city.floors(i)} floors of $${sym}.\n${url}`);
    acts.append(save, x);
  } else if (!pool) {
    const copy = button('Copy wallet'); copy.onclick = () => { navigator.clipboard?.writeText(addr); copy.textContent = 'Copied'; };
    acts.append(copy);
  }
  $('card').hidden = false;
}
function hideCard() { $('card').hidden = true; city.setSelected(-1); if (city.focusIdx >= 0) city.focus(-1); }
function button(text, primary) { const b = document.createElement('button'); b.className = 'btn' + (primary ? ' primary' : ''); b.type = 'button'; b.textContent = text; return b; }
$('cardClose').onclick = hideCard;

// ---------------------------------------------------------------- picking
let downAt = null, moved = 0, lastMove = null;
const canvas = $('city');
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; moved = 0; hideHint(); });
canvas.addEventListener('pointermove', (e) => {
  if (downAt) moved = Math.max(moved, Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]));
  if (e.pointerType === 'mouse') lastMove = e;
});
canvas.addEventListener('pointerup', (e) => {
  if (!S || moved > 6) { downAt = null; return; }
  downAt = null;
  const i = city.pick(e.clientX, e.clientY);
  if (i < 0) { hideCard(); return; }
  city.setSelected(i); showCard(i);
  city.flyTo(i); city.focus(i);
});
canvas.addEventListener('wheel', hideHint, { passive: true });
function hideHint() { $('hint').classList.add('gone'); }

// ---------------------------------------------------------------- find
$('find').addEventListener('submit', (e) => { e.preventDefault(); findWallet($('wallet').value.trim()); });
async function findWallet(w, fromLink) {
  const msg = $('findMsg');
  const b = b58decode(w);
  if (!w || !b || w.length < 32) { msg.textContent = 'That isn’t a Solana wallet address.'; return; }
  $('wallet').value = w;
  let i = S.index.get(toHex(b));
  if (i === undefined) {
    msg.textContent = 'Checking the chain…';
    let bal = null;
    try {
      const r = await rpcHttp('getTokenAccountsByOwner', [w, { mint: S.mint }, { encoding: 'jsonParsed' }]);
      bal = r.value.reduce((s, a) => s + Number(a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
    } catch {}
    if (bal == null) { msg.textContent = `Not in the top ${int(S.meta.towers)} at the last census.`; return; }
    if (bal <= 0) {
      msg.innerHTML = `No $${S.meta.symbol} in this wallet yet. <a href="https://pump.fun/coin/${S.mint}" target="_blank" rel="noopener">Buy in to build</a>`;
      return;
    }
    i = city.addResident(bal);
    if (i < 0) { msg.textContent = 'The town is full until the next census.'; return; }
    S.owners[i] = toHex(b); S.index.set(toHex(b), i); S.amounts[i] = bal; S.addr.set(i, w);
  }
  if (city.isPool[i]) { msg.textContent = 'That’s the liquidity pool.'; city.flyTo(i); showCard(i); return; }
  msg.textContent = '';
  city.setYou(i);
  LBL.filter((L) => L.you).forEach((L) => { L.el.remove(); LBL.splice(LBL.indexOf(L), 1); });
  addLabel({ i, title: 'You', sub: `Plot ${int(i + 1)}, ${city.floors(i)} floors`, you: true });
  city.flyTo(i, { polar: 0.6, dist: Math.max(16, city.hTarget[i] * 1.6 + 14) });
  city.focus(i);
  showCard(i);
  if (!fromLink) history.replaceState(null, '', `?city=${S.mint}&w=${w}`);
}

// ---------------------------------------------------------------- postcard
async function postcard(i) {
  await new Promise((r) => setTimeout(r, 50));
  city.composer.render();
  const src = city.renderer.domElement;
  const W = 1600, H = 900, band = 168;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const ih = H - band, sr = Math.max(W / src.width, ih / src.height);
  const sw = W / sr, sh = ih / sr;
  g.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, W, ih);
  g.fillStyle = '#F4F6F7'; g.fillRect(0, ih, W, band);
  g.fillStyle = '#FFB000'; g.fillRect(0, ih, 10, band);
  await document.fonts.load('800 64px Archivo');
  g.fillStyle = '#16191D';
  g.font = '800 64px Archivo'; g.fillText(`Plot ${int(i + 1)}`, 56, ih + 92);
  g.font = '500 28px Archivo'; g.fillStyle = '#535B63';
  g.fillText(`${city.floors(i)} floors of $${S.meta.symbol}. Ranked ${int(i + 1)} of ${int(S.residents)}.`, 56, ih + 134);
  g.textAlign = 'right'; g.fillStyle = '#16191D'; g.font = '800 44px Archivo';
  g.fillText('Bagtown', W - 56, ih + 92);
  g.font = '500 24px Archivo'; g.fillStyle = '#535B63'; g.fillText(location.host + location.pathname.replace(/\/$/, ''), W - 56, ih + 134);
  const a = document.createElement('a');
  a.download = `bagtown-plot-${i + 1}.png`; a.href = c.toDataURL('image/png'); a.click();
}

// ---------------------------------------------------------------- cities + loop
async function boot() {
  const cfg = await fetch('cities.json', { cache: 'no-cache' }).then((r) => r.json());
  const metas = await Promise.all(cfg.cities.map((c) => fetch(`snap/${c.mint}.json`, { cache: 'no-cache' }).then((r) => r.json()).catch(() => null)));
  const sw = $('citySwitch');
  if (cfg.launched) { $('previewNote').hidden = true; sw.hidden = true; }
  else $('previewNote').textContent = `Preview city until $${CONFIG.ticker} launches`;
  cfg.cities.forEach((c, k) => {
    const m = metas[k]; if (!m) return;
    const b = document.createElement('button'); b.type = 'button'; b.role = 'tab';
    b.textContent = '$' + (m.symbol || short(c.mint)).trim(); b.dataset.mint = c.mint;
    b.onclick = () => { if (S?.mint === c.mint) return; select(c.mint); history.replaceState(null, '', `?city=${c.mint}`); start(c.mint); };
    sw.append(b);
  });
  const want = qs.get('city');
  const mint = cfg.cities.find((c) => c.mint === want)?.mint || cfg.cities[0].mint;
  select(mint); start(mint);
}
function select(mint) { for (const b of $('citySwitch').children) b.setAttribute('aria-selected', String(b.dataset.mint === mint)); }

let hoverT = 0;
function loop() {
  requestAnimationFrame(loop);
  if (document.hidden) return;
  if (lastMove && S && performance.now() - hoverT > 60) {
    hoverT = performance.now();
    const i = downAt ? -1 : city.pick(lastMove.clientX, lastMove.clientY);
    if (i !== city.hoverIdx) { city.setHover(i); canvas.classList.toggle('pointing', i >= 0); }
    lastMove = null;
  }
  if (city.towers) city.frame();
  if (S) placeLabels();
}
window.addEventListener('load', () => { boot(); loop(); });
