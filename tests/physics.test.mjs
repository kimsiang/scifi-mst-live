import test from 'node:test';
import assert from 'node:assert/strict';
import { estimate, collisions } from '../planner/physics.js';

function panel(id, role, z, fields = {}) {
  return { id, role, x: 0, y: 0, z, w: 500, d: 500, t: 12, yaw: 0, ...fields };
}
function zone(id, kind = 'roi', fields = {}) {
  return { id, kind, x: 0, y: 0, z: 0, w: 500, d: 500, h: 100, ...fields };
}
function plan(panels, zones = []) {
  return { panels, zones, settings: { intensity: 75, efficiency: 0.9, days: 1 } };
}
function close(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance * expected,
    `${label}: expected ${expected} ± ${tolerance * 100}%, got ${actual}`);
}

// Independent deterministic 8-point Gauss–Legendre quadrature on each rectangle axis.
// Used only where H is large enough to resolve the kernel with this fixed-order rule.
function referenceRate(config) {
  const nodes = [-0.9602898565, -0.7966664774, -0.5255324099, -0.1834346425,
                  0.1834346425,  0.5255324099,  0.7966664774,  0.9602898565];
  const weights = [0.1012285363, 0.2223810345, 0.3137066459, 0.3626837834,
                   0.3626837834, 0.3137066459, 0.2223810345, 0.1012285363];
  function abscissae(p) {
    const a = p.yaw * Math.PI / 180;
    return nodes.flatMap((u, i) => nodes.map((v, j) => ({
      x: p.x + (p.w * u * Math.cos(a) - p.d * v * Math.sin(a)) / 2,
      y: p.y + (p.w * u * Math.sin(a) + p.d * v * Math.cos(a)) / 2,
      wt: weights[i] * weights[j] * p.w * p.d / 4,
    })));
  }
  const [a, b] = config.panels;
  const upper = abscissae(a), lower = abscissae(b);
  const h = a.z - b.z;
  let integral = 0;
  for (const u of upper) {
    for (const l of lower) {
      const r2 = h * h + (u.x - l.x) ** 2 + (u.y - l.y) ** 2;
      integral += u.wt * l.wt * h ** 4 / r2 ** 3;
    }
  }
  return config.settings.intensity * config.settings.efficiency ** 2 * integral / 1e6;
}

test('finite rectangular acceptance agrees with independent quadrature within 1%', () => {
  const configs = [
    plan([panel('U', 'upper', 250), panel('L', 'lower', -250)]),
    plan([panel('U', 'upper', 400, { w: 325, yaw: -18 }),
          panel('L', 'lower', -340, { x: 300, y: -90, d: 640, yaw: 31 })]),
    plan([panel('U', 'upper', 700), panel('L', 'lower', -550, { x: 5500 })]),
  ];
  for (const p of configs) close(estimate(p).summedHz, referenceRate(p), 0.01, 'pair rate');
});

test('very close aligned planes approach the hemisphere limit of the smaller panel', () => {
  const p = plan([panel('U', 'upper', 0.02, { d: 250 }), panel('L', 'lower', 0)]);
  const limit = 0.5 * 0.25 * Math.PI / 2 * p.settings.intensity * p.settings.efficiency ** 2;
  const rate = estimate(p).summedHz;
  close(rate, limit, 0.002, 'short separation');
  assert.ok(rate <= limit * (1 + 1e-14));
});

test('far-field point-aperture asymptote includes area and the four powers of direction cosine', () => {
  const p = plan([panel('U', 'upper', 100000), panel('L', 'lower', 0, { x: 75000 })]);
  const distance = 125, cos = 0.8;
  const pointEstimate = p.settings.intensity * p.settings.efficiency ** 2 * 0.25 ** 2 * cos ** 4 / distance ** 2;
  close(estimate(p).summedHz, pointEstimate, 0.0005, 'far-field limit');
});

test('ROI segments are confined between the panels and overlapping ROIs are counted once', () => {
  const p = plan([panel('U', 'upper', 300), panel('L', 'lower', -300)], [
    zone('full'), zone('same'), zone('half', 'roi', { x: 250, w: 500, h: 0.001 }),
    zone('beyond', 'roi', { z: -600 }), zone('excluded', 'exclusion'),
  ]);
  const first = estimate(p).pairs[0];
  assert.equal(first.roiHz, first.hz);
  assert.equal(first.roiRates.full, first.hz);
  assert.equal(first.roiRates.same, first.hz);
  assert.equal(first.roiRates.beyond, 0);
  assert.equal(first.roiRates.excluded, undefined);
  close(first.roiRates.half, first.hz / 2, 0.025, 'symmetric centre-plane ROI');
  p.zones = [zone('one', 'roi', { w: 100 }), zone('two', 'roi', { w: 100 })];
  const partial = estimate(p).pairs[0];
  assert.ok(partial.roiHz > 0 && partial.roiHz < partial.hz);
  assert.equal(partial.roiRates.one, partial.roiRates.two);
  assert.equal(partial.roiHz, partial.roiRates.one);
});

test('pairs require upper-over-lower ordering and are summed as pair coincidences', () => {
  const p = plan([panel('A', 'upper', 300), panel('B', 'upper', 300),
    panel('C', 'lower', -300), panel('D', 'lower', 300)]);
  const result = estimate(p);
  assert.deepEqual(result.pairs.map(row => [row.upperId, row.lowerId]), [['A', 'C'], ['B', 'C']]);
  assert.equal(result.summedHz, 2 * result.pairs[0].hz);
  assert.equal(result.summedRoiHz, 0);
  p.settings.intensity *= 2;
  p.settings.efficiency /= 2;
  assert.equal(estimate(p).summedHz, result.summedHz / 2);
  p.settings.efficiency = 0;
  assert.equal(estimate(p).summedHz, 0);
  assert.deepEqual(estimate(plan([])), { pairs: [], summedHz: 0, summedRoiHz: 0 });
});

test('exclusions account for yaw, vertical clearance, corner separation and boundary contact', () => {
  const p = plan([panel('rotated', 'upper', 0, { w: 400, d: 30, yaw: 45, t: 10 })], [
    zone('contact', 'exclusion', { x: 70, y: 70, z: 10, w: 5, d: 5, h: 10 }),
    zone('clear-z', 'exclusion', { x: 70, y: 70, z: 10.01, w: 5, d: 5, h: 10 }),
    zone('clear-corner', 'exclusion', { x: 125, y: -125, w: 5, d: 5 }),
    zone('target'),
  ]);
  assert.deepEqual(collisions(p), [{ panelId: 'rotated', zoneId: 'contact' }]);
});

test('a uniform site transmission multiplies each pair and all target rates exactly once', () => {
  const p = plan([panel('A', 'upper', 300), panel('B', 'upper', 300, { x: 100 }), panel('C', 'lower', -300)],
    [zone('centre', 'roi', { w: 175 })]);
  const clear = estimate(p);
  assert.ok(clear.summedHz > clear.summedRoiHz && clear.summedRoiHz > 0);
  for (const fraction of [0.5, 0, 1]) {
    p.settings.transmission = fraction;
    const result = estimate(p);
    assert.equal(result.summedHz, clear.summedHz * fraction);
    assert.equal(result.summedRoiHz, clear.summedRoiHz * fraction);
    result.pairs.forEach((pair, i) => {
      assert.equal(pair.hz, clear.pairs[i].hz * fraction);
      assert.equal(pair.roiHz, clear.pairs[i].roiHz * fraction);
      assert.equal(pair.roiRates.centre, clear.pairs[i].roiRates.centre * fraction);
    });
  }
});
