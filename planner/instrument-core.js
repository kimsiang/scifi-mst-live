'use strict';

// Each enabled mat occupies two perpendicular courses of touching bars.
// Preserve concrete cover on both faces, including with a single mat.
export function slabGeometryError({meshTop, meshBot, barD, barS, cover, objX, objY, objZ}) {
  const mats = Number(meshTop) + Number(meshBot);
  if (!mats) return '';
  if (!(barD > 0 && barS >= barD)) return 'Bar spacing must be at least the bar diameter.';
  const minDepth = 2 * cover + 2 * mats * barD;
  if (objZ < minDepth) {
    return `Reinforcement needs at least ${minDepth} mm slab thickness. Increase thickness or reduce cover, diameter or the number of mats.`;
  }
  if (Math.min(objX, objY) < 2 * cover + barD) {
    return 'Increase the slab width and length to fit the bar diameter and cover.';
  }
  return '';
}

function outerBarZ({objZ, cover, barD}, mesh) {
  return mesh * (objZ / 2 - cover - barD / 2);
}

// corrOn records the request. The only target is a longitudinal bottom bar.
// The effective elevation is relative to the slab centre, even in a translated survey.
export function corrosionSetup(parameters) {
  const requested = parameters.corrOn && parameters.corrLoss > 0;
  const state = !requested ? 'off' : parameters.meshBot ? 'active' : 'suspended';
  return {mesh:'bottom', state, z:state === 'active' ? outerBarZ(parameters, -1) : null};
}

/* =====================================================================================================
   SIM — pure physics, no rendering. Units: mm, MeV, mrad where noted.
   Coordinates: x, y horizontal (slab length x, width y), z vertical up, object centred at the origin.
   ===================================================================================================== */
