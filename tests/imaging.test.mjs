import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DEF, SIM } from '../planner/instrument-core.js';

// Exercise the instrument's inline module without a WebGL or browser dependency.
const instrument = readFileSync(new URL('../instrument.html', import.meta.url), 'utf8');
function section(start, stop) {
  const first = instrument.indexOf(start);
  const last = instrument.indexOf(stop, first);
  assert.ok(first >= 0 && last > first);
  return instrument.slice(first, last);
}
const controller = [
  'const {P, ST, G, performance, Math} = fixture;',
  section('const IMG =', 'function scoreSC('),
  section('function syncVoxelControl(', 'function renderBudget('),
  section('function setParam(', 'function applyPreset('),
  '({IMG, setParam, imgReset, imgAdd, gridSize, showGridBudget})'
].join('\n');

function fixture(tracks = 0) {
  const fields = {};
  const tasks = new Set();
  const P = {...DEF};
  const G = SIM.build(P);
  const zero = new Float32Array(tracks + 1);
  const ST = {n:tracks, th: new Float32Array(tracks + 1).fill(3), px:zero, py:zero, pz:zero, dca:zero};
  let now = 0;
  const scope = {
    fixture:{P, G, ST, Math, performance:{now:()=> now += 2}},
    KIND:{vox:'img', thMin:'img', pitch:'geo', fibD:'geo'},
    $:id => fields[id] ??= {},
    nf:(value, decimals=0) => value.toFixed(decimals),
    ptsRebuild(){}, scheduleFrame(){}, reportSetupChange(){}, acceptSlabChange:()=>true,
    geoTimer:0, geometryPending:false, vox3dDirty:false,
    setTimeout(callback) { tasks.add(callback); return callback; },
    clearTimeout(callback) { tasks.delete(callback); }
  };
  function finish() {
    for (const callback of tasks) {
      tasks.delete(callback);
      callback();
    }
  }
  return {...runInNewContext(controller, scope), scope, fields, P, ST, G, finish};
}

test('slider previews keep the applied grid intact and release re-bins all stored tracks', () => {
  for (const n of [199999, 200000, 400000]) {
    const {setParam, P, ST, IMG, finish, imgAdd} = fixture(n);
    setParam('vox', 10, true);
    assert.equal(P.vox, 20);
    setParam('vox', 10);
    assert.equal(P.vox, 10);
    assert.equal(IMG.v, 10);
    assert.ok(IMG.n < n);
    // An event received during redraw goes into the new volume exactly once.
    imgAdd(ST.n++);
    finish();
    assert.equal(IMG.n, n+1);
    assert.equal(IMG.cnt.reduce((a,b)=>a+b), n+1);
    assert.equal(IMG.sum.reduce((a,b)=>a+b), 9*(n+1));
  }
});

test('new cuts and geometry resets cancel unfinished reconstruction work', () => {
  const {setParam, ST, IMG, finish, imgReset} = fixture(5000);
  setParam('vox', 10);
  setParam('thMin', 4);
  finish();
  assert.equal(IMG.n, 0);
  setParam('thMin', 0);
  ST.n = 0;
  imgReset();
  finish();
  assert.equal(IMG.n, 0);
});

test('largest supported geometry previews its over-budget grid and applies the smallest fitting voxel', () => {
  const {G, P, IMG, fields, gridSize, showGridBudget, setParam} = fixture();
  G.imgR = SIM.build({...P,detX:1200,detY:1200,objX:1200,objY:1200,objZ:800,gap:120}).imgR;
  showGridBudget(2, true);
  assert.match(fields['grid-budget'].textContent, /Uses 7 mm/);
  assert.equal(gridSize(G.imgR, 2).bytes, 2649600000);
  setParam('vox', 2);
  assert.equal(IMG.v, 7);
  assert.equal(P.vox, 7);
  assert.equal(fields.p_vox.value, 7);
  assert.equal(fields.n_vox.value, 7);
  assert.ok(IMG.buffer.byteLength <= 64 * 1024 ** 2);
  assert.ok(gridSize(G.imgR, 6).bytes > 64 * 1024 ** 2);
});

test('an allocation failure leaves the last reconstruction and its applied size intact', () => {
  const {scope, P, IMG, imgReset, setParam, fields} = fixture(3);
  imgReset();
  const previous = IMG.buffer;
  runInNewContext('ArrayBuffer = function(){throw new RangeError("Test quota");}', scope);
  setParam('vox', 10);
  assert.equal(IMG.buffer, previous);
  assert.equal(IMG.n, 3);
  assert.equal(P.vox, 20);
  assert.equal(fields.p_vox.value, 20);
  assert.equal(fields.n_vox.value, 20);
  assert.match(fields['grid-status'].textContent, /Insufficient memory/);
});

test('fibre pitch slider and numeric field follow the clamped value and dynamic minimum', () => {
  const {setParam, P, fields} = fixture();
  setParam('pitch', 0.25, true);
  assert.equal(P.pitch, 1);
  assert.equal(fields.p_pitch.value, 1);
  assert.equal(fields.n_pitch.value, 1);
  setParam('fibD', 1.75, true);
  assert.equal(P.pitch, 1.75);
  assert.equal(fields.p_pitch.min, 1.75);
  assert.equal(fields.p_pitch.value, 1.75);
  assert.equal(fields.n_pitch.min, 1.75);
  assert.equal(fields.n_pitch.value, 1.75);
  setParam('fibD', 0.5, true);
  assert.equal(fields.p_pitch.min, 0.5);
  assert.equal(fields.n_pitch.min, 0.5);
  assert.equal(fields.n_pitch.value, 1.75);
  assert.equal(P.pitch, 1.75);
});

test('direction-only fits contribute to tracking and stay out of the voxel and point buffers', () => {
  const G = SIM.build(DEF);
  const tracker = runInNewContext(
    section('const CAP =', '/* ---------------- scattering-density image') +
      '\n({S, ST, account, resetStats})',
    {P:DEF, G, IMG:{dirty:false}, clamp:(x,lo,hi)=>Math.max(lo,Math.min(hi,x))}
  );
  tracker.account(SIM.withSeed(1726, () => SIM.simulate(G, false)));
  assert.equal(tracker.S.acc, 1);
  assert.equal(tracker.S.directionOnly, 1);
  assert.equal(tracker.ST.n, 0);
  tracker.resetStats();
  assert.equal(tracker.S.directionOnly, 0);
});
