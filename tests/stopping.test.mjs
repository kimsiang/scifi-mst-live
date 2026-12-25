import test from 'node:test';
import assert from 'node:assert/strict';
import { DEF, SIM } from '../planner/instrument-core.js';
import { crossedRegions } from '../planner/event-geometry.js';

const mass = 105.658;
const cutoff = mass + 2;

function close(value, expected) {
  assert.ok(Math.abs(value - expected) < 1e-9, `${value} ≠ ${expected}`);
}

function trial(seed, step = 5) {
  const geometry = SIM.build({...DEF, step});
  const run = display => SIM.withSeed(seed, () => SIM.simulate(geometry, display));
  const event = run(true);
  assert.deepEqual(run(false), {...event, path:null});
  return event;
}

function pathLength(path) {
  const entry = path.findIndex(point => Math.abs(point[2] - DEF.objZ / 2) < 1e-9);
  assert.ok(entry >= 0);
  let length = 0;
  for (let i = entry + 1; i < path.length; i++) {
    length += Math.hypot(...path[i].map((v, axis) => v - path[i - 1][axis]));
  }
  return length;
}

test('the last steel step ends at the kinetic cutoff with consistent momentum and material length', () => {
  for (const [seed, concrete, priorSteel] of [[369, 220, 0], [2478509268, 185, 10]]) {
    const event = trial(seed);
    assert.equal(event.why, 'stopped in slab');
    assert.ok(!event.trig);
    close(event.E0 - event.dE, cutoff);
    close(event.pOut, Math.sqrt(cutoff ** 2 - mass ** 2));
    const steel = (event.E0 - cutoff - 0.43 * concrete) / 1.26;
    assert.ok(steel > priorSteel && steel < priorSteel + 5);
    close(event.len[0], concrete);
    close(event.len[1], steel);
    assert.equal(event.len[2], 0);
    close(pathLength(event.path), concrete + steel);
  }
});

test('the range in concrete agrees for coarse and fine steps', () => {
  for (const step of [5, 2, 0.5]) {
    const event = trial(120, step);
    assert.equal(event.why, 'stopped in slab');
    const range = (event.E0 - cutoff) / 0.43;
    close(event.len[0], range);
    close(pathLength(event.path), range);
  }
});

test('the final segment reaches the region at −81.5 mm and stops before −83 mm', () => {
  const {path} = trial(369);
  const box = {kind:'roi', x:250, y:0, w:50, d:50, h:50};
  const zones = [{...box, id:'last', z:-106.5}, {...box, id:'beyond', z:-108}];
  assert.deepEqual(crossedRegions({zones}, path.slice(0, -1)), []);
  assert.deepEqual(crossedRegions({zones}, path), ['last']);
});

test('a slab face before the predicted stop leaves a muon above the cutoff', () => {
  const event = trial(3702);
  const exit = event.path.findIndex(point => Math.abs(point[2] + DEF.objZ / 2) < 1e-9);
  assert.ok(exit > 0 && exit < event.path.length - 1);
  assert.notEqual(event.why, 'stopped in slab');
  assert.ok(event.E0 - event.dE > cutoff);
  close(pathLength(event.path.slice(0, exit + 1)), event.len[0]);
  close(event.dE, 0.43 * event.len[0]);
  close(Math.hypot(event.pOut, mass), event.E0 - event.dE);
});
