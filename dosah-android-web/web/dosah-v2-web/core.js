// Model šíření VKV/UKV. Běží v prohlížeči, ve workeru i v Node.
(function (root) {
  const R = 6371000, D2R = Math.PI / 180, H = 1.6, BODY = 4;
  // třídy povrchu: 0 volná plocha, 1 les, 2 vesnice, 3 město/průmysl, 4 voda
  const CLUTTER = [0, 12, 10, 15, 0];   // útlum u stanice na 446 MHz (dB)
  const CANOPY = [0, 15, 7, 11, 0];     // výška překážek na trase (m)
  // zisk v dBi je realistický odhad pro anténu na ručce, ne údaj z krabice
  const ANT = {
    stock: { name: 'Původní (stock)', vhf: -5, uhf: -1 },
    na771: { name: 'Nagoya NA-771', vhf: -1, uhf: 1.5 },
    rh770: { name: 'Diamond RH-770 (teleskop, vysunutá)', vhf: 1, uhf: 3 }
  };
  // k = ohyb v atmosféře, extra = útlum/šum v dB, veg = vliv vegetace
  const WEATHER = {
    std:     { name: 'Jasno / běžný stav', k: 4 / 3, extra: 0, veg: 1, note: 'výchozí hodnoty' },
    summer:  { name: 'Horké léto, plné listí', k: 1.2, extra: 0, veg: 1.15, note: 'o něco kratší dosah, hlavně v lese' },
    frost:   { name: 'Suchý mráz, bez listí', k: 4 / 3, extra: 0, veg: 0.8, note: 'lesem to projde o něco lépe; baterie slábne' },
    rain:    { name: 'Déšť', k: 4 / 3, extra: 0.5, veg: 1.2, note: 'samotný déšť skoro nevadí, mokré stromy ano' },
    storm:   { name: 'Bouřka / liják', k: 4 / 3, extra: 3, veg: 1.3, note: 'rušení od blesků a mokrá vegetace; na hřeben nechoď' },
    snow:    { name: 'Mokrý sníh / námraza', k: 4 / 3, extra: 2.5, veg: 1.2, note: 'námraza rozlaďuje anténu' },
    inv:     { name: 'Inverze / mlha', k: 2, extra: 0, veg: 1, note: 'signál se víc ohýbá za obzor, dosah může být delší' },
    duct:    { name: 'Silný tropo (vzácné)', k: 4, extra: 0, veg: 1, note: 'výjimečně daleké spoje, nedá se na to spolehnout' }
  };

  function destination(lat, lon, az, d) {
    const p1 = lat * D2R, a = az * D2R, s = d / R;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(s) + Math.cos(p1) * Math.sin(s) * Math.cos(a));
    const l2 = lon * D2R + Math.atan2(Math.sin(a) * Math.sin(s) * Math.cos(p1), Math.cos(s) - Math.sin(p1) * Math.sin(p2));
    return [p2 / D2R, l2 / D2R];
  }
  function distBearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    const b = Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl));
    return [2 * R * Math.asin(Math.sqrt(h)), (b / D2R + 360) % 360];
  }
  // vzorkování: blízko po 30 m, dál po 1,2 % vzdálenosti
  function distances(range) {
    const out = [0];
    let d = 0;
    while (d < range) { d = Math.min(range, d + Math.max(30, d * 0.012)); out.push(d); }
    return Float64Array.from(out);
  }
  const knife = v => v <= -0.78 ? 0 : 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1);
  // hladká kulatá Země za obzorem, ITU-R P.526
  function sphere(d, h1, h2, lambda, ae) {
    const X = d * Math.cbrt(Math.PI / (lambda * ae * ae));
    const F = X >= 1.6 ? 11 + 10 * Math.log10(X) - 17.6 * X : -20 * Math.log10(X) - 5.6488 * X ** 1.425;
    const G = h => {
      const Y = 2 * h * Math.cbrt(Math.PI ** 2 / (lambda * lambda * ae));
      return Y > 2 ? 17.6 * Math.sqrt(Y - 1.1) - 5 * Math.log10(Y - 1.1) - 8 : 20 * Math.log10(Y + 0.1 * Y ** 3);
    };
    return -(F + G(h1) + G(h2));
  }
  function edge(t, i, j, a, b, lambda) {
    let best = -Infinity, at = -1;
    const di = t.dist[i], D = t.dist[j] - di;
    for (let k = i + 1; k < j; k++) {
      const d1 = t.dist[k] - di, d2 = D - d1;
      const h = t.obs[k] + d1 * d2 / (2 * t.ae) - (a + (b - a) * d1 / D);
      const v = h * Math.sqrt(2 * D / (lambda * d1 * d2));
      if (v > best) { best = v; at = k; }
    }
    return [best, at];
  }
  function budget(p) {
    const uhf = p.freq >= 300, g = ANT[p.ant][uhf ? 'uhf' : 'vhf'];
    const sens = uhf ? -119 : -117;
    return 10 * Math.log10(p.power * 1000) + 2 * g - 2 * BODY - sens;
  }
  // rezerva signálu (dB) v bodě n; -999 = určitě bez spojení
  function evaluate(t, n, p, sum) {
    const w = WEATHER[p.weather], d = t.dist[n], lambda = 299.792458 / p.freq;
    t.ae = w.k * R;
    const a = t.h[0] + H, b = t.h[n] + H, total = budget(p);
    const term = c => CLUTTER[c] * Math.pow(p.freq / 446, 0.25) * w.veg;
    const fixed = term(t.cls[0]) + term(t.cls[n]) + w.extra;
    const fspl = 32.45 + 20 * Math.log10(p.freq) + 20 * Math.log10(Math.max(d, 10) / 1000);
    if (total - fixed - fspl < 0) return -999;
    const mean = sum / (n + 1), he1 = Math.max(H, a - mean), he2 = Math.max(H, b - mean);
    let floor = Math.max(fspl, 40 * Math.log10(Math.max(d, 10)) - 20 * Math.log10(he1 * he2));
    if (d > Math.sqrt(2 * t.ae) * (Math.sqrt(he1) + Math.sqrt(he2))) floor = Math.max(floor, fspl + sphere(d, he1, he2, lambda, t.ae));
    if (total - fixed - floor < 0) return -999;
    // stromy a domy těsně u stanic už pokrývá útlum u stanice
    for (let k = 1; k < n; k++) t.obs[k] = t.h[k] + (t.dist[k] > 300 && d - t.dist[k] > 300 ? CANOPY[t.cls[k]] : 0);
    const [v, at] = edge(t, 0, n, a, b, lambda);
    let diff = 0;
    if (at >= 0 && v > -0.78) {
      diff = knife(v);
      const top = t.obs[at];
      if (at > 1) diff += knife(edge(t, 0, at, a, top, lambda)[0]);
      if (n - at > 1) diff += knife(edge(t, at, n, top, b, lambda)[0]);
    }
    t.los = v <= 0;
    t.loss = Math.max(floor, fspl + diff) + fixed;
    const margin = total - t.loss;
    return margin < 0 ? -999 : margin;
  }
  const trace = (h, dist, cls) => ({ h, dist, cls, obs: new Float64Array(h.length) });
  function ray(h, dist, cls, p) {
    const t = trace(h, dist, cls), out = new Float32Array(h.length);
    let sum = h[0];
    out[0] = 60;
    for (let n = 1; n < h.length; n++) { sum += h[n]; out[n] = evaluate(t, n, p, sum); }
    return out;
  }
  const api = { destination, distBearing, distances, sphere, budget, evaluate, trace, ray, ANT, WEATHER, CANOPY, H, R };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
