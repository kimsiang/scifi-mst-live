import test from 'node:test';
import assert from 'node:assert/strict';
import { DEF, SIM } from '../planner/instrument-core.js';

const narrow = {...DEF, detX:300, detY:300, gap:600, lever:50, objZ:800, step:5};
const ganged = {...DEF, lpsl:2, gang:4, pitch:1, shape:'square', noise:0};

test('scattering back inside the lower arm reconstructs identically in batch and display', () => {
  for (const [setup, seed] of [[DEF, 864], [narrow, 7783]]) {
    const geometry = SIM.build(setup);
    const display = SIM.withSeed(seed, () => SIM.simulate(geometry, true));
    const batch = SIM.withSeed(seed, () => SIM.simulate(geometry, false));
    assert.ok(display.ok && display.th > 100);
    assert.ok(display.poca && display.poca.dca < setup.dcaMax);
    assert.equal(display.dca, display.poca.dca);
    assert.deepEqual(batch, {...display, path:null});
  }
});

test('misses advance the same random stream in both transport modes', () => {
  const geometry = SIM.build(DEF);
  function sample(display) {
    return SIM.withSeed(20261001, () => Array.from({length:32}, () => {
      const {ok, trig, why, E0, fit, th, poca} = SIM.simulate(geometry, display);
      return {ok, trig, why, E0, fit, th, poca};
    }));
  }
  const display = sample(true);
  assert.ok(display.some(event => !event.ok));
  assert.ok(display.some(event => event.ok));
  assert.deepEqual(sample(false), display);
});

test('parallel fits retain their angle and perpendicular line distance without a PoCA', () => {
  // Independent least-squares reference distances in mm, including an oblique
  // pair whose midplane intercepts are 4.876 mm apart.
  for (const [setup, seed, distance] of [[DEF, 1726, 0.5150875644], [ganged, 30, 4.7769940476]]) {
    const geometry = SIM.build(setup);
    for (const display of [true, false]) {
      const event = SIM.withSeed(seed, () => SIM.simulate(geometry, display));
      assert.ok(event.ok && event.trig);
      assert.equal(event.fit.length, 2);
      assert.ok(Math.abs(event.th) < 1e-9);
      assert.ok(Math.abs(event.dca - distance) < 1e-8);
      assert.equal(event.poca, null);
    }
  }
});
