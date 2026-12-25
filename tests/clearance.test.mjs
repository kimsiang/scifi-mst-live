import test from 'node:test';
import assert from 'node:assert/strict';
import { clearanceEnvelope, placeNewPanel } from '../planner/clearance.js';
import { collisions, estimate } from '../planner/physics.js';
import { defaultPlan, LIMITS, validatePlan } from '../planner/model.js';

function exclusion(id, z, fields = {}) {
  return {id, name: id, kind: 'exclusion', x: 0, y: 0, z, w: 100, d: 100, h: 10, ...fields};
}

test('both SciFi stacks cover the outer superlayers and include boundary contacts', () => {
  const plan = defaultPlan();
  const ranges = plan.panels.map(p => {
    const box = clearanceEnvelope(p, plan);
    return [box.z - box.t / 2, box.z + box.t / 2];
  });
  assert.deepEqual(ranges, [[225, 529], [-529, -225]]);
  plan.zones = [exclusion('outer', 527), exclusion('touch', -534), exclusion('clear', 534.001)];
  assert.deepEqual(collisions(plan), [
    {panelId: 'upper-arm', zoneId: 'outer'}, {panelId: 'lower-arm', zoneId: 'touch'}
  ]);
});

test('service margins persist and expand all faces without changing pair acceptance', () => {
  const plan = defaultPlan();
  const baseline = estimate(plan).summedHz;
  plan.zones = [exclusion('cables', 542, {x: 309, y: 309})];
  assert.deepEqual(collisions(plan), []);
  plan.panels[0].margin = 10;
  const saved = validatePlan(JSON.parse(JSON.stringify(plan)));
  const envelope = clearanceEnvelope(saved.panels[0], saved);
  assert.deepEqual([envelope.w, envelope.d, envelope.t], [520, 520, 324]);
  assert.deepEqual(collisions(saved), [{panelId: 'upper-arm', zoneId: 'cables'}]);
  assert.equal(estimate(saved).summedHz, baseline);
  assert.equal(saved.panels[0].t, 4);
});

test('yawed panel pairs use both sets of local axes and flag each pair once', () => {
  const a = {id: 'A', x: 0, y: 0, z: 10, yaw: 0, w: 10, d: 10, t: 10};
  const b = {...a, id: 'B', x: 10, y: -10, z: 20, w: 200, yaw: 45};
  const plan = {panels: [a, b], zones: []};
  // The world-aligned footprints overlap, but B misses A on its short axis.
  assert.deepEqual(collisions(plan), []);
  plan.panels.reverse();
  assert.deepEqual(collisions(plan), []);
  b.y = -5;
  assert.deepEqual(collisions(plan), [{panelId: 'B', otherPanelId: 'A'}]);
  b.z += 0.01;
  assert.deepEqual(collisions(plan), []);
});

test('new panels and copies avoid existing hardware and exclusion boxes', () => {
  const plan = defaultPlan();
  const source = plan.panels[0];
  for (const id of ['add1', 'add2']) {
    const candidate = placeNewPanel({...source, id}, plan, LIMITS.coordinate);
    assert.equal(candidate.z, source.z);
    plan.panels.push(candidate);
    assert.deepEqual(collisions(plan), []);
  }
  assert.notEqual(plan.panels[2].x, plan.panels[3].x);
  const rotated = {...source, id: 'copy', yaw: 37, margin: 30};
  const copy = placeNewPanel(rotated, plan, LIMITS.coordinate);
  assert.equal(copy.yaw, 37);
  assert.equal(copy.margin, 30);
  assert.deepEqual(collisions({...plan, panels: [...plan.panels, copy]}), []);
  assert.equal(placeNewPanel(rotated, plan, 1), null);
});
