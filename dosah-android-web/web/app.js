(() => {
const $ = id => document.getElementById(id);
const TILE = 256;
const OSM = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const DEM = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

// zisk je v dBi, výkon ve W; hodnoty jsou typické, dají se přepsat
const PRESETS = {
  'PMR446 ruční (volné pásmo)': { freq: 446, power: .5, gtx: 2, grx: 0, htx: 1.6, hrx: 1.6, sens: -119, range: 15 },
  'CB 27 MHz ruční':            { freq: 27.2, power: 4, gtx: -6, grx: -6, htx: 1.6, hrx: 1.6, sens: -113, range: 20 },
  'CB 27 MHz v autě':           { freq: 27.2, power: 4, gtx: 0, grx: 0, htx: 2, hrx: 2, sens: -113, range: 30 },
  'Radioamatér 145 MHz ruční':  { freq: 145, power: 5, gtx: -3, grx: -3, htx: 1.6, hrx: 1.6, sens: -120, range: 30 },
  'Radioamatér 433 MHz ruční':  { freq: 433.5, power: 5, gtx: 0, grx: 0, htx: 1.6, hrx: 1.6, sens: -120, range: 25 },
  'Vlastní': {}
};
const FIELDS = ['freq', 'power', 'gtx', 'grx', 'htx', 'hrx', 'sens', 'reserve', 'env', 'range'];

let view = { lat: 49.7475, lon: 13.3776, z: 12 };
let tx = null, me = null, target = null, overlay = null, busy = false, job = 0;

const store = {
  get() { try { return JSON.parse(localStorage.getItem('dosah')) || {}; } catch { return {}; } },
  set() { try { localStorage.setItem('dosah', JSON.stringify({ view, tx, preset: $('preset').value, v: Object.fromEntries(FIELDS.map(f => [f, $(f).value])) })); } catch {} }
};
const status = s => $('status').textContent = s;

// ---- projekce Web Mercator ----
const project = (lat, lon, z) => {
  const s = TILE * 2 ** z, sin = Math.sin(lat * Math.PI / 180);
  return [(lon + 180) / 360 * s, (.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s];
};
const unproject = (x, y, z) => {
  const s = TILE * 2 ** z;
  return [Math.atan(Math.sinh(Math.PI * (1 - 2 * y / s))) * 180 / Math.PI, x / s * 360 - 180];
};

// ---- mapa ----
const canvas = $('c'), ctx = canvas.getContext('2d');
const tiles = new Map();
let W = 0, H = 0, queued = false;
function tile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let img = tiles.get(key);
  if (!img) {
    img = new Image();
    img.onload = draw;
    img.onerror = () => setTimeout(() => tiles.delete(key), 5000);
    img.src = OSM(z, x, y);
    tiles.set(key, img);
    if (tiles.size > 400) tiles.delete(tiles.keys().next().value);
  }
  return img;
}
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const z = Math.round(view.z), [cx, cy] = project(view.lat, view.lon, z);
    const left = cx - W / 2, top = cy - H / 2, n = 2 ** z;
    ctx.clearRect(0, 0, W, H);
    for (let x = Math.floor(left / TILE); x * TILE < left + W; x++)
      for (let y = Math.max(0, Math.floor(top / TILE)); y < n && y * TILE < top + H; y++) {
        const img = tile(z, ((x % n) + n) % n, y);
        if (img.complete && img.naturalWidth) ctx.drawImage(img, Math.round(x * TILE - left), Math.round(y * TILE - top), TILE, TILE);
      }
    const scr = (lat, lon) => { const [x, y] = project(lat, lon, z); return [x - left, y - top]; };
    if (overlay) {
      const [x1, y1] = scr(overlay.north, overlay.west), [x2, y2] = scr(overlay.south, overlay.east);
      ctx.globalAlpha = .5; ctx.drawImage(overlay.canvas, x1, y1, x2 - x1, y2 - y1); ctx.globalAlpha = 1;
    }
    const dot = (p, color) => {
      const [x, y] = scr(p.lat, p.lon);
      ctx.beginPath(); ctx.arc(x, y, 8, 0, 7); ctx.fillStyle = color; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
    };
    if (tx && target) {
      ctx.beginPath(); ctx.moveTo(...scr(tx.lat, tx.lon)); ctx.lineTo(...scr(target.lat, target.lon));
      ctx.lineWidth = 2; ctx.strokeStyle = '#17232e'; ctx.stroke();
    }
    if (me) dot(me, '#1d6fe0');
    if (tx) dot(tx, '#c92a2a');
    if (target) dot(target, '#17232e');
  });
}
function resize() {
  const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  W = r.width; H = r.height;
  canvas.width = W * dpr; canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}
