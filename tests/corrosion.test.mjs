import test from 'node:test';
import assert from 'node:assert/strict';
import { DEF, SIM, corrosionSetup } from '../planner/instrument-core.js';
import { defaultPlan, fromLiveGeometry, instrumentCompatibility, overlayInstrumentSetup, validatePlan } from '../planner/model.js';
import { reviewSummary } from '../planner/drawing.js';
import { issueFor, reviewedIssue, reviewMatches } from '../planner/storage.js';

function setup(parameters) {
  return {...parameters, parameters, upperZ:377, lowerZ:-377, panelThickness:4};
}

function summary(plan) {
  return reviewSummary({...plan, issue:issueFor()}, {scales:[10, 10]});
}

test('section loss affects only the bottom longitudinal bar, even with just one mat', () => {
  for (const meshTop of [0, 1]) {
    const parameters = {...DEF, meshTop, corrLoss:100};
    const active = SIM.build(parameters);
    assert.deepEqual([active.corr.mesh, active.corr.ax, active.corr.a, active.corr.z], [-1, 0, -150, -82]);
    assert.equal(SIM.matAt(active, 110, -150, -82), 1);
    assert.equal(SIM.matAt(active, 10, -150, -82), 2);
    assert.equal(SIM.matAt(active, 110, -150, 82), meshTop ? 2 : 1);

    const suspended = SIM.build({...parameters, meshBot:0});
    assert.equal(suspended.corr, null);
    assert.deepEqual(suspended.bars, active.bars.filter(bar => bar.mesh === 1));
    assert.equal(SIM.matAt(suspended, 110, -150, 82), meshTop ? 2 : 1);
    assert.equal(suspended.P.corrOn, 1);
    assert.deepEqual(SIM.build({...suspended.P, meshBot:1}).corr, active.corr);
  }
});

test('saved settings suspend and restore the same damage without changing the upper mesh', () => {
  const original = defaultPlan();
  const parameters = {...original.instrument.parameters, meshBot:0, corrY:130, corrX:90, corrLoss:75};
  const edited = overlayInstrumentSetup(original, 'upper-arm', 'lower-arm', setup(parameters));
  const reopened = validatePlan(JSON.parse(JSON.stringify(edited)));
  assert.equal(instrumentCompatibility(reopened).ok, true);
  assert.deepEqual(reopened.instrument.parameters, parameters);
  assert.deepEqual(reopened.instrument.corrosion, {mesh:'bottom', state:'suspended', z:null});
  assert.deepEqual(reopened.parts.filter(p => p.material === 'Steel'), [original.parts.find(p => p.id === 'upper-mat')]);
  assert.match(summary(reopened), /Rebar corrosion · Suspended · bottom mesh off/);

  const enabled = {...reopened.instrument.parameters, meshBot:1};
  const restored = overlayInstrumentSetup(reopened, 'upper-arm', 'lower-arm', setup(enabled));
  assert.deepEqual(restored.instrument.corrosion, {mesh:'bottom', state:'active', z:-82});
  const bar = SIM.build(restored.instrument.parameters).corr;
  assert.deepEqual([bar.corr.c, bar.a, bar.z, bar.corr.r], [90, 150, -82, 4]);
  assert.deepEqual(restored.parts, fromLiveGeometry(setup(enabled)).parts);
  assert.match(summary(restored), /Bottom mesh · slab-local z = -82 mm/);
});

test('review and saved target use actual bar elevation, including half millimetres', () => {
  const parameters = {...DEF, barD:25, cover:50, objZ:400};
  const plan = fromLiveGeometry(setup(parameters));
  plan.instrument.corrosion = {mesh:'top', state:'active', z:137.5};
  const reopened = validatePlan(plan);
  assert.equal(reopened.instrument.corrosion.mesh, 'bottom');
  assert.equal(reopened.instrument.corrosion.z, SIM.build(parameters).corr.z);
  assert.match(summary(reopened), /Bottom mesh · slab-local z = -137.5 mm/);
  assert.deepEqual(corrosionSetup({...parameters, meshBot:0, corrOn:0}), {mesh:'bottom', state:'off', z:null});
});

test('older reviewed surveys keep their digest and receive the annotation on the next setup edit', async () => {
  const legacy = defaultPlan();
  delete legacy.instrument.corrosion;
  legacy.issue = await reviewedIssue({...legacy, issue:issueFor()});
  const reopened = validatePlan(JSON.parse(JSON.stringify(legacy)));
  assert.equal(await reviewMatches(reopened), true);
  assert.equal('corrosion' in reopened.instrument, false);
  const updated = overlayInstrumentSetup(reopened, 'upper-arm', 'lower-arm', setup({...DEF, meshBot:0}));
  assert.equal(updated.instrument.corrosion.state, 'suspended');
});
