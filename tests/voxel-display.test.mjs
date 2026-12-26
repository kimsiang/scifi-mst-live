import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../instrument.html', import.meta.url), 'utf8');
function section(start, stop) {
  const first = html.indexOf(start);
  const last = html.indexOf(stop, first);
  assert.ok(first >= 0 && last > first);
  return html.slice(first, last);
}

// Record the same per-instance positions the detector passes to Three.js.
function fixture(nx, ny, nz) {
  const P = {est:'count', minCnt:1, voxThr:90, logScale:0};
  const fields = {sh_vox:{checked:true}, 'voxel-status':{}};
  const positions = [];
  const voxMesh = {
    instanceColor:{}, instanceMatrix:{},
    setMatrixAt(index, matrix) { positions[index] = matrix.point; },
    setColorAt() {}
  };
  const {IMG, vox3d} = runInNewContext([
    section('const IMG =', 'function sliceScores('),
    section('function vox3d()', '/* current event'),
    '({IMG, vox3d})'
  ].join('\n'), {
    P, voxMesh, ready3d:true, vox3dDirty:true, $:id => fields[id],
    THREE:{
      Matrix4:class { makeScale() {} setPosition(point) { this.point = point; } },
      Color:class { setRGB() {} }
    },
    V3:(x,y,z) => [x,y,z], clamp:(v,lo,hi) => Math.max(lo, Math.min(hi,v)), cm:() => [0,0,0]
  });
  const size = nx * ny * nz;
  Object.assign(IMG, {nx, ny, nz, v:1, x0:-0.5, y0:-0.5, z0:-0.5,
    cnt:new Uint32Array(size), sum:new Float64Array(size), len:new Float32Array(size)});
  function draw() {
    positions.length = 0;
    vox3d();
    assert.equal(voxMesh.count, positions.length);
    return positions.map(([x,y,z]) => (z * ny + y) * nx + x);
  }
  return {P, IMG, draw, positions, status:fields['voxel-status']};
}

test('a capped tie covers all three axes reproducibly and keeps every higher score', () => {
  const {IMG, draw, positions, status} = fixture(40,40,20);
  // Lower scores at x=0,1 are below P90. All cells at x=39 outrank the tie.
  for (let k = 0; k < IMG.cnt.length; k++) {
    const x = k % IMG.nx;
    IMG.cnt[k] = x < 2 ? 1 : x === 39 ? 3 : 2;
  }
  const before = IMG.cnt.slice();
  const shown = draw();
  assert.equal(shown.length, 12000);
  assert.equal(new Set(shown).size, shown.length);
  assert.equal(shown.filter(k => IMG.cnt[k] === 3).length, 800);
  assert.ok(shown.every(k => IMG.cnt[k] >= 2));
  assert.match(status.textContent, /12,000 drawn of 30,400 eligible · P90 threshold ≥ 2 PoCA\/voxel · Ties sampled/);
  for (const [axis, width] of [IMG.nx, IMG.ny, IMG.nz].entries()) {
    const counts = new Uint32Array(width);
    positions.forEach((point, i) => {
      if (IMG.cnt[shown[i]] === 2) counts[point[axis]]++;
    });
    const tiedPlanes = axis === 0 ? counts.slice(2,39) : counts;
    const expected = (12000 - 800) / tiedPlanes.length;
    assert.ok(tiedPlanes.every(count => Math.abs(count - expected) < 0.2 * expected));
  }
  assert.deepEqual(draw(), shown);
  assert.deepEqual(IMG.cnt, before);
});

test('the draw cutoff can fall inside a tie above the eligibility threshold', () => {
  const {IMG, P, draw, status} = fixture(40,40,20);
  P.voxThr = 50;
  IMG.cnt.fill(1).fill(2,17000).fill(3,31000);
  const shown = draw();
  assert.equal(shown.length, 12000);
  assert.equal(shown.filter(k => IMG.cnt[k] === 3).length, 1000);
  assert.ok(shown.every(k => IMG.cnt[k] > 1));
  assert.match(status.textContent, /32,000 eligible · P50 threshold ≥ 1 PoCA\/voxel · Ties sampled/);
});

test('uncapped path scores use physical units on a log scale and clear on empty support', () => {
  const {IMG, P, draw, status} = fixture(4,1,1);
  Object.assign(P, {est:'path', logScale:1, minCnt:2});
  IMG.cnt.set([2,2,1,2]);
  IMG.sum.set([10,20,50,60]);
  IMG.len.set([1,2,1,0]);
  assert.deepEqual(draw(), [0,1]);
  assert.match(status.textContent, /2 drawn of 2 eligible · P90 threshold ≥ 100 mrad²\/cm$/);
  P.minCnt = 3;
  assert.deepEqual(draw(), []);
  assert.match(status.textContent, /0 drawn of 0 eligible · Minimum 3 PoCA per voxel/);
});
