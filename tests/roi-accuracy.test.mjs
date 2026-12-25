import test from 'node:test';
import assert from 'node:assert/strict';
import { estimate } from '../planner/physics.js';

function cube(id, x, y, overrides = {}) {
  return {id, kind: 'roi', x, y, z: 0, w: 50, d: 50, h: 50, ...overrides};
}

function survey(zones) {
  const arm = {x: 0, y: 0, w: 500, d: 500, yaw: 0};
  return {
    panels: [{...arm, id: 'U', role: 'upper', z: 377},
             {...arm, id: 'L', role: 'lower', z: -377}],
    zones,
    settings: {intensity: 70, transmission: 1, efficiency: 1}
  };
}

test('all four reflected 50 mm corner cubes agree with independent endpoint integration', () => {
  const corners = [cube('NE', 225, 225), cube('NW', -225, 225),
                   cube('SE', 225, -225), cube('SW', -225, -225)];
  // Reference: 8 scrambled Sobol replicates of 2^19 endpoint pairs in
  // [250 - 50*754/352, 250]^2 on each panel. Integrate H^4 / |r|^6 over hits.
  const referencePerDay = 297.835332;
  const {pairs: [pair], summedRoiHz} = estimate(survey(corners));
  for (const {id} of corners) {
    const hz = pair.roiRates[id];
    assert.ok(Math.abs(hz * 86400 / referencePerDay - 1) < 0.01);
    assert.ok(Math.abs(hz - pair.roiRates.NE) < 1e-12);
    assert.ok(pair.roiErrorsHz[id] > 0 && pair.roiErrorsHz[id] <= 0.01 * hz);
  }
  assert.ok(Math.abs(summedRoiHz - 4 * pair.roiRates.NE) < 1e-12);
  assert.equal(pair.hz, estimate(survey([])).summedHz);
  assert.deepEqual(estimate(survey(corners)).pairs[0], pair);
});

test('an unresolved, slender target is distinct from a geometrically unreachable ROI', () => {
  const plan = survey([cube('sliver', 225, 225, {w: 0.01, d: 0.01, h: 700}),
                       cube('outside', 900, 0), cube('valid', 0, 0)]);
  const result = estimate(plan);
  const [pair] = result.pairs;
  assert.equal(pair.roiRates.sliver, null);
  assert.equal(pair.roiErrorsHz.sliver, null);
  assert.equal(pair.roiRates.outside, 0);
  assert.equal(pair.roiErrorsHz.outside, 0);
  assert.ok(pair.roiRates.valid > 0);
  assert.equal(pair.roiHz, null);
  assert.equal(result.summedRoiHz, null);
  plan.settings.transmission = 0;
  assert.equal(estimate(plan).summedRoiHz, 0);
  plan.settings.transmission = 1;
  plan.zones.push(cube('all', 0, 0, {w: 500, d: 500}));
  assert.equal(estimate(plan).summedRoiHz, pair.hz);
});

test('a rotated aperture rules out the corner cube without suppressing a valid union', () => {
  const plan = survey([cube('centre', 0, 0)]);
  for (const arm of plan.panels) arm.yaw = 45;
  const centre = estimate(plan).summedRoiHz;
  assert.ok(centre > 0);
  // Both apertures require x + y <= 250 sqrt(2) mm, but this cube needs >= 400 mm.
  plan.zones.push(cube('corner', 225, 225));
  const {pairs: [pair], summedRoiHz} = estimate(plan);
  assert.equal(pair.roiRates.corner, 0);
  assert.equal(pair.roiErrorsHz.corner, 0);
  assert.equal(pair.roiRates.centre, centre);
  assert.equal(pair.roiHz, centre);
  assert.equal(summedRoiHz, centre);
});

test('a rotated edge rules out a target only over its own height interval', () => {
  const plan = survey([cube('top', 225, 225, {z: 300}), cube('bottom', 225, 225, {z: -300})]);
  plan.panels[0].yaw = 45;
  const [pair] = estimate(plan).pairs;
  assert.equal(pair.roiRates.top, 0);
  assert.ok(pair.roiRates.bottom > 0);
  assert.equal(pair.roiHz, pair.roiRates.bottom);
});

test('renamed duplicates and overlaps preserve physical union bounds', () => {
  const plan = survey([cube('a', 200, 200), cube('b', 210, 210)]);
  const first = estimate(plan).pairs[0];
  assert.ok(first.roiHz > Math.max(first.roiRates.a, first.roiRates.b));
  assert.ok(first.roiHz < first.roiRates.a + first.roiRates.b);
  plan.zones.push(cube('copy', 200, 200));
  const second = estimate(plan).pairs[0];
  assert.equal(second.roiRates.copy, first.roiRates.a);
  assert.equal(second.roiHz, first.roiHz);
  plan.zones[0].id = 'renamed';
  const reloaded = estimate(plan).pairs[0];
  assert.equal(reloaded.roiRates.renamed, first.roiRates.a);
  assert.equal(reloaded.roiErrorsHz.renamed, first.roiErrorsHz.a);
});
