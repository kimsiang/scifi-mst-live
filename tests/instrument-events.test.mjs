import test from 'node:test';
import assert from 'node:assert/strict';
import { SIM } from '../planner/instrument-core.js';
import { defaultPlan } from '../planner/model.js';
import { inspectInstrument, nextInstrumentEvent, captureFit, replayFit, displayPath } from '../planner/instrument-events.js';
import { crossedRegions } from '../planner/event-geometry.js';

const inspect = plan => inspectInstrument(plan, 'upper-arm', 'lower-arm');
const shift = (p, origin) => p.map((v,i) => v + origin[i]);

test('survey ROI classification retains a sub-step grazing crossing after drawing', () => {
  const plan = defaultPlan();
  plan.zones = [{id:'edge',kind:'roi',x:150,y:30,z:-75,w:50,d:50,h:50}];
  const event = nextInstrumentEvent(inspect(plan),415);
  assert.equal(event.tries,1);
  assert.ok(Math.abs(event.thetaMrad - 116.06050654) < 1e-8);
  const path = displayPath(event.truth);
  assert.ok(path.length < event.truth.length);
  assert.deepEqual([path[0],path.at(-1)], [event.truth[0],event.truth.at(-1)]);
  const hits = points => crossedRegions(plan,points,'upper-arm','lower-arm');
  assert.deepEqual(hits(event.truth), ['edge']);

  // The 2 mm segment enters at x = 125 and leaves at z = -100.
  const index = event.truth.findIndex((point,i) => i > 0 && hits([event.truth[i-1],point]).length);
  assert.ok(index > 0);
  const a = event.truth[index-1], b = event.truth[index];
  const enter = (125 - a[0]) / (b[0] - a[0]);
  const leave = (-100 - a[2]) / (b[2] - a[2]);
  const length = Math.hypot(...b.map((value,i) => value - a[i]));
  assert.ok(Math.abs((leave - enter) * length - 0.718895749) < 1e-8);
});

test('planner and original instrument return identical generated tracks, fits, cluster positions and PoCA', () => {
  const plan = defaultPlan();
  const inspection = inspect(plan);
  assert.equal(inspection.supported, true, inspection.reason);
  const seed = 20261001;
  const event = nextInstrumentEvent(inspection,seed);
  assert.equal(event.reconstructed,true);
  assert.equal(event.seed,seed);
  const G = SIM.build(inspection.parameters);
  SIM.seed(seed);
  let raw, tries = 0;
  do { raw = SIM.simulate(G,true); tries++; } while (!raw.ok && tries < 400);
  assert.equal(event.tries,tries);
  assert.deepEqual(event.truth,raw.path);
  assert.deepEqual(event.poca,[raw.poca.x,raw.poca.y,raw.poca.z]);
  assert.equal(event.thetaMrad,raw.th);
  assert.equal(event.momentumGeV,raw.pObj/1000);
  const join = Math.max(G.zBot,Math.min(G.zGen,raw.poca.z));
  const fit = (arm,z) => [...raw.fit[arm].map(f=>f.a+f.b*z),z];
  assert.deepEqual(event.fits,[[fit(0,G.zGen),fit(0,join)],[fit(1,join),fit(1,G.zBot)]]);
  const hits = G.layers.flatMap(layer => raw.clu[layer.id].map(c => {
    const v = raw.cross[layer.id].v;
    return layer.proj===0 ? [c.u,v,layer.z] : [v,c.u,layer.z];
  }));
  assert.ok(hits.length > 0);
  assert.deepEqual(event.hits,hits);
  assert.match(event.hitDescription,/simulated position along the fibre/);
  nextInstrumentEvent(inspection,seed+1);
  assert.deepEqual(nextInstrumentEvent(inspection,seed),event);
});

