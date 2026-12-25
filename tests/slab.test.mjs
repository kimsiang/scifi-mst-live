import test from 'node:test';
import assert from 'node:assert/strict';
import { DEF, SIM, slabGeometryError } from '../planner/instrument-core.js';
import { inspectInstrument } from '../planner/instrument-events.js';
import { physicalParameters } from '../planner/instrument-parameters.js';
import { defaultPlan, fromLiveGeometry, overlayInstrumentSetup, validatePlan } from '../planner/model.js';

const thin = {...DEF, objZ:80, barD:40, cover:35};

test('impossible cover and reinforcement are rejected before transport or applying a setup', () => {
  const setup = {...thin, parameters:thin, upperZ:292, lowerZ:-292, panelThickness:4};
  const reason = /at least 230 mm/;
  assert.throws(() => SIM.build(thin), reason);
  assert.throws(() => physicalParameters(thin, {live:true}), reason);
  assert.throws(() => fromLiveGeometry(setup), reason);
  const plan = defaultPlan();
  assert.throws(() => overlayInstrumentSetup(plan, 'upper-arm', 'lower-arm', setup), reason);
  assert.equal(plan.parts[0].h, 250);
});

test('legacy slab metadata can round-trip but cannot drive an inconsistent fibre event', () => {
  const plan = defaultPlan();
  delete plan.instrument.corrosion;
  plan.parts[0].h = thin.objZ;
  Object.assign(plan.instrument.parameters, {objZ:thin.objZ, barD:thin.barD});
  const reopened = validatePlan(JSON.parse(JSON.stringify(plan)));
  assert.deepEqual(reopened, plan);
  const inspection = inspectInstrument(reopened, 'upper-arm', 'lower-arm');
  assert.equal(inspection.supported, false);
  assert.match(inspection.reason, /at least 230 mm/);
});

test('the preset slabs and boundary mat counts preserve cover and steel in transport', () => {
  for (const options of [
    {}, {voidOn:0, corrOn:0}, {objZ:400, barD:25, barS:120, cover:50, voidZ:0},
    {...thin, objZ:230}, {...thin, meshBot:0, objZ:150}, {...thin, meshTop:0, objZ:150},
    {...thin, meshTop:0, meshBot:0, corrOn:0}
  ]) {
    const p = {...DEF, ...options};
    assert.equal(slabGeometryError(p), '');
    const geometry = SIM.build(p);
    assert.equal(new Set(geometry.bars.map(b => b.mesh)).size, p.meshTop + p.meshBot);
    for (const bar of geometry.bars) {
      assert.ok(Math.abs(bar.z) + bar.r <= p.objZ / 2 - p.cover);
      const [x, y] = bar.ax === 0 ? [0, bar.a] : [bar.a, 0];
      assert.equal(SIM.matAt(geometry, x, y, bar.z), 2);
    }
  }
});

test('legacy geometry handoff rejects bars outside the slab in each orientation', () => {
  const geometry = {...DEF, upperZ:377, lowerZ:-377, panelThickness:4};
  for (const patch of [{z:120}, {a:396}, {ax:1, a:-496}]) {
    const bars = [{mesh:1, ax:0, r:8, a:0, z:50, ...patch}];
    assert.throws(() => fromLiveGeometry({...geometry, bars}), /outside the concrete slab/);
  }
});
