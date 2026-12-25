import assert from 'node:assert/strict';
import test from 'node:test';
import { crossedRegions, sampleGeometricEvent } from '../planner/event-geometry.js';

function panel(id, role, x, z, w = 500, d = 400, yaw = 0) {
  return { id, name: id, x, y: 0, z, w, d, t: 5, yaw, role };
}
function zone(id, x, z, kind = 'roi') {
  return { id, kind, x, y: 0, z, w: 10, d: 10, h: 10 };
}
function point(p, u, v) {
  const angle = p.yaw * Math.PI / 180;
  const a = u * p.w / 2, b = v * p.d / 2;
  return [p.x + a * Math.cos(angle) - b * Math.sin(angle),
    p.y + a * Math.sin(angle) + b * Math.cos(angle), p.z];
}
function inside(p, [x, y, z]) {
  const angle = p.yaw * Math.PI / 180;
  return z === p.z && Math.abs((x-p.x)*Math.cos(angle)+(y-p.y)*Math.sin(angle)) <= p.w/2 + 1e-9 &&
    Math.abs(-(x-p.x)*Math.sin(angle)+(y-p.y)*Math.cos(angle)) <= p.d/2 + 1e-9;
}
const settings = { intensity: 70, efficiency: 0.9, transmission: 0.77 };

test('seeded output is reproducible, downward and contains only physical plane crossings', () => {
  const panels = [panel('u', 'upper', -100, 250, 123, 642, 33), panel('l', 'lower', 200, -120, 320, 470, -15)];
  const plan = { panels, settings, zones: [] };
  for (let seed = 0; seed < 35; seed++) {
    const e = sampleGeometricEvent(plan, 'u', 'l', seed);
    assert.equal(e.seed,seed);
    assert.ok(Number.isInteger(e.tries) && e.tries > 0 && e.tries <= 4096);
    assert.deepEqual(e, sampleGeometricEvent(plan, 'u', 'l', seed));
    assert.ok(inside(panels[0],e.truth[0]));
    assert.ok(inside(panels[1],e.truth[1]));
    assert.deepEqual(e.hits, e.truth);
    assert.deepEqual(e.fits, []);
    assert.equal(e.poca, null);
    assert.equal(e.thetaMrad, null);
    assert.equal(e.momentumGeV, null);
    assert.equal(e.reconstructed, false);
  }
  const reduced = { ...plan, settings: { intensity: 0.01, efficiency: 0.2, transmission: 0.05 } };
  assert.deepEqual(sampleGeometricEvent(reduced, 'u', 'l', 3), sampleGeometricEvent(plan, 'u', 'l', 3));
});

test('a smaller lower anchor and very distant off-axis panel yield finite downward samples', () => {
  const panels = [panel('u', 'upper', 1e7, 0.00002, 1400, 1000, 59), panel('l', 'lower', -1e7, 0, 4, 3, -30)];
  const plan = { panels, settings, zones: [] };
  const e = sampleGeometricEvent(plan, 'u', 'l', 8);
  assert.ok(inside(panels[0], e.truth[0]));
  assert.ok(inside(panels[1], e.truth[1]));
});

test('empty, zero-rate or unresolved contacts produce no event', () => {
  const plan = { panels: [panel('u', 'upper', 0, 10), panel('l', 'lower', 0, 0)], settings, zones: [] };
  assert.equal(sampleGeometricEvent(plan, 'l', 'u', 10), null);
  assert.equal(sampleGeometricEvent(plan, 'u', 'missing', 10), null);
  for (const key of ['intensity', 'transmission', 'efficiency']) {
    assert.equal(sampleGeometricEvent({ ...plan, settings: {...settings,[key]:0} },'u','l',10), null);
  }
  // Edge-touching nonoverlapping apertures approach zero acceptance as H -> 0.
  plan.panels[0].z = 1e-10;
  plan.panels[1].x = 500;
  assert.equal(sampleGeometricEvent(plan, 'u', 'l', 1), null);
  plan.panels[0].z = 0;
  assert.equal(sampleGeometricEvent(plan, 'u', 'l', 1), null);
});

// Independent six-point Gauss-Legendre product quadrature of r^-6 on the apertures.
// H^4 and constant Jacobians cancel in conditional expectations.
function meanUpperX(upper, lower) {
  const nodes = [-0.9324695142031521, -0.6612093864662645, -0.2386191860831969, 0.2386191860831969, 0.6612093864662645, 0.9324695142031521];
  const weights = [0.1713244923791704, 0.3607615730481386, 0.4679139345726910, 0.4679139345726910, 0.3607615730481386, 0.1713244923791704];
  function nodesOn(p) {
    return nodes.flatMap((u,i) => nodes.map((v,j)=>({ p:point(p,u,v), w:weights[i]*weights[j] })));
  }
  let norm = 0, numerator = 0;
  const receivers = nodesOn(lower);
  for (const a of nodesOn(upper)) for (const b of receivers) {
    const r = Math.hypot(a.p[0]-b.p[0], a.p[1]-b.p[1], a.p[2]-b.p[2]);
    const weight = a.w * b.w / r ** 6;
    norm += weight;
    numerator += weight * a.p[0];
  }
  return numerator / norm;
}

test('both sampling proposals reproduce independent cosine-weighted aperture moments', () => {
  for (const panels of [
    [panel('u','upper',0,180,500,400,24), panel('l','lower',180,0,500,450,-18)],
    [panel('u','upper',0,300,250,320,35), panel('l','lower',420,0,380,210,-23)],
  ]) {
    const plan = { panels, settings, zones: [] };
    let sum = 0;
    const trials = 15000;
    for (let seed = 0; seed < trials; seed++) sum += sampleGeometricEvent(plan, 'u', 'l', seed).truth[0][0];
    const target = meanUpperX(...panels);
    assert.ok(target > 20, 'distinguishes the target from uniform unweighted endpoints');
    assert.ok(Math.abs(sum/trials - target) < 3, 'sample mean within 3 mm of aperture quadrature');
  }
});

test('real polylines and two-point rays share inclusive segment-vs-ROI classification', () => {
  const panels = [panel('u', 'upper', 0, 20), panel('l', 'lower', 0, -20)];
  const plan = { panels, zones: [zone('at-bend',15,0), zone('central',0,0), zone('above',0,30),
    zone('outside',65,0), zone('excluded',0,0,'exclusion'),zone('duplicate-volume',15,0)], settings };
  const bent = [[0,0,35],[0,0,20],[15,0,0],[0,0,-20],[15,0,0]];
  assert.deepEqual(crossedRegions(plan,bent), ['at-bend','above','duplicate-volume']);
  assert.deepEqual(crossedRegions(plan,bent,'u','l'), ['at-bend','duplicate-volume']);
  assert.deepEqual(crossedRegions(plan,[[5,0,35],[5,0,-30]],'u','l'), ['central']);
  assert.deepEqual(crossedRegions(plan,[[0,0,25],null,[0,0,-25]]), []);
  assert.deepEqual(crossedRegions(plan,[[0,0,0],[0,0,0]],'u','missing'), []);
  assert.deepEqual(crossedRegions(plan,[]), []);
});
