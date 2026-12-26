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
  section('function controlParams(', 'function numericControl('),
  section('function setParam(', 'function applyPreset('),
  '({IMG, setParam, imgReset, imgAdd, addPath, gridSize, showGridBudget})'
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
    primary:false, draft:P,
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

test('the slice lookup table and legend align at all six calibrated colour stops', () => {
  const ramp = {style:{}};
  const cm = runInNewContext(section('const COLOUR_STOPS =', 'function drawSlice(') + '\ncm', {
    $:id => id === 'slice-scale' ? ramp : {style:{}},
    clamp:(value, min, max) => Math.max(min, Math.min(value, max))
  });
  const reference = [
    [0, [6, 20, 42]], [22, [11, 46, 138]], [45, [34, 81, 255]],
    [68, [0, 169, 244]], [86, [230, 240, 250]], [100, [255, 181, 71]]
  ];
  for (const [percent, rgb] of reference) {
    assert.deepEqual(Array.from(cm(percent / 100)), rgb);
    assert.ok(ramp.style.backgroundImage.includes(`rgb(${rgb.join(', ')}) ${percent}%`));
  }
});

test('colour limits handle empty, single, two, constant and dense slices', () => {
  const P = {...DEF};
  const {sliceRange, describeRange, colourPosition} = runInNewContext(
    section('function sliceRange(', 'function drawImages(') +
      '\n({sliceRange, describeRange, colourPosition})', {P}
  );
  const label = values => describeRange(sliceRange(values), values);
  assert.equal(label([]), 'No qualifying bins');
  assert.equal(label([100]), '100 mrad²');
  assert.equal(label([2500,100]), '100–2,500 mrad²');
  assert.equal(label([100,100]), '100 mrad²');
  assert.equal(colourPosition(100,sliceRange([100])),0.5);
  const joint = sliceRange([0,100,200,400]);
  assert.equal(colourPosition(200,joint),0.5);
  assert.equal(label(Array.from({length:200},(_,i)=>i)), '4–198 mrad²');
  P.logScale = 1;
  for (const [est, unit] of [['mean','mrad²'],['count','PoCA/voxel'],['path','mrad²/cm']]) {
    P.est = est;
    assert.equal(label([1,2]),'10–100 ' + unit);
  }
});

test('pooled thresholds and displayed thickness follow the actual slice extent', () => {
  const IMG = {nx:1,ny:1,nz:3,v:20,cnt:[2,2,2],sum:[200,200,200],len:[1,1,1]};
  const P = {...DEF, minCnt:5, slab:3};
  const centre = {value:1};
  const {score, sliceScores} = runInNewContext(
    section('function scoreSC(', 'const COLOUR_STOPS =') +
      '\n({score, sliceScores})', {IMG, P, $:() => centre}
  );
  assert.ok([0,1,2].every(i=>Number.isNaN(score(i))));
  const full = sliceScores('xy');
  assert.equal(full.depth*IMG.v,60);
  assert.equal(full.scores[0],100);
  for (const edge of [0,2]) {
    centre.value = edge;
    const clipped = sliceScores('xy');
    assert.equal(clipped.depth*IMG.v,40);
    assert.equal(clipped.values.length,0);
  }
});

function imageProbe(est) {
  const P = {...DEF, est, minCnt:1, slab:1};
  const G = SIM.build(P);
  const fields = {};
  const probe = runInNewContext([
    section('const CAP =', 'const COLOUR_STOPS ='),
    section('function inPts(', 'function ptsColor('),
    '({IMG, ST, account, imgReset, score, inPts, sliceScores, stGrow, imgAdd})'
  ].join('\n'), {
    P, G, performance, clearTimeout, $:id => fields[id] ??= {},
    clamp:(v,low,high) => Math.max(low,Math.min(high,v)),
    syncVoxelControl(){}, scheduleFrame(){}, ptsAdd(){}
  });
  probe.imgReset();
  return {...probe, P, G, fields};
}