new ResizeObserver(resize).observe(canvas);

function screenToLL(px, py) {
  const [cx, cy] = project(view.lat, view.lon, view.z);
  return unproject(cx + px - W / 2, cy + py - H / 2, view.z);
}
function zoomAt(dz, px = W / 2, py = H / 2) {
  const z = Math.min(18, Math.max(5, view.z + dz));
  if (z === view.z) return;
  const [lat, lon] = screenToLL(px, py);
  view.z = z;
  const [x, y] = project(lat, lon, z);
  [view.lat, view.lon] = unproject(x - px + W / 2, y - py + H / 2, z);
  draw(); store.set();
}
const pointers = new Map();
let moved = 0, pinch = 0;
const local = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  if (!pointers.size) moved = 0; else moved = 99;
  pointers.set(e.pointerId, local(e)); pinch = 0;
});
canvas.addEventListener('pointermove', e => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const now = local(e);
  pointers.set(e.pointerId, now);
  if (pointers.size === 1) {
    moved += Math.abs(now[0] - old[0]) + Math.abs(now[1] - old[1]);
    const [cx, cy] = project(view.lat, view.lon, view.z);
    [view.lat, view.lon] = unproject(cx - (now[0] - old[0]), cy - (now[1] - old[1]), view.z);
    draw();
  } else {
    const [a, b] = [...pointers.values()], dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (!pinch) pinch = dist;
    else if (dist / pinch > 1.4 || dist / pinch < .7) {
      zoomAt(dist > pinch ? 1 : -1, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      pinch = dist;
    }
  }
});
canvas.addEventListener('pointerup', e => {
  const tap = pointers.size === 1 && moved < 8;
  pointers.delete(e.pointerId);
  if (tap) click(...screenToLL(...local(e)));
  if (!pointers.size) store.set();
});
canvas.addEventListener('pointercancel', e => pointers.delete(e.pointerId));
let lastWheel = 0;
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  if (Date.now() - lastWheel < 180) return;
  lastWheel = Date.now();
  zoomAt(e.deltaY < 0 ? 1 : -1, ...local(e));
}, { passive: false });
$('zin').onclick = () => zoomAt(1);
$('zout').onclick = () => zoomAt(-1);

// ---- výšková data ----
const dem = new Map();
function demTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!dem.has(key)) dem.set(key, new Promise((ok, fail) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = TILE;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, TILE, TILE).data, out = new Float32Array(TILE * TILE);
      for (let i = 0; i < out.length; i++) out[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
      ok(out);
    };
    img.onerror = () => { dem.delete(key); fail(new Error('Nepodařilo se stáhnout výšková data. Jsi připojený k internetu?')); };
    img.src = DEM(z, x, y);
  }));
  return dem.get(key);
}
// stáhne dlaždice pro body a vrátí funkci výšky (bilineární interpolace)
async function terrain(points, z) {
  const need = new Set(), n = 2 ** z;
  for (const [lat, lon] of points) {
    const [x, y] = project(lat, lon, z);
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) need.add(`${Math.floor((x + dx) / TILE)},${Math.floor((y + dy) / TILE)}`);
  }
  const data = new Map();
  await Promise.all([...need].map(async k => {
    const [x, y] = k.split(',').map(Number);
    data.set(k, await demTile(z, ((x % n) + n) % n, Math.min(n - 1, Math.max(0, y))));
  }));
  const px = (x, y) => data.get(`${Math.floor(x / TILE)},${Math.floor(y / TILE)}`)[(((y % TILE) + TILE) % TILE) * TILE + ((x % TILE) + TILE) % TILE];
  return (lat, lon) => {
    let [x, y] = project(lat, lon, z); x -= .5; y -= .5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    return (px(x0, y0) * (1 - fx) + px(x0 + 1, y0) * fx) * (1 - fy) + (px(x0, y0 + 1) * (1 - fx) + px(x0 + 1, y0 + 1) * fx) * fy;
  };
}
const demZoom = km => km <= 10 ? 13 : km <= 25 ? 12 : km <= 60 ? 11 : 10;

// ---- parametry ----
function params() {
  const p = {};
  for (const f of FIELDS) {
    const el = $(f), v = Number(el.value);
    if (el.value === '' || !isFinite(v) || (el.min !== '' && v < +el.min) || (el.max !== '' && v > +el.max)) {
      $('panel').classList.add('open');
      throw new Error(`Zkontroluj hodnotu: ${el.parentElement.firstChild.textContent.trim()}` + (el.min !== '' ? ` (${el.min} až ${el.max})` : ''));
    }
    p[f] = v;
  }
  return p;
}

