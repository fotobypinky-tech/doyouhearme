(() => {
const $ = id => document.getElementById(id);
const TILE = 256, RAYS = 720;
const OSM = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const DEM = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
let coverUrl = null;

let view = { lat: 49.7475, lon: 13.3776, z: 11 };
let tx = null, me = null, target = null, overlay = null, job = 0, autoWeather = null, pool = [];

const store = {
  get() { try { return JSON.parse(localStorage.getItem('dosah2')) || {}; } catch { return {}; } },
  set() { try { localStorage.setItem('dosah2', JSON.stringify({ view, tx, v: Object.fromEntries(['freq', 'power', 'ant', 'weather', 'range'].map(f => [f, $(f).value])) })); } catch {} }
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
      ctx.globalAlpha = .55; ctx.drawImage(overlay.canvas, x1, y1, x2 - x1, y2 - y1); ctx.globalAlpha = 1;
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
  const z = Math.min(18, Math.max(3, view.z + dz));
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

// ---- data: výšky a povrch ----
const cache = new Map();
function memo(key, make) {
  if (!cache.has(key)) cache.set(key, make().catch(e => { cache.delete(key); throw e; }));
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return cache.get(key);
}
async function get(url) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r;
  } finally { clearTimeout(timer); }
}
const demTile = (z, x, y) => memo(`d/${z}/${x}/${y}`, async () => {
  const bmp = await createImageBitmap(await (await get(DEM(z, x, y))).blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const c = document.createElement('canvas'); c.width = c.height = TILE;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const d = g.getImageData(0, 0, TILE, TILE).data, out = new Float32Array(TILE * TILE);
  // pod hladinou moře bereme hladinu (dlaždice obsahují i hloubky)
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768);
  return out;
});

// malý dekodér vektorových dlaždic (Mapbox Vector Tile)
function reader(buf) {
  let pos = 0;
  const varint = () => { let v = 0, m = 1, b; do { b = buf[pos++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
  return {
    get done() { return pos >= buf.length; },
    next() {
      const key = varint(), wire = key & 7;
      let val = null;
      if (wire === 0) val = varint();
      else if (wire === 2) { const n = varint(); val = buf.subarray(pos, pos + n); pos += n; }
      else pos += wire === 5 ? 4 : 8;
      return [key >> 3, val];
    },
    varint
  };
}
const fields = buf => { const r = reader(buf), out = []; while (!r.done) out.push(r.next()); return out; };
const packed = buf => { const r = reader(buf), out = []; while (!r.done) out.push(r.varint()); return out; };
const text = new TextDecoder();
function classOf(layer, cls) {
  if (layer === 'water') return 4;
  if (layer === 'landcover') return cls === 'wood' ? 1 : 0;
  if (['residential', 'suburb', 'quarter', 'neighbourhood'].includes(cls)) return 2;
  return ['commercial', 'industrial', 'retail'].includes(cls) ? 3 : 0;
}
const paintCanvas = document.createElement('canvas');
paintCanvas.width = paintCanvas.height = 512;
function rasterize(buf) {
  const g = paintCanvas.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000'; g.fillRect(0, 0, 512, 512);
  const layers = {};
  for (const [f, v] of fields(buf)) if (f === 3) {
    const l = { features: [], keys: [], values: [], extent: 4096 };
    for (const [n, x] of fields(v)) {
      if (n === 1) l.name = text.decode(x);
      else if (n === 2) l.features.push(x);
      else if (n === 3) l.keys.push(text.decode(x));
      else if (n === 4) { const s = fields(x).find(q => q[0] === 1); l.values.push(s ? text.decode(s[1]) : ''); }
      else if (n === 5) l.extent = x;
    }
    layers[l.name] = l;
  }
  for (const name of ['landuse', 'landcover', 'water']) {
    const l = layers[name];
    if (!l) continue;
    const k = 512 / l.extent;
    for (const raw of l.features) {
      const f = Object.fromEntries(fields(raw));
      if (f[3] !== 3 || !f[4]) continue;
      const tags = f[2] ? packed(f[2]) : [];
      let cls = '';
      for (let i = 0; i < tags.length; i += 2) if (l.keys[tags[i]] === 'class') cls = l.values[tags[i + 1]];
      const code = classOf(name, cls);
      if (!code) continue;
      const c = packed(f[4]);
      let x = 0, y = 0;
      g.beginPath();
      for (let i = 0; i < c.length;) {
        const cmd = c[i] & 7, count = c[i++] >> 3;
        if (cmd === 7) { g.closePath(); continue; }
        for (let j = 0; j < count; j++) {
          const dx = c[i++], dy = c[i++];
          x += dx % 2 ? -(dx + 1) / 2 : dx / 2; y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
          cmd === 1 ? g.moveTo(x * k, y * k) : g.lineTo(x * k, y * k);
        }
      }
      g.fillStyle = `rgb(${code * 50},0,0)`;
      g.fill();
    }
  }
  const d = g.getImageData(0, 0, 512, 512).data, out = new Uint8Array(512 * 512);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(4, Math.round(d[i * 4] / 50));
  return out;
}
const coverTile = (z, x, y) => memo(`c/${z}/${x}/${y}`, async () => {
  coverUrl ||= get('https://tiles.openfreemap.org/planet').then(r => r.json()).then(j => j.tiles[0])
    .catch(() => 'https://tiles.openfreemap.org/planet/latest/{z}/{x}/{y}.pbf');
  const url = (await coverUrl).replace('{z}', z).replace('{x}', x).replace('{y}', y);
  return rasterize(new Uint8Array(await (await get(url)).arrayBuffer()));
});

const demZoom = d => d <= 15000 ? 12 : d <= 60000 ? 10 : d <= 250000 ? 8 : 6;
const coverZoom = d => d <= 12000 ? 12 : d <= 60000 ? 10 : d <= 250000 ? 8 : 6;

async function limited(items, run) {
  let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (i < items.length) await run(items[i++]); }));
}

// pro každý paprsek načte výšky a třídy povrchu
async function sample(bearings, dist, progress) {
  const need = { d: new Map(), c: new Map() }, rays = [];
  const want = (map, z, x, y) => {
    const n = 2 ** z, tx2 = ((x % n) + n) % n, ty = Math.min(n - 1, Math.max(0, y));
    const key = `${z}/${x}/${y}`;
    if (!map.has(key)) map.set(key, [z, tx2, ty, key]);
  };
  for (const az of bearings) {
    const pts = [];
    for (const d of dist) {
      const ll = Core.destination(tx.lat, tx.lon, az, d), z = demZoom(d), cz = coverZoom(d);
      const [x, y] = project(...ll, z), [cx, cy] = project(...ll, cz);
      const x0 = Math.floor(x - .5), y0 = Math.floor(y - .5);
      for (const px of [x0, x0 + 1]) for (const py of [y0, y0 + 1]) want(need.d, z, Math.floor(px / TILE), Math.floor(py / TILE));
      want(need.c, cz, Math.floor(cx / TILE), Math.floor(cy / TILE));
      pts.push([z, x - .5, y - .5, cz, cx, cy]);
    }
    rays.push(pts);
  }
  const dems = new Map(), covers = new Map();
  let done = 0, missing = 0;
  const total = need.d.size + need.c.size, tick = () => progress(Math.round(++done / total * 100));
  await limited([...need.d.values()], async ([z, x, y, key]) => {
    try { dems.set(key, await demTile(z, x, y)); }
    catch { throw new Error('Nepodařilo se stáhnout výšková data. Zkontroluj internet.'); }
    tick();
  });
  await limited([...need.c.values()], async ([z, x, y, key]) => {
    try { covers.set(key, await coverTile(z, x, y)); } catch { missing++; }
    tick();
  });
  const px = (z, x, y) => dems.get(`${z}/${Math.floor(x / TILE)}/${Math.floor(y / TILE)}`)[(((y % TILE) + TILE) % TILE) * TILE + ((x % TILE) + TILE) % TILE];
  const out = rays.map(pts => {
    const h = new Float32Array(pts.length), cls = new Uint8Array(pts.length);
    pts.forEach(([z, x, y, cz, cx, cy], i) => {
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      h[i] = (px(z, x0, y0) * (1 - fx) + px(z, x0 + 1, y0) * fx) * (1 - fy) + (px(z, x0, y0 + 1) * (1 - fx) + px(z, x0 + 1, y0 + 1) * fx) * fy;
      const tile = covers.get(`${cz}/${Math.floor(cx / TILE)}/${Math.floor(cy / TILE)}`);
      // dlaždice povrchu má 512 px na 256 mapových
      if (tile) cls[i] = tile[(Math.floor(cy * 2) % 512) * 512 + Math.floor(cx * 2) % 512];
    });
    return { h, cls };
  });
  return { rays: out, missing };
}

// ---- počasí ----
async function fetchWeather() {
  const at = tx;
  autoWeather = null; showWeather();
  try {
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${at.lat.toFixed(3)}&longitude=${at.lon.toFixed(3)}&current=temperature_2m,precipitation,weather_code,temperature_925hPa`;
    const j = await (await get(u)).json();
    if (at !== tx) return;
    const c = j.current, code = c.weather_code, t = c.temperature_2m;
    let key = 'std';
    if (code >= 95) key = 'storm';
    else if ((code >= 71 && code <= 77) || code === 85 || code === 86) key = 'snow';
    else if (code >= 51) key = c.precipitation > 4 ? 'storm' : 'rain';
    else if (code === 45 || code === 48 || (j.elevation < 600 && c.temperature_925hPa > t + 1)) key = 'inv';
    else if (t >= 27) key = 'summer';
    else if (t < -3) key = 'frost';
    autoWeather = { key, t };
  } catch { if (at !== tx) return; autoWeather = { key: 'std', failed: true }; }
  showWeather();
}
const weatherKey = () => $('weather').value === 'auto' ? autoWeather?.key || 'std' : $('weather').value;
function showWeather() {
  const w = Core.WEATHER[weatherKey()];
  let s = `${w.name}: ${w.note}.`;
  if ($('weather').value === 'auto') s = !tx ? 'Počasí se stáhne po zvolení stanoviště.' : !autoWeather ? 'Stahuji počasí…' :
    autoWeather.failed ? 'Počasí se nestáhlo, počítám běžný stav.' : `Teď ${Math.round(autoWeather.t)} °C. ${s}`;
  $('wxText').textContent = s;
}

function params() {
  const num = (id, label) => {
    const el = $(id), v = Number(el.value);
    if (el.value === '' || !isFinite(v) || v < +el.min || v > +el.max) throw new Error(`Zkontroluj: ${label} (${el.min} až ${el.max}).`);
    return v;
  };
  return { freq: num('freq', 'frekvence'), power: num('power', 'výkon'), range: num('range', 'vzdálenost'), ant: $('ant').value, weather: weatherKey() };
}

// ---- výpočet na více jádrech ----
function stop() { job++; pool.forEach(w => w.terminate()); pool = []; }
async function trace(data, dist, p, id) {
  const results = new Array(data.length);
  let next = 0, done = 0;
  const local = async () => {
    for (let a = 0; a < data.length; a++) {
      if (results[a]) continue;
      if (a % 8 === 0) { await new Promise(r => setTimeout(r)); if (id !== job) return; status(`Počítám… ${Math.round(a / data.length * 100)} %`); }
      results[a] = Core.ray(data[a].h, dist, data[a].cls, p);
    }
  };
  try {
    pool = Array.from({ length: Math.min(8, Math.max(1, (navigator.hardwareConcurrency || 4) - 1)) }, () => new Worker('worker.js'));
    await Promise.all(pool.map(w => new Promise((ok, fail) => {
      const feed = () => {
        if (next >= data.length) return ok();
        const a = next++;
        w.postMessage({ a, h: data[a].h, cls: data[a].cls, dist, p });
      };
      w.onmessage = e => {
        results[e.data.a] = e.data.out;
        if (++done % 36 === 0) status(`Počítám… ${Math.round(done / data.length * 100)} %`);
        feed();
      };
      w.onerror = fail;
      feed();
    })));
  } catch { if (id === job) await local(); }
  pool.forEach(w => w.terminate()); pool = [];
  return results;
}
async function compute() {
  if (!tx) return;
  let p;
  try { p = params(); } catch (e) { return status(e.message); }
  stop();
  const id = job;
  $('run').disabled = true;
  try {
    status('Připravuji trasy…');
    await new Promise(r => setTimeout(r, 30));
    const dist = Core.distances(p.range * 1000);
    const bearings = Array.from({ length: RAYS }, (_, a) => a * 360 / RAYS);
    const { rays, missing } = await sample(bearings, dist, pc => id === job && status(`Stahuji terén, lesy a zástavbu… ${pc} %`));
    if (id !== job) return;
    const margins = await trace(rays, dist, p, id);
    if (id !== job) return;
    let far = 0, area = 0;
    for (const m of margins) for (let i = 1; i < dist.length; i++) if (m[i] >= 0) {
      far = Math.max(far, dist[i]);
      area += Math.PI * (dist[i] ** 2 - dist[i - 1] ** 2) / RAYS / 1e6;
    }
    overlay = paint(margins, dist, Math.min(p.range * 1000, Math.max(far * 1.03, 500)));
    // výřez podle skutečného dosahu, ne podle zadaného maxima
    const diam = 2.3 * Math.max(far, 500) / (156543 * Math.cos(tx.lat * Math.PI / 180));
    view = { lat: tx.lat, lon: tx.lon, z: Math.max(3, Math.min(14, Math.floor(Math.log2(Math.min(W, H) / diam)))) };
    status(`Hotovo. Pokryto asi ${Math.round(area)} km², nejdál ${(far / 1000).toFixed(far < 10000 ? 1 : 0)} km.` +
      (far >= p.range * 1000 ? ' Signál sahá až na okraj, zvětši vzdálenost.' : '') +
      (missing ? ' Pozor: část dat o lesích a zástavbě se nestáhla, tam počítám volnou plochu.' : ''));
    draw(); store.set();
  } catch (e) {
    if (id === job) status(e.message);
  } finally {
    if (id === job) $('run').disabled = false;
  }
}
// barva podle rezervy: červená 0 dB, žlutá 15 dB, zelená 30 dB a víc
function color(m) {
  const stops = [[220, 38, 38], [250, 204, 21], [21, 150, 60]];
  const x = Math.min(2, m / 15), i = Math.min(1, Math.floor(x)), f = x - i;
  return stops[i].map((c, k) => c + (stops[i + 1][k] - c) * f);
}
function paint(margins, dist, range) {
  const edge = Array.from({ length: 72 }, (_, i) => Core.destination(tx.lat, tx.lon, i * 5, range));
  const north = Math.max(...edge.map(q => q[0])), south = Math.min(...edge.map(q => q[0]));
  const west = Math.min(...edge.map(q => q[1])), east = Math.max(...edge.map(q => q[1])), S = 1000;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'), img = g.createImageData(S, S);
  const [x1, y1] = project(north, west, 10), [x2, y2] = project(south, east, 10);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const [lat, lon] = unproject(x1 + (i + .5) / S * (x2 - x1), y1 + (j + .5) / S * (y2 - y1), 10);
    const [d, b] = Core.distBearing(tx.lat, tx.lon, lat, lon);
    if (d > range) continue;
    let lo = 0, hi = dist.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; dist[mid] < d ? lo = mid : hi = mid; }
    const m = margins[Math.round(b / 360 * RAYS) % RAYS][d - dist[lo] < dist[hi] - d ? lo : hi];
    if (m >= 0) img.data.set([...color(m), 255], (j * S + i) * 4);
  }
  g.putImageData(img, 0, 0);
  return { canvas: c, north, south, west, east };
}

// ---- ověření jednoho spoje ----
async function check() {
  if (!tx || !target) return;
  let p;
  try { p = params(); } catch (e) { return status(e.message); }
  const t = target, [d, b] = Core.distBearing(tx.lat, tx.lon, t.lat, t.lon);
  if (d < 50 || d > 1000000) return status('Zvol bod 50 m až 1000 km od stanoviště.');
  try {
    const dist = Core.distances(d), n = dist.length - 1;
    const { rays: [r] } = await sample([b], dist, () => {});
    if (t !== target) return;
    const tr = Core.trace(r.h, dist, r.cls);
    const m = Core.evaluate(tr, n, p, r.h.reduce((s, v) => s + v, 0));
    const verdict = m < 0 ? 'Spojení se nepodaří' : m < 10 ? 'Na hraně, spíš šum' : m < 20 ? 'Použitelné spojení' : 'Silný signál';
    const names = ['volná plocha', 'les', 'vesnice', 'zástavba', 'voda'];
    $('linkText').textContent = `${verdict}: ${(d / 1000).toFixed(2)} km` + (m >= 0 ? `, ${tr.los ? 'přímá viditelnost' : 'přes překážku'}, rezerva ${Math.round(m)} dB` : '') +
      `. Ty: ${names[r.cls[0]]}, protistanice: ${names[r.cls[n]]}.`;
    $('link').hidden = false;
    profile(r, dist, p);
    $('link').scrollIntoView({ block: 'nearest' });
    status('Profil trasy je níže.');
  } catch (e) { status(e.message); }
}
function profile({ h: g, cls }, dist, p) {
  const c = $('profile'), x = c.getContext('2d'), w = c.width, h = c.height, n = g.length - 1, D = dist[n];
  const ae = Core.WEATHER[p.weather].k * Core.R;
  const ground = Array.from(g, (v, i) => v + dist[i] * (D - dist[i]) / (2 * ae));
  const top = ground.map((v, i) => v + Core.CANOPY[cls[i]]);
  const a = g[0] + Core.H, b = g[n] + Core.H;
  const lo = Math.min(...ground, a, b), hi = Math.max(...top, a, b) + 5;
  const X = i => 8 + dist[i] / D * (w - 16), Y = v => h - 8 - (v - lo) / (hi - lo || 1) * (h - 40);
  const area = (vals, fill) => {
    x.beginPath(); x.moveTo(X(0), h);
    vals.forEach((v, i) => x.lineTo(X(i), Y(v)));
    x.lineTo(X(n), h); x.fillStyle = fill; x.fill();
  };
  x.clearRect(0, 0, w, h);
  area(top, '#6f9b6a'); area(ground, '#b9a98c');
  x.beginPath(); x.moveTo(X(0), Y(a)); x.lineTo(X(n), Y(b)); x.strokeStyle = '#c92a2a'; x.lineWidth = 2; x.stroke();
  x.fillStyle = '#17232e'; x.font = '18px system-ui';
  x.fillText(`já ${Math.round(g[0])} m n. m.`, 8, 20);
  const s = `cíl ${Math.round(g[n])} m n. m.`;
  x.fillText(s, w - 8 - x.measureText(s).width, 20);
}

// ---- ovládání ----
function reset(message) {
  stop(); overlay = null; $('run').disabled = !tx; status(message); draw(); store.set();
}
function setTx(lat, lon) {
  tx = { lat, lon }; target = null; $('link').hidden = true;
  reset(`Stanoviště ${lat.toFixed(5)}, ${lon.toFixed(5)}. Spusť výpočet.`);
  fetchWeather();
}
function click(lat, lon) {
  lon = ((lon + 540) % 360) - 180;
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
  }, e => status(e.code === 1 ? 'Přístup k poloze je zakázaný. Povol ho v nastavení.' : 'Polohu se nepodařilo zjistit. Zkus to venku nebo klepni do mapy.'),
  { enableHighAccuracy: true, timeout: 20000 });
};
$('run').onclick = () => { $('panel').classList.remove('open'); compute(); };
$('toggle').onclick = () => $('panel').classList.toggle('open');

function pmrNote() {
  const f = +$('freq').value;
  $('legal').textContent = f >= 446 && f <= 446.2 && (+$('power').value > .5 || $('ant').value !== 'stock')
    ? 'Pozor: na PMR446 smíš jen 0,5 W a pevnou anténu od výrobce.' : '';
  if (f < 130 || f > 520) $('legal').textContent = 'Model i antény platí pro 130–520 MHz.';
}
for (const [k, a] of Object.entries(Core.ANT)) $('ant').add(new Option(a.name, k));
$('weather').add(new Option('Automaticky podle aktuálního počasí', 'auto'));
for (const [k, w] of Object.entries(Core.WEATHER)) $('weather').add(new Option(w.name, k));
for (const w of Object.values(Core.WEATHER)) {
  const li = document.createElement('li');
  li.textContent = `${w.name}: ${w.note}.`;
  $('wxList').append(li);
}
for (const f of ['freq', 'power', 'ant', 'weather', 'range']) $(f).onchange = () => {
  pmrNote(); showWeather();
  reset(tx ? 'Parametry změněny, spočítej dosah znovu.' : 'Klepni do mapy nebo použij GPS.');
  if (target) check();
};

const saved = store.get();
if (saved.v) for (const [k, v] of Object.entries(saved.v)) $(k).value = v;
if (saved.view) view = saved.view;
pmrNote(); showWeather();
if (saved.tx) setTx(saved.tx.lat, saved.tx.lon);
if ('serviceWorker' in navigator && window.isSecureContext && location.hostname !== 'appassets.androidplatform.net') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