test('cloud and image share the half-open faces of rounded grids on all axes', () => {
  const {P, IMG, ST, stGrow, imgReset, inPts, imgAdd} = imageProbe('count');
  stGrow(1);
  ST.th[0] = 10;
  // A 500 × 500 × 350 mm request rounds outwards in z at 20 mm,
  // and inwards in z but outwards in x and y at 23 mm.
  for (const [voxel, xy, z] of [[20, 250, 180], [23, 253, 172.5]]) {
    P.vox = voxel;
    imgReset();
    for (const [axis, half] of [['px', xy], ['py', xy], ['pz', z]]) {
      for (const [position, inside] of [
        [-half-0.01, false], [-half, true], [half-0.01, true], [half, false]
      ]) {
        ST[axis][0] = position;
        const before = IMG.n;
        imgAdd(0);
        assert.equal(IMG.n - before, Number(inside));
        assert.equal(inPts(0), inside);
      }
      ST[axis][0] = 0;
    }
    assert.equal(IMG.cnt.reduce((sum, count) => sum + count), 6);
  }
});

test('seed 3011 appears in the cloud and both slices only while its edge voxel is included', () => {
  const {P, G, fields, IMG, account, inPts, sliceScores, imgReset} = imageProbe('count');
  const event = SIM.withSeed(3011, () => SIM.simulate(G, true));
  assert.ok(event.poca.z > G.imgR.hz && event.poca.z < 180);
  account(event);
  assert.equal(inPts(0), true);
  assert.equal(IMG.n, 1);
  fields.zSl.value = IMG.nz - 1;
  fields.ySl.value = Math.floor((event.poca.y - IMG.y0) / IMG.v);
  for (const mode of ['xy', 'xz']) assert.deepEqual(Array.from(sliceScores(mode).values), [1]);

  P.vox = 10;
  imgReset();
  assert.equal(inPts(0), false);
  assert.equal(IMG.n, 0);
  P.ptsIn = 0;
  assert.equal(inPts(0), true);
  P.thMin = 20;
  assert.equal(inPts(0), false);
});

test('path scoring recovers the short oblique chord in occupied voxel 4111', () => {
  const probe = imageProbe('path');
  const {G} = probe;
  probe.account(SIM.withSeed(175, () => SIM.simulate(G, true)));
  const k = 4111;
  assert.equal(probe.IMG.cnt[k], 1);
  // Independent segment/box clipping gives 3.59824 + 7.11919 mm.
  assert.ok(Math.abs(probe.IMG.len[k] - 10.71742764) < 0.00002);
  assert.ok(Math.abs(probe.score(k) - 2332.64929) < 0.005);
});

test('voxel lengths conserve the clipped track including face, corner and reverse crossings', () => {
  const {IMG, addPath} = fixture();
  Object.assign(IMG, {x0:-2, y0:-2, z0:-2, nx:4, ny:4, nz:4, v:1, len:new Float64Array(64)});
  for (const [ax,bx,ay,by] of [
    [0,0,0,0], [-2,0,1,0], [2,0,1,0], [0,1,0,1], [0,-1,0,-1], [0,1,0,-1],
    [3,-1.2,-0.2,0.7], [1.8,7,0.1,-5], [5,0.25,-3,1]
  ]) {
    IMG.len.fill(0);
    addPath(ax,bx,ay,by,-2,-0.013);
    addPath(ax,bx,ay,by,-0.013,2);
    let expected = 0;
    for (let k = 0; k < 64; k++) {
      let low = Math.floor(k / 16) - 2;
      let high = low + 1;
      for (const [a,b,start] of [[ax,bx,k % 4 - 2],[ay,by,Math.floor(k / 4) % 4 - 2]]) {
        if (b === 0) {
          if (a < start || a >= start + 1) high = low;
          continue;
        }
        const faces = [(start - a) / b, (start + 1 - a) / b];
        low = Math.max(low,Math.min(...faces));
        high = Math.min(high,Math.max(...faces));
      }
      const chord = Math.max(0,high-low) * Math.hypot(1,bx,by);
      assert.ok(Math.abs(IMG.len[k] - chord) < 1e-10);
      expected += chord;
    }
    assert.ok(Math.abs(IMG.len.reduce((sum,n) => sum + n,0) - expected) < 1e-10);
  }
});