test('world translation preserves physics and moves truth, fits, hits and PoCA consistently', () => {
  const base = defaultPlan(), moved = structuredClone(base), offset = [375,-90,45];
  for (const item of [...moved.parts,...moved.panels]) {
    item.x += offset[0]; item.y += offset[1]; item.z += offset[2];
  }
  const seed = 352;
  const a = nextInstrumentEvent(inspect(base),seed);
  const meta = inspect(moved);
  assert.deepEqual(meta.origin,offset);
  const b = nextInstrumentEvent(meta,seed);
  assert.deepEqual(b.truth,a.truth.map(p=>shift(p,offset)));
  assert.deepEqual(b.hits,a.hits.map(p=>shift(p,offset)));
  assert.deepEqual(b.fits,a.fits.map(seg=>seg.map(p=>shift(p,offset))));
  assert.deepEqual(b.poca,shift(a.poca,offset));
  assert.equal(a.thetaMrad,b.thetaMrad);
});

test('equal apertures and symmetric arm spacing map onto the real instrument parameters', () => {
  const p = defaultPlan();
  p.panels.forEach(panel => { panel.w=400; panel.d=600; panel.z += panel.role==='upper' ? 12 : -12; });
  const info = inspect(p);
  assert.equal(info.supported,true,info.reason);
  assert.equal(info.parameters.detX,400);
  assert.equal(info.parameters.detY,600);
  assert.equal(info.parameters.gap,p.instrument.parameters.gap+12);
  assert.equal(info.geometry.det.HX,200);
  assert.equal(info.geometry.det.HY,300);
});

test('unsupported panel and material edits cannot silently use the instrument', () => {
  for (const edit of [
    p=>{p.panels[0].x+=2;},p=>{p.panels[0].yaw=45;},p=>{p.panels[0].w-=1;},
    p=>{p.panels[1].t+=1;},p=>{p.panels[0].z+=1;},p=>{p.parts[0].material='Lead';},
    p=>{p.panels.forEach(panel=>{panel.w=2400;});},p=>{p.panels=[];},
  ]) {
    const p=defaultPlan();edit(p);
    const info=inspect(p);
    assert.equal(info.supported,false);
    assert.ok(info.reason);
    const ev = nextInstrumentEvent(info,17);
    assert.equal(ev.status,info.reason);
    assert.equal(ev.tries,0);
    assert.equal(ev.reconstructed,false);
    assert.deepEqual(ev.truth,[]);
  }
});

test('a low-light high-threshold setup reports unreconstructed trials without invented fits', () => {
  const p = defaultPlan();
  Object.assign(p.instrument.parameters,{ly:2,thr:8,noise:0});
  const inspection = inspect(p);
  const e = nextInstrumentEvent(inspection,7);
  assert.match(e.status,/No reconstruction in 400 trials/);
  assert.equal(e.tries,400);
  assert.equal(e.reconstructed,false);
  assert.equal(e.thetaMrad,null);
  assert.equal(e.poca,null);
  assert.deepEqual(e.fits,[]);
  assert.ok(e.truth.length>1);
});

test('a diagnostic replay preserves subsequent exposure samples even when interrupted', () => {
  const {geometry} = inspect(defaultPlan());
  const sample = () => SIM.simulate(geometry,true);
  SIM.seed(971);
  sample();
  const second = sample(), third = sample();
  SIM.seed(971);
  sample();
  const recorded = SIM.withSeed(58,sample);
  assert.deepEqual(sample(),second);
  assert.throws(() => SIM.withSeed(91,() => { sample(); throw new Error('Stopped'); }),/Stopped/);
  assert.deepEqual(sample(),third);
  SIM.seed(58);
  assert.deepEqual(recorded,sample());
});

test('parallel tracks retain their angle but cannot seed a region or validate a legacy midplane point', () => {
  const inspection = inspect(defaultPlan());
  const event = nextInstrumentEvent(inspection, 1726);
  assert.ok(event.reconstructed);
  assert.equal(event.poca, null);
  assert.equal(event.fits.length, 2);
  assert.ok(event.thetaMrad < 0.001);
  assert.throws(() => captureFit(event), /unique PoCA/);
  const legacy = {seed:1726, tries:1, thetaMrad:0, poca:[-197.686,-223.421,0],
    origin:inspection.origin, parameters:inspection.parameters};
  assert.throws(() => replayFit(inspection, legacy), /parallel/);
});
