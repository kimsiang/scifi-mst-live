// Release acceptance check. Run with node tests/verify-transport.mjs.
import assert from 'node:assert/strict';
import { DEF, SIM } from '../planner/instrument-core.js';

const cases = [
  ['Baseline', 100000, {}],
  ['Narrow', 100000, {detX:300, detY:300, gap:600, lever:50, objZ:800, step:5}],
  ['Ganged', 30000, {lpsl:2, gang:4, pitch:1, shape:'square', noise:0}]
];

for (const [name, trials, parameters] of cases) {
  const geometry = SIM.build({...DEF, ...parameters});
  let tracks = 0;
  let unlocalised = 0;
  for (let seed = 1; seed <= trials; seed++) {
    SIM.seed(seed);
    const display = SIM.simulate(geometry, true);
    SIM.seed(seed);
    const batch = SIM.simulate(geometry, false);
    // The display records the simulated path for drawing. All other values
    // must agree, including the rejection reason and the fitted coordinates.
    assert.deepEqual(batch, {...display, path:null}, name + ' seed ' + seed);
    if (!display.ok) continue;
    tracks++;
    assert.ok(Number.isFinite(display.dca) && display.dca >= 0);
    assert.ok(Number.isFinite(display.th));
    if (!display.poca) unlocalised++;
  }
  console.log({name, trials, tracks, unlocalised});
}
