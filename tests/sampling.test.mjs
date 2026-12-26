import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DEF, SIM } from '../planner/instrument-core.js';
import { FIRST_SEED, SEED_STEP } from '../planner/event-id.js';

const html = readFileSync(new URL('../instrument.html', import.meta.url), 'utf8');
function section(start, stop) {
  const first = html.indexOf(start);
  const last = html.indexOf(stop, first);
  assert.ok(first >= 0 && last > first);
  return html.slice(first, last);
}

test('a resumed ROI, fresh Next and replay leave the continuous batch stream intact', () => {
  const G = SIM.build(DEF);
  const resumeSeed = (FIRST_SEED + SEED_STEP) >>> 0;
  const sample = () => SIM.simulate(G, false);
  SIM.seedBatch(FIRST_SEED);
  const baseline = Array.from({length:64}, sample);
  const counted = [];
  const noop = () => {};
  const runtime = {
    G, SIM, FIRST_SEED, SEED_STEP, primary:true, embedded:true,
    options:new URLSearchParams({seed:FIRST_SEED, tries:5, resumeSeed}),
    nextSeed:FIRST_SEED, pendingSeek:null, lastEv:0, lastShown:null, lastProjection:null,
    warmupTrials:0, burst:null, geometryPending:false, performance,
    isUint32:Number.isInteger, isTrialCount:Number.isInteger, reducedMotion:{matches:true},
    canRun:()=>true, $:()=>({checked:false}), account:event=>counted.push(event),
    projectEvent:noop, physicalSnapshot:noop, publishEvent:noop, showEvent:noop,
    drawEvent:noop, setPocaLabel:noop, scheduleFrame:noop, setPlaying:noop
  };
  const next = runInNewContext([
    section('function nextEvent(', '// Limit active time'),
    section('  SIM.seedBatch(FIRST_SEED);', "    parent.postMessage({type:'scifi:instrument-ready'"),
    '} nextEvent'
  ].join('\n'),runtime);
  assert.equal(counted.length,0);
  assert.deepEqual(sample(),baseline[0]);
  next();
  assert.equal(counted.length,32);
  assert.ok(counted.at(-1).ok);
  assert.notEqual(counted[0].E0,baseline[0].E0);
  assert.deepEqual(sample(),baseline[1]);
  runtime.pendingSeek = {seed:FIRST_SEED,tries:5,replay:true};
  next();
  assert.equal(counted.length,32);
  assert.equal(runtime.nextSeed,(resumeSeed + SEED_STEP) >>> 0);
  assert.deepEqual(Array.from({length:62},sample),baseline.slice(2));
});

test('the reusable MAD buffer preserves precision, median convention and ring order', () => {
  const sigma = runInNewContext('const RING = 20000;\n' +
    section('const deviations =', 'function rmsCore(') + '\nrobustSigma');
  const data = Float32Array.from({length:20000}, (_,i) => 100 * Math.sin(i * 0.025));
  const original = data.slice();
  for (const count of [20002, 501, 30, 29]) {
    if (count < 30) {
      assert.ok(Number.isNaN(sigma(data,count)));
      continue;
    }
    const sample = Array.from(data.subarray(0,count)).sort((a,b) => a-b);
    const middle = Math.floor(sample.length / 2);
    const deviations = sample.map(value => Math.abs(value - sample[middle])).sort((a,b) => a-b);
    assert.equal(sigma(data,count),1.4826 * deviations[middle]);
  }
  assert.deepEqual(data,original);
});

test('angular resolution reports the pooled x/y sample size through wraparound', () => {
  const {S, account, angularSampleLabel, resetStats} = runInNewContext([
    section('const CAP =', '/* ---------------- scattering-density'),
    section('function angularSampleLabel()', 'function updateKpi()'),
    '({S,account,angularSampleLabel,resetStats})'
  ].join('\n'),{IMG:{},nf:n=>n.toLocaleString('en-US')});
  const fit = {ok:true,thx:2,thxT:1,thy:-3,thyT:1,poca:null};
  account(fit);
  assert.match(angularSampleLabel(),/Δθx and Δθy pooled.*1 track ·/);
  for (let i = 1; i < 10000; i++) account(fit);
  account({...fit, thx:8, thy:12});
  assert.equal(S.ndth,20002);
  assert.deepEqual([...S.dth.slice(0,4)],[7,11,1,-4]);
  assert.match(angularSampleLabel(),/last 10,000 tracks/);
  resetStats();
  assert.match(angularSampleLabel(),/0 tracks/);
});

