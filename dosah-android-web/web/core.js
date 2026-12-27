// Výpočetní model šíření (bez závislosti na prohlížeči)
(function (root) {
  const R_EARTH = 6371000, K = 4 / 3, D2R = Math.PI / 180;

  function destination(lat, lon, az, d) {
    const p1 = lat * D2R, l1 = lon * D2R, a = az * D2R, s = d / R_EARTH;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(s) + Math.cos(p1) * Math.sin(s) * Math.cos(a));
    const l2 = l1 + Math.atan2(Math.sin(a) * Math.sin(s) * Math.cos(p1), Math.cos(s) - Math.sin(p1) * Math.sin(p2));
    return [p2 / D2R, l2 / D2R];
  }
  function distBearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    const d = 2 * R_EARTH * Math.asin(Math.sqrt(h));
    const b = Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl));
    return [d, (b / D2R + 360) % 360];
  }
  // útlum ostrou překážkou, ITU-R P.526
  function knife(v) {
    return v <= -0.78 ? 0 : 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1);
  }
  // nejhorší překážka mezi body i..j; a,b = výšky antén nad hladinou moře
  function edge(g, step, i, j, a, b, lambda) {
    let best = -Infinity, at = -1;
    const D = (j - i) * step;
    for (let k = i + 1; k < j; k++) {
      const d1 = (k - i) * step, d2 = D - d1;
      const h = g[k] + d1 * d2 / (2 * K * R_EARTH) - (a + (b - a) * d1 / D);
      const v = h * Math.sqrt(2 * D / (lambda * d1 * d2));
      if (v > best) { best = v; at = k; }
    }
    return [best, at];
  }
  // g = profil terénu od vysílače (index 0) s krokem step; vyhodnotí bod n
  function evaluate(g, step, n, p, sum) {
    const d = n * step, lambda = 299.792458 / p.freq;
    const a = g[0] + p.htx, b = g[n] + p.hrx;
    const [v, at] = edge(g, step, 0, n, a, b, lambda);
    let diff = 0;
    if (at >= 0 && v > -0.78) {
      diff = knife(v);
      // Deygout: ještě jedna překážka na každé straně hlavní hrany
      const top = g[at];
      if (at > 1) diff += knife(edge(g, step, 0, at, a, top, lambda)[0]);
      if (n - at > 1) diff += knife(edge(g, step, at, n, top, b, lambda)[0]);
      diff = Math.min(diff, 60);
    }
    const fspl = 32.45 + 20 * Math.log10(p.freq) + 20 * Math.log10(Math.max(d, 1) / 1000);
    // odraz od země: efektivní výška = výška nad průměrným terénem na trase
    const mean = sum / (n + 1);
    const he1 = Math.max(p.htx, a - mean), he2 = Math.max(p.hrx, b - mean);
    const plane = 40 * Math.log10(Math.max(d, 1)) - 20 * Math.log10(he1 * he2);
    const loss = Math.max(fspl + diff, plane) + p.env;
    const rx = 10 * Math.log10(p.power * 1000) + p.gtx + p.grx - loss;
    const margin = rx - p.sens;
    const los = v <= 0;
    const cls = margin < 0 ? 0 : (los && margin >= p.reserve ? 2 : 1);
    return { d, rx, margin, los, loss, cls };
  }
  function radial(g, step, p) {
    const out = new Uint8Array(g.length);
    let sum = g[0];
    out[0] = 2;
    for (let n = 1; n < g.length; n++) {
      sum += g[n];
      out[n] = evaluate(g, step, n, p, sum).cls;
    }
    return out;
  }
  const api = { destination, distBearing, knife, evaluate, radial, R_EARTH, K };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
