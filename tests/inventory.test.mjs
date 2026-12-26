import test from 'node:test';
import assert from 'node:assert/strict';
import { DEF, SIM } from '../planner/instrument-core.js';

function inventory(detX, pitch = 1.1) {
  return SIM.build({ ...DEF, detX, detY: 310, pitch });
}

test('a row at an exact pitch boundary is included in the readout budget', () => {
  const { inv } = inventory(220);
  assert.equal(inv.nf, 3848);
  assert.equal(inv.ch, 962);
  assert.equal(inv.boards, 16);
  assert.equal(inventory(1100).inv.boards, 41);
});

test('fibre counts floor the physical span on each axis, including imported dimensions', () => {
  for (const [span, expected] of [[210, 190], [219.999999, 199], [220, 200], [220.001, 200], [330, 300], [1100, 1000]]) {
    for (const row of inventory(span).layers) {
      assert.equal(row.n, row.proj === 0 ? expected : 281, `span ${span}, layer ${row.id}`);
    }
  }
  assert.equal(inventory(220, 1.1000001).layers[0].n, 199);
  assert.equal(inventory(220, 1.0999999).layers[0].n, 200);
});