// ---- výpočet pokrytí ----
async function compute() {
  if (!tx || busy) return;
  const id = ++job;
  let p;
  try { p = params(); } catch (e) { return status(e.message); }
  busy = true; $('run').disabled = true;
  try {
    status('Stahuji terén…');
    const range = p.range * 1000, z = demZoom(p.range);
    const pixel = 156543 * Math.cos(tx.lat * Math.PI / 180) / 2 ** z;
    const step = Math.max(pixel, range / 500), N = Math.floor(range / step), RAYS = 720;
    const rays = [];
    for (let a = 0; a < RAYS; a++) {
      const pts = [];
      for (let i = 0; i <= N; i++) pts.push(Core.destination(tx.lat, tx.lon, a * 360 / RAYS, i * step));
      rays.push(pts);
    }
    const height = await terrain(rays.flat(), z);
    const cls = [];
    for (let a = 0; a < RAYS; a++) {
      if (a % 12 === 0) {
        status(`Počítám… ${Math.round(a / RAYS * 100)} %`);
        await new Promise(r => setTimeout(r));
        if (id !== job) return;
      }
      cls.push(Core.radial(rays[a].map(q => height(...q)), step, p));
    }
    if (id !== job) return;
    overlay = paint(cls, step, N, range);
    let direct = 0, maybe = 0;
    for (const ray of cls) for (let i = 1; i <= N; i++) {
      const area = i * step * step * 2 * Math.PI / RAYS / 1e6;
      if (ray[i] === 2) direct += area; else if (ray[i] === 1) maybe += area;
    }
    status(`Hotovo. Přímo asi ${Math.round(direct)} km², možná dalších ${Math.round(maybe)} km². Nadmořská výška stanoviště ${Math.round(height(tx.lat, tx.lon))} m.`);
    // oddálit tak, aby byl vidět celý výsledek
    const diam = project(overlay.south, overlay.east, 0)[0] - project(overlay.north, overlay.west, 0)[0];
    view = { lat: tx.lat, lon: tx.lon, z: Math.max(5, Math.floor(Math.log2(Math.min(W, H) / diam))) };
    draw(); store.set();
  } catch (e) {
    status(e.message);
  } finally {
    if (id === job) { busy = false; $('run').disabled = false; }
  }
}
function paint(cls, step, N, range) {
  const north = Core.destination(tx.lat, tx.lon, 0, range)[0], south = Core.destination(tx.lat, tx.lon, 180, range)[0];
  const dLon = range / (111320 * Math.cos(tx.lat * Math.PI / 180));
  const west = tx.lon - dLon, east = tx.lon + dLon, S = 900;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'), img = g.createImageData(S, S);
  const [x1, y1] = project(north, west, 10), [x2, y2] = project(south, east, 10);
  const colors = [null, [240, 140, 0], [18, 148, 63]];
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const [lat, lon] = unproject(x1 + (i + .5) / S * (x2 - x1), y1 + (j + .5) / S * (y2 - y1), 10);
    const [d, b] = Core.distBearing(tx.lat, tx.lon, lat, lon);
    const n = Math.round(d / step);
    if (n > N) continue;
    const k = cls[Math.round(b / 360 * cls.length) % cls.length][n];
    if (k) img.data.set([...colors[k], 255], (j * S + i) * 4);
  }
  g.putImageData(img, 0, 0);
  return { canvas: c, north, south, west, east };
}