export const SIM = (() => {
  const MMU = 105.658;
  const STOP_ENERGY = MMU + 2;   // total energy at the 2 MeV kinetic cutoff
  // X0 in mm; dE/dx in MeV/mm (≈1.1 × minimum-ionising, a fair mean for cosmic muons of a few GeV)
  const MATS = [
    { name: 'air',      X0: 303900, dEdx: 0.00024 },
    { name: 'concrete', X0: 115.5,  dEdx: 0.43 },    // ρ = 2.30 g/cm³
    { name: 'steel',    X0: 17.57,  dEdx: 1.26 },    // ρ = 7.87 g/cm³
  ];
  const PS = { X0: 413.1 }, AL = { X0: 88.97 };

  // ---------- random numbers ----------
  // Display seeds are part of saved ROI provenance. Batches use a separate
  // starting point and odd increment so neither stream retraces the other.
  const EVENT_INCREMENT = 0x6D2B79F5;
  let increment = EVENT_INCREMENT;
  let s0 = 0x9E3779B9;
  let spare = null;
  function seed(value) {
    s0 = value | 0;
    increment = EVENT_INCREMENT;
    spare = null;
  }
  function seedBatch(value) {
    seed(value ^ 0xA511E9B3);
    increment = 0x9E3779B9;
  }
  function rnd() {
    s0 = (s0 + increment) | 0;
    let t = Math.imul(s0 ^ (s0 >>> 15), 1 | s0);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  // Replay synchronously without advancing the exposure's random stream or its cached Gaussian.
  function withSeed(value, generate) {
    const previous = s0, previousSpare = spare, previousIncrement = increment;
    seed(value);
    try { return generate(); }
    finally { s0 = previous; spare = previousSpare; increment = previousIncrement; }
  }
  function gauss() { if (spare !== null) { const g = spare; spare = null; return g; }
    let u = 0; while (u < 1e-12) u = rnd(); const v = rnd(), m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(6.283185307 * v); return m * Math.cos(6.283185307 * v); }
  function poisson(mu) { if (mu <= 0) return 0; if (mu > 40) return Math.max(0, Math.round(mu + Math.sqrt(mu) * gauss()));
    const L = Math.exp(-mu); let k = 0, p = 1; do { k++; p *= rnd(); } while (p > L); return k - 1; }

  // ---------- sea-level cosmic-muon flux: Guan et al. 2015 (arXiv:1509.06176), modified Gaisser ----------
  function cosStar(c) { const P1 = 0.102573, P2 = -0.068287, P3 = 0.958633, P4 = 0.0407253, P5 = 0.817285;
    return Math.sqrt((c * c + P1 * P1 + P2 * Math.pow(c, P3) + P4 * Math.pow(c, P5)) / (1 + P1 * P1 + P2 + P4)); }
  function guan(E, c) { const cs = cosStar(c);   // E in GeV, returns cm⁻² s⁻¹ sr⁻¹ GeV⁻¹
    return 0.14 * Math.pow(E * (1 + 3.64 / (E * Math.pow(cs, 1.29))), -2.7) * (1 / (1 + 1.1 * E * cs / 115) + 0.054 / (1 + 1.1 * E * cs / 850)); }
  const FLUX = (() => {
    const NC = 60, NE = 160, cMin = Math.cos(80 * Math.PI / 180), lE0 = Math.log(0.2), lE1 = Math.log(1000);
    const dc = (1 - cMin) / NC, dl = (lE1 - lE0) / NE;
    const cdf = new Float64Array(NC * NE); let tot = 0;
    for (let i = 0; i < NC; i++) { const c = cMin + (i + 0.5) * dc;
      for (let j = 0; j < NE; j++) { const E = Math.exp(lE0 + (j + 0.5) * dl);
        tot += guan(E, c) * E * dl * dc * c * 2 * Math.PI; cdf[i * NE + j] = tot; } }
    for (let k = 0; k < cdf.length; k++) cdf[k] /= tot;
    return { NC, NE, cMin, lE0, dc, dl, cdf, phi: tot };   // phi: cm⁻² s⁻¹ through a horizontal plane
  })();
  function sampleMuon() {
    const u = rnd(), cdf = FLUX.cdf; let lo = 0, hi = cdf.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cdf[m] < u) lo = m + 1; else hi = m; }
    const i = Math.floor(lo / FLUX.NE), j = lo % FLUX.NE;
    const c = FLUX.cMin + (i + rnd()) * FLUX.dc;
    const E = Math.max(0.11, Math.exp(FLUX.lE0 + (j + rnd()) * FLUX.dl));
    return { E: E * 1000, c };   // MeV
  }

  // ---------- geometry ----------
  function fibresAcross(span, pitch) {
    // Avoid losing the last channel when a complete row fits (220 / 1.1).
    // Keep finer imported dimensions at their original precision.
    const spanUm = Math.round(span * 1000);
    const pitchUm = Math.round(pitch * 1000);
    if (spanUm / 1000 === span && pitchUm / 1000 === pitch) {
      return Math.floor(spanUm / pitchUm);
    }
    const count = span / pitch;
    return Math.floor(count + Number.EPSILON * count);
  }

  function build(P) {
    const slabError = slabGeometryError(P);
    if (slabError) throw new RangeError(slabError);
    const G = { P };
    const pitch = Math.max(P.pitch, P.fibD);
    G.pitch = pitch;
    const HX = P.objX / 2, HY = P.objY / 2, HZ = P.objZ / 2;
    G.obj = { HX, HY, HZ };
    G.det = { HX: P.detX / 2, HY: P.detY / 2 };
    G.slT = P.lpsl * P.fibD;
    const layers = [], sls = [];
    const seq = P.lpsl === 4 ? [[0, -1], [0, 1], [1, -1], [1, 1]] : [[0, 0], [1, 0]];
    const fill = P.shape === 'round' ? Math.PI / 4 : 1;
    for (let trk = 0; trk < 2; trk++) for (let s = 0; s < P.nsl; s++) {
      const inner = HZ + P.gap + s * P.lever;
      const top = trk === 0 ? inner + G.slT : -inner;
      const sl = { id: sls.length, trk, s, top, bot: top - G.slT, mid: top - G.slT / 2,
        t: P.lpsl * P.fibD * fill / PS.X0 + P.support / AL.X0, layers: [] };
      sls.push(sl);
      seq.forEach(([proj, st], j) => {
        const span = proj === 0 ? P.detX : P.detY, len = proj === 0 ? P.detY : P.detX;
        const n = Math.max(2, fibresAcross(span, pitch));
        const off = st * pitch / 4;
        const L = { id: layers.length, trk, sl: sl.id, s, j, proj, z: top - (j + 0.5) * P.fibD, n,
          u0: -(n - 1) / 2 * pitch + off, half: len / 2 };
        layers.push(L); sl.layers.push(L);
      });
    }
    G.layers = layers; G.sls = sls;
    G.planes = []; for (const sl of sls) for (const proj of [0, 1]) G.planes.push({ sl: sl.id, trk: sl.trk, proj, layers: sl.layers.filter(L => L.proj === proj) });
    const topS = sls.filter(q => q.trk === 0).sort((a, b) => b.top - a.top);
    const botS = sls.filter(q => q.trk === 1).sort((a, b) => b.top - a.top);
    G.order = [...topS.map(q => ({ sl: q })), { obj: true }, ...botS.map(q => ({ sl: q }))];
    G.zGen = topS[0].top + 1;
    G.zBot = botS[botS.length - 1].bot;

    // reinforcement: two orthogonal meshes (bottom and/or top). Longitudinal bars (along x) outermost.
    const bars = [], br = P.barD / 2;
    const positions = (half) => { const lim = half - P.cover - br;
      const n = Math.floor(2 * lim / P.barS); const out = []; for (let i = 0; i <= n; i++) out.push((i - n / 2) * P.barS); return out; };
    const meshes = []; if (P.meshBot) meshes.push(-1); if (P.meshTop) meshes.push(1);
    for (const sg of meshes) {
      const zo = outerBarZ(P, sg);
      const zi = zo - sg * 2 * br;
      for (const y of positions(HY)) bars.push({ ax: 0, a: y, z: zo, r: br, mesh: sg });
      for (const x of positions(HX)) bars.push({ ax: 1, a: x, z: zi, r: br, mesh: sg });
    }
    G.bars = bars; G.corr = null;
    if (corrosionSetup(P).state === 'active') {
      const candidates = bars.filter(b => b.mesh === -1 && b.ax === 0);
      candidates.sort((a, b) => Math.abs(a.a - P.corrY) - Math.abs(b.a - P.corrY));
      const h = Math.min(P.corrLen / 2, HX);
      const c = Math.max(-HX + h, Math.min(HX - h, P.corrX));
      G.corr = candidates[0];
      G.corr.corr = { c, h, r: br * Math.sqrt(Math.max(0, 1 - P.corrLoss / 100)) };
    }
    G.void = null;
    if (P.voidOn) { const h = Math.min(P.voidS / 2, HX, HY, HZ);
      G.void = { h, cx: Math.max(-HX + h, Math.min(HX - h, P.voidX)), cy: Math.max(-HY + h, Math.min(HY - h, P.voidY)), cz: Math.max(-HZ + h, Math.min(HZ - h, P.voidZ)) }; }
    G.bandZ = [...new Set(bars.map(b => b.z))];
    // imaging region: object ∩ detector footprint, plus a margin above/below the slab
    G.imgR = { hx: Math.min(HX, G.det.HX), hy: Math.min(HY, G.det.HY), hz: HZ + Math.min(P.gap * 0.5, 60) };
    // inventory
    let nf = 0, km = 0, sipm = 0;
    for (const L of layers) { nf += L.n; km += L.n * (2 * L.half + 100) / 1e6; sipm += Math.ceil(L.n / P.gang); }
    G.inv = { nf, km, sipm, ch: Math.ceil(sipm / P.mux) };
    G.inv.boards = Math.ceil(G.inv.ch / 64);
    return G;
  }

  function matAt(G, x, y, z) {
    const o = G.obj; if (x < -o.HX || x > o.HX || y < -o.HY || y > o.HY || z < -o.HZ || z > o.HZ) return 0;
    const bars = G.bars;
    for (let i = 0; i < bars.length; i++) { const b = bars[i]; const dz = z - b.z; if (dz > b.r || dz < -b.r) continue;
      let r = b.r, d;
      if (b.ax === 0) { d = y - b.a; if (b.corr && Math.abs(x - b.corr.c) < b.corr.h) r = b.corr.r; }
      else d = x - b.a;
      if (d * d + dz * dz < r * r) return 2; }
    const v = G.void; if (v && Math.abs(x - v.cx) < v.h && Math.abs(y - v.cy) < v.h && Math.abs(z - v.cz) < v.h) return 0;
    return 1;
  }

  function boxHit(p, d, o) {   // slab method → [t0,t1] or null
    let t0 = -Infinity, t1 = Infinity; const H = [o.HX, o.HY, o.HZ];
    for (let k = 0; k < 3; k++) {
      if (Math.abs(d[k]) < 1e-12) { if (p[k] < -H[k] || p[k] > H[k]) return null; continue; }
      let a = (-H[k] - p[k]) / d[k], b = (H[k] - p[k]) / d[k]; if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a; if (b < t1) t1 = b; }
    return t1 > Math.max(t0, 0) ? [Math.max(t0, 0), t1] : null;
  }

  function kick(d, th0) {   // small-angle Gaussian deflection in two orthogonal planes; returns θ² applied
    let e1x = d[1], e1y = -d[0], e1z = 0; let n = Math.hypot(e1x, e1y);
    if (n < 1e-9) { e1x = 1; e1y = 0; n = 1; } e1x /= n; e1y /= n;
    const e2x = d[1] * e1z - d[2] * e1y, e2y = d[2] * e1x - d[0] * e1z, e2z = d[0] * e1y - d[1] * e1x;
    const g1 = gauss() * th0, g2 = gauss() * th0;
    d[0] += g1 * e1x + g2 * e2x; d[1] += g1 * e1y + g2 * e2y; d[2] += g1 * e1z + g2 * e2z;
    const m = Math.hypot(d[0], d[1], d[2]); d[0] /= m; d[1] /= m; d[2] /= m;
    return g1 * g1 + g2 * g2;
  }
  const highland = (p, E, t, tTot) => 13.6 * E / (p * p) * Math.sqrt(t) * Math.max(0.3, 1 + 0.038 * Math.log(Math.max(tTot, 1e-4)));

  // ---------- fibre response for one layer ----------
  function layerHits(G, L, u, v, tu, tv, out) {
    const P = G.P, p = G.pitch, rc = P.fibD / 2 * 0.94;   // 3% cladding each side
    if (Math.abs(v) > L.half) return;
    const s1 = Math.sqrt(1 + tu * tu), stretch = Math.sqrt(1 + tu * tu + tv * tv) / s1;
    const reach = P.shape === 'round' ? rc * s1 : rc * (1 + Math.abs(tu));
    const iLo = Math.max(0, Math.ceil((u - reach - L.u0) / p)), iHi = Math.min(L.n - 1, Math.floor((u + reach - L.u0) / p));
    const att = Math.exp(-(L.half - v) / P.att);
    for (let i = iLo; i <= iHi; i++) {
      const du = u - (L.u0 + i * p); let chord = 0;
      if (P.shape === 'round') { const D = Math.abs(du) / s1; if (D < rc) chord = 2 * Math.sqrt(rc * rc - D * D); }
      else { // square: dz interval where |du + tu·dz| < rc and |dz| < rc
        let a = -rc, b = rc;
        if (Math.abs(tu) > 1e-9) { let z1 = (-rc - du) / tu, z2 = (rc - du) / tu; if (z1 > z2) { const t = z1; z1 = z2; z2 = t; } a = Math.max(a, z1); b = Math.min(b, z2); }
        else if (Math.abs(du) >= rc) b = a;
        if (b > a) chord = (b - a) * s1; }
      if (chord <= 0) continue;
      const npe = poisson(P.ly * chord * stretch * att);
      if (npe >= P.thr) out.set(i, (out.get(i) || 0) + npe);
    }
  }

  function clusterize(G, L, fired) {
    const P = G.P, g = P.gang, p = G.pitch; const ch = new Map();
    for (const [i, q] of fired) { const c = Math.floor(i / g); ch.set(c, (ch.get(c) || 0) + q); }
    const keys = [...ch.keys()].sort((a, b) => a - b); const out = []; let cur = null;
    for (const c of keys) {
      const nInCh = Math.min(g, L.n - c * g), uc = L.u0 + (c * g + (nInCh - 1) / 2) * p, q = ch.get(c);
      if (cur && c === cur.last + 1) { cur.sw += q * uc; cur.q += q; cur.last = c; cur.w++; }
      else { cur = { sw: q * uc, q, last: c, w: 1 }; out.push(cur); } }
    return out.map(c => ({ u: c.sw / c.q, q: c.q, w: c.w }));
  }

  // straight-line pattern recognition in one projection of one tracker: returns ranked candidate lines (LSQ-refit)
  function fitCands(G, Ls, clu) {
    const withC = Ls.filter(L => clu[L.id].length);
    if (withC.length < 2) return [];
    withC.sort((a, b) => b.z - a.z);
    const P = G.P, w = 2.5 * G.pitch * P.gang + 1.0;
    const A = withC.slice(0, 2), B = withC.slice(-2), seen = new Set(), out = [];
    for (const la of A) for (const lb of B) { if (Math.abs(la.z - lb.z) < 0.5 * P.lever) continue;
      for (const ca of clu[la.id]) for (const cb of clu[lb.id]) {
        const b0 = (cb.u - ca.u) / (lb.z - la.z), a0 = ca.u - b0 * la.z;
        const pick = []; let key = '', zmin = Infinity, zmax = -Infinity;
        for (const L of withC) { let bd = w, bi = -1;
          clu[L.id].forEach((c, i) => { const r = Math.abs(c.u - (a0 + b0 * L.z)); if (r < bd) { bd = r; bi = i; } });
          if (bi >= 0) { pick.push([L.z, clu[L.id][bi].u]); key += L.id + ':' + bi + ','; zmin = Math.min(zmin, L.z); zmax = Math.max(zmax, L.z); } }
        if (pick.length < 2 || zmax - zmin < 0.5 * P.lever || seen.has(key)) continue; seen.add(key);
        let S = 0, Sz = 0, Su = 0, Szz = 0, Szu = 0;
        for (const [z, u] of pick) { S++; Sz += z; Su += u; Szz += z * z; Szu += z * u; }
        const den = S * Szz - Sz * Sz; if (Math.abs(den) < 1e-9) continue;
        const b = (S * Szu - Sz * Su) / den, a = (Su - b * Sz) / S;
        let chi = 0; for (const [z, u] of pick) chi += (u - a - b * z) ** 2;
        out.push({ a, b, n: pick.length, chi });
      } }
    out.sort((p, q) => (q.n - p.n) || (p.chi - q.chi));
    return out.slice(0, 6);
  }
  // pair incoming and outgoing candidates: hit count first, then a mild preference for small deflection
  function pairFit(top, bot) {
    let best = null;
    for (const t of top) for (const b of bot) {
      const db = Math.atan(b.b) - Math.atan(t.b);
      const sc = (t.n + b.n) * 1e4 - (t.chi + b.chi) - 0.9e4 * Math.min(1, (db / 0.15) ** 2);
      if (!best || sc > best.sc) best = { sc, t, b };
    }
    return best;
  }

  function cross(u, v) {
    return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  }
  function closestApproach(p1, d1, p2, d2) {
    const w0 = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
    const normal = cross(d1, d2);
    const sine = Math.hypot(...normal);
    const b = dot(d1, d2);
    const th = Math.atan2(sine, b) * 1000;
    // Keep direction and separation for fits below the 0.001 mrad localisation
    // threshold. Parallel lines have infinitely many closest point pairs.
    if (sine < 1e-6) {
      const dca = sine < 1e-12
        ? Math.hypot(...cross(w0, d1))
        : Math.abs(dot(w0, normal)) / sine;
      return { th, dca, poca: null };
    }
    const a = dot(d1, d1), c = dot(d2, d2), d = dot(d1, w0), e = dot(d2, w0);
    const den = a * c - b * b;
    const s = (b * e - c * d) / den, t = (a * e - b * d) / den;
    const q1 = [p1[0] + s * d1[0], p1[1] + s * d1[1], p1[2] + s * d1[2]], q2 = [p2[0] + t * d2[0], p2[1] + t * d2[1], p2[2] + t * d2[2]];
    const dca = Math.hypot(q1[0] - q2[0], q1[1] - q2[1], q1[2] - q2[2]);
    const poca = { x: (q1[0] + q2[0]) / 2, y: (q1[1] + q2[1]) / 2, z: (q1[2] + q2[2]) / 2, dca };
    return { th, dca, poca };
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (v) => { const m = Math.hypot(v[0], v[1], v[2]); return [v[0] / m, v[1] / m, v[2] / m]; };

  // ---------- one cosmic muon ----------
  function simulate(G, keepDisplay) {
    const P = G.P;
    const mu = sampleMuon();
    let E = mu.E, p = Math.sqrt(E * E - MMU * MMU);
    const sT = Math.sqrt(1 - mu.c * mu.c), phi = 2 * Math.PI * rnd();
    const d = [sT * Math.cos(phi), sT * Math.sin(phi), -mu.c];
    const pos = [(rnd() - 0.5) * P.detX, (rnd() - 0.5) * P.detY, G.zGen];
    // A muon can scatter back into the lower arm. Only path recording differs
    // between display and batch so both consume the same random sequence.
    const ev = { E0: E, p0: p, cosT: mu.c, phi, ok: false, why: '', cross: new Array(G.layers.length), fired: [],
      clu: new Array(G.layers.length), path: keepDisplay ? [pos.slice()] : null, len: [0, 0, 0], dE: 0, pObj: p };
    function moveZ(z) {
      const t = (z - pos[2]) / d[2];
      // A scattered muon can turn upwards. A plane behind the current ray
      // cannot produce a hit, even if its back-projection falls in the aperture.
      if (!Number.isFinite(t) || t <= 0) return false;
      pos[0] += t * d[0];
      pos[1] += t * d[1];
      pos[2] = z;
      return true;
    }
    let dirIn = null, dirOut = null, inArea = true, cw = 0, cx = 0, cy = 0, cz = 0, stopped = false;
    transport: for (const el of G.order) {
      if (el.sl) {
        const sl = el.sl, half = sl.layers.length / 2;
        if (sl.trk === 1 && !dirOut) dirOut = d.slice();
        for (const L of sl.layers) {
          if (L.j === half) {
            if (keepDisplay) ev.path.push(pos.slice());
            kick(d, highland(p, E, sl.t, sl.t));
          }
          if (!moveZ(L.z)) {
            ev.why = 'no forward intersection';
            break transport;
          }
          const u = L.proj === 0 ? pos[0] : pos[1], v = L.proj === 0 ? pos[1] : pos[0];
          const tu = (L.proj === 0 ? d[0] : d[1]) / d[2], tv = (L.proj === 0 ? d[1] : d[0]) / d[2];
          const inside = Math.abs(pos[0]) <= G.det.HX && Math.abs(pos[1]) <= G.det.HY;
          if (!inside) inArea = false;
          ev.cross[L.id] = { u, v, inside };
          const f = new Map(); layerHits(G, L, u, v, tu, tv, f);
          const nn = poisson(P.noise);   // SiPM dark counts / optical cross-talk above threshold
          for (let k = 0; k < nn; k++) { const i = Math.floor(rnd() * L.n); f.set(i, (f.get(i) || 0) + Math.ceil(P.thr) + (rnd() < 0.25 ? 1 : 0)); }
          ev.fired.push([L.id, f]);
          ev.clu[L.id] = clusterize(G, L, f);
        }
        if (keepDisplay) ev.path.push(pos.slice());
        if (sl.trk === 0) dirIn = d.slice();
      } else {
        const hit = boxHit(pos, d, G.obj);
        if (!hit) continue;
        const t0 = hit[0];
        pos[0] += t0 * d[0]; pos[1] += t0 * d[1]; pos[2] += t0 * d[2];
        if (keepDisplay) ev.path.push(pos.slice());
        ev.pObj = p;
        // total X/X0 along the initial straight line, for the Highland log term
        let tTot = 0; { const L = hit[1] - t0, n = Math.max(4, Math.ceil(L / 5));
          for (let k = 0; k < n; k++) { const s = (k + 0.5) * L / n; tTot += (L / n) / MATS[matAt(G, pos[0] + s * d[0], pos[1] + s * d[1], pos[2] + s * d[2])].X0; } }
        const step = P.step, o = G.obj; let k = 0;
        while (k++ < 20000) {
          let mx = pos[0] + 0.5 * step * d[0], my = pos[1] + 0.5 * step * d[1], mz = pos[2] + 0.5 * step * d[2];
          if (mx < -o.HX - 1e-6 || mx > o.HX + 1e-6 || my < -o.HY - 1e-6 || my > o.HY + 1e-6 || mz < -o.HZ - 1e-6 || mz > o.HZ + 1e-6) break;
          const m = matAt(G, mx, my, mz), M = MATS[m];
          // Near the cutoff the muon may reach a slab face before it stops.
          let distance = step;
          if (E - M.dEdx * step <= STOP_ENERGY) {
            const boundary = boxHit(pos, d, o);
            if (!boundary) break;
            const range = (E - STOP_ENERGY) / M.dEdx;
            stopped = range <= boundary[1];
            distance = Math.min(range, boundary[1]);
            mx = pos[0] + 0.5 * distance * d[0];
            my = pos[1] + 0.5 * distance * d[1];
            mz = pos[2] + 0.5 * distance * d[2];
          }
          ev.len[m === 0 ? 2 : m - 1] += distance;
          const loss = M.dEdx * distance;
          E = stopped ? STOP_ENERGY : E - loss;
          ev.dE = stopped ? ev.E0 - E : ev.dE + loss;
          p = Math.sqrt(E * E - MMU * MMU);
          pos[0] += distance * d[0]; pos[1] += distance * d[1]; pos[2] += distance * d[2];
          // This is the truth path for ROI intersections. Only the renderer
          // can simplify it. Batches never allocate a path.
          if (keepDisplay) ev.path.push(pos.slice());
          if (stopped) break transport;
          if (m > 0) {
            const t2 = kick(d, highland(p, E, distance / M.X0, tTot));
            cw += t2; cx += t2 * mx; cy += t2 * my; cz += t2 * mz;
          }
          if (distance < step) break;
        }
      }
    }
    ev.pOut = p;
    ev.trueC = cw > 0 ? [cx / cw, cy / cw, cz / cw] : null;
    if (ev.why) return ev;
    if (stopped) { ev.why = 'stopped in slab'; return ev; }
    if (keepDisplay && moveZ(G.zBot - 1)) ev.path.push(pos.slice());
    if (!inArea) { ev.why = 'outside acceptance'; return ev; }
    ev.trig = true;
    // truth angles
    const ti = dirIn, to = dirOut;
    ev.thT = Math.acos(Math.min(1, dot(ti, to))) * 1000;
    ev.thxT = (Math.atan(to[0] / to[2]) - Math.atan(ti[0] / ti[2])) * 1000;
    ev.thyT = (Math.atan(to[1] / to[2]) - Math.atan(ti[1] / ti[2])) * 1000;
    // reconstruction
    const fits = [[null, null], [null, null]];
    for (let proj = 0; proj < 2; proj++) {
      const pr = pairFit(fitCands(G, G.layers.filter(L => L.trk === 0 && L.proj === proj), ev.clu),
                         fitCands(G, G.layers.filter(L => L.trk === 1 && L.proj === proj), ev.clu));
      if (!pr) { ev.why = 'fit failed'; return ev; }
      fits[0][proj] = pr.t; fits[1][proj] = pr.b; }
    ev.fit = fits;
    const p1 = [fits[0][0].a, fits[0][1].a, 0], d1 = unit([fits[0][0].b, fits[0][1].b, 1]);
    const p2 = [fits[1][0].a, fits[1][1].a, 0], d2 = unit([fits[1][0].b, fits[1][1].b, 1]);
    Object.assign(ev, closestApproach(p1, d1, p2, d2));
    ev.thx = (Math.atan(fits[1][0].b) - Math.atan(fits[0][0].b)) * 1000;
    ev.thy = (Math.atan(fits[1][1].b) - Math.atan(fits[0][1].b)) * 1000;
    ev.ok = true; ev.why = 'ok';
    return ev;
  }

  return { build, simulate, matAt, seed, seedBatch, withSeed, FLUX, MATS };
})();

export const DEF = {
  detX: 500, detY: 500, fibD: 1.0, pitch: 1.1, shape: 'round', lpsl: 4, nsl: 2, lever: 300, gap: 100, support: 1.0,
  ly: 12, thr: 2.5, att: 3500, noise: 0.1, gang: 1, mux: 4,
  objX: 1000, objY: 800, objZ: 250, barD: 16, barS: 150, cover: 35, meshTop: 1, meshBot: 1,
  voidOn: 1, voidS: 100, voidX: -90, voidY: 75, voidZ: 0,
  corrOn: 1, corrLoss: 60, corrLen: 160, corrX: 110, corrY: -150,
  vox: 20, minCnt: 5, slab: 3, est: 'mean', pKnown: 0, clip: 50, thMin: 0, thMax: 300, dcaMax: 20, colorBy: 'theta', showMax: 40000, voxThr: 90, logScale: 0, ptsIn: 1,
  burst: 5000, step: 2,
};