// ---- ověření jednoho spoje ----
async function check() {
  if (!tx || !target) return;
  let p;
  try { p = params(); } catch (e) { return status(e.message); }
  const t = target;
  const [d, b] = Core.distBearing(tx.lat, tx.lon, t.lat, t.lon);
  if (d < 20 || d > 150000) return status('Zvol bod 20 m až 150 km od stanoviště.');
  const N = Math.min(800, Math.max(2, Math.ceil(d / 20))), step = d / N;
  const pts = Array.from({ length: N + 1 }, (_, i) => Core.destination(tx.lat, tx.lon, b, i * step));
  try {
    const height = await terrain(pts, demZoom(d / 1000));
    if (t !== target) return;
    const g = pts.map(q => height(...q));
    const r = Core.evaluate(g, step, N, p, g.reduce((s, v) => s + v, 0));
    const verdict = ['Spojení se nejspíš nepodaří', 'Spojení je možné', 'Přímé spojení'][r.cls];
    $('linkText').textContent = `${verdict}: ${(d / 1000).toFixed(2)} km, ${r.los ? 'přímá viditelnost' : 'v cestě je terén'}, signál ${Math.round(r.rx)} dBm, rezerva ${Math.round(r.margin)} dB.`;
    $('link').hidden = false;
    profile(g, step, p);
    $('link').scrollIntoView({ block: 'nearest' });
    status('Profil trasy je níže.');
  } catch (e) { status(e.message); }
}
function profile(g, step, p) {
  const c = $('profile'), x = c.getContext('2d'), w = c.width, h = c.height, n = g.length - 1, D = n * step;
  const bulge = g.map((v, i) => v + i * step * (D - i * step) / (2 * Core.K * Core.R_EARTH));
  const a = g[0] + p.htx, b = g[n] + p.hrx;
  const lo = Math.min(...bulge, a, b), hi = Math.max(...bulge, a, b) + 5;
  const X = i => 8 + i / n * (w - 16), Y = v => h - 8 - (v - lo) / (hi - lo || 1) * (h - 30);
  x.clearRect(0, 0, w, h);
  x.beginPath(); x.moveTo(X(0), h);
  bulge.forEach((v, i) => x.lineTo(X(i), Y(v)));
  x.lineTo(X(n), h); x.fillStyle = '#b9a98c'; x.fill();
  x.beginPath(); x.moveTo(X(0), Y(a)); x.lineTo(X(n), Y(b)); x.strokeStyle = '#c92a2a'; x.lineWidth = 2; x.stroke();
  x.fillStyle = '#17232e'; x.font = '18px system-ui';
  x.fillText(`já ${Math.round(g[0])} m n. m.`, 8, 20);
  const s = `cíl ${Math.round(g[n])} m n. m.`;
  x.fillText(s, w - 8 - x.measureText(s).width, 20);
}

// ---- ovládání ----
function setTx(lat, lon) {
  tx = { lat, lon }; target = null; overlay = null; job++; busy = false;
  $('link').hidden = true; $('run').disabled = false;
  status(`Stanoviště ${lat.toFixed(5)}, ${lon.toFixed(5)}. Spusť výpočet.`);
  draw(); store.set();
}
function click(lat, lon) {
  if ($('mode').value === 'check' && tx) { target = { lat, lon }; draw(); check(); }
  else setTx(lat, lon);
}
$('gps').onclick = () => {
  if (!navigator.geolocation || !window.isSecureContext) return status('GPS funguje jen přes https nebo na adrese localhost.');
  status('Zjišťuji polohu…');
  navigator.geolocation.getCurrentPosition(pos => {
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    me = { lat, lon };
    view = { lat, lon, z: Math.max(view.z, 13) };
    setTx(lat, lon);
    status(`Poloha nalezena (přesnost ±${Math.round(accuracy)} m). Spusť výpočet.`);
  }, e => status(e.code === 1 ? 'Přístup k poloze je zakázaný. Povol ho v prohlížeči.' : 'Polohu se nepodařilo zjistit. Zkus to venku nebo klepni do mapy.'),
  { enableHighAccuracy: true, timeout: 20000 });
};
$('run').onclick = () => { $('panel').classList.remove('open'); compute(); };
$('toggle').onclick = () => $('panel').classList.toggle('open');

const changed = () => {
  overlay = null; job++; busy = false; $('run').disabled = !tx;
  status(tx ? 'Parametry změněny, spočítej dosah znovu.' : 'Klepni do mapy nebo použij GPS.');
  draw(); store.set();
  if (target) check();
};
for (const name of Object.keys(PRESETS)) $('preset').add(new Option(name));
const apply = o => { for (const [k, v] of Object.entries(o)) $(k).value = v; };
apply({ reserve: 10, env: 6, ...Object.values(PRESETS)[0] });
$('preset').onchange = () => { apply(PRESETS[$('preset').value]); changed(); };
for (const f of FIELDS) $(f).onchange = () => { if (!['env', 'range', 'reserve'].includes(f)) $('preset').value = 'Vlastní'; changed(); };

const saved = store.get();
if (saved.v) apply(saved.v);
if (saved.preset in PRESETS) $('preset').value = saved.preset;
if (saved.view) view = saved.view;
if (saved.tx) setTx(saved.tx.lat, saved.tx.lon);
if ('serviceWorker' in navigator && window.isSecureContext && location.hostname !== 'appassets.androidplatform.net') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
