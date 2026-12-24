import test from 'node:test';
import assert from 'node:assert/strict';
import { DEF, SIM } from '../planner/instrument-core.js';
import { defaultPlan, fromLiveGeometry, instrumentCompatibility, overlayInstrumentSetup, validatePlan } from '../planner/model.js';

function liveSetup(overrides = {}) {
  const p = {...DEF, ...overrides}, geometry = SIM.build(p);
  function z(side) {
    const layers = geometry.sls.filter(s => s.trk === side);
    return layers.reduce((sum, s) => sum+s.mid, 0) / layers.length;
  }
  return { parameters:p, detX:p.detX,detY:p.detY,objX:p.objX,objY:p.objY,objZ:p.objZ,
    upperZ:z(0),lowerZ:z(1),panelThickness:geometry.slT,bars:geometry.bars,void:geometry.void };
}

test('baseline parameters and the modelled air cavity agree with shared transport', () => {
  const p = defaultPlan();
  const info = instrumentCompatibility(p);
  assert.equal(info.ok, true);
  assert.equal(info.legacy, false);
  assert.equal(info.parameters.step, DEF.step);
  assert.equal('showMax' in info.parameters, false);
  const air = p.parts.find(o => o.material === 'Air');
  const model = SIM.build(info.parameters);
  assert.deepEqual([air.x,air.y,air.z,air.w], [model.void.cx,model.void.cy,model.void.cz,2*model.void.h]);
  assert.equal(SIM.matAt(model,air.x,air.y,air.z),0);
  assert.deepEqual(validatePlan(JSON.parse(JSON.stringify(p))).instrument,p.instrument);
});

test('CAD edits disable instrument transport even if the bounding boxes still match', () => {
  for (const change of [
    p => { const m=p.parts.find(q=>q.material==='Steel'); m.vertices[2][1]+=0.01; },
    p => { const m=p.parts.find(q=>q.material==='Steel'); m.faces[4]=[...m.faces[6]]; },
    p => { p.parts.find(q=>q.material==='Air').x+=5; },
    p => { p.parts.find(q=>q.material==='Steel').material='Aluminium'; },
    p => { p.parts = p.parts.filter(q=>q.material !== 'Air'); },
    p => { p.parts.push({...p.parts[0], id:'other',z:222}); }
  ]) {
    const p = defaultPlan();
    change(p);
    assert.equal(instrumentCompatibility(p).ok,false);
  }
});

test('model matching is invariant under world translation, reorder, survey annotations and renaming', () => {
  const p = defaultPlan();
  for (const part of p.parts) {
    part.x+=105; part.y-=81; part.z+=316; part.id+='-new'; part.name='custom ' + part.name;
    part.material=part.material.toLowerCase();
  }
  p.parts.reverse(); p.zones[0].x+=20; p.panels[0].controlUnitId='Remote 1';
  const info=instrumentCompatibility(p);
  assert.equal(info.ok,true);
  assert.deepEqual(info.origin,[105,-81,316]);
});

test('legacy v1 plan describes its assumed response and never inserts a hidden cavity', () => {
  const p=defaultPlan();
  delete p.instrument;
  for (const panel of p.panels) delete panel.stackSpan;
  p.parts=p.parts.filter(q=>q.material !== 'Air');
  const restored = validatePlan(p);
  assert.equal(restored.panels[0].stackSpan,300);
  const info=instrumentCompatibility(restored);
  assert.equal(info.ok,true);
  assert.equal(info.legacy,true);
  assert.match(info.reason,/assumed/);
  assert.equal(info.parameters.voidOn,0);
  p.parts[1].z+=0.1;
  assert.equal(instrumentCompatibility(p).ok,false);
  assert.equal(validatePlan(p).panels[0].stackSpan,undefined);
});

test('compact live handoff retains all physical settings and regenerates its exact meshes and void', () => {
  const setup=liveSetup({fibD:0.5,pitch:0.55,thr:6,barD:22,voidX:102,meshTop:0});
  const complete=fromLiveGeometry(setup);
  delete setup.bars; delete setup.void;
  const reopened=fromLiveGeometry(setup);
  assert.deepEqual(reopened.parts,complete.parts);
  assert.deepEqual(reopened.instrument,complete.instrument);
  assert.equal(instrumentCompatibility(reopened).ok,true);
  assert.equal(reopened.instrument.parameters.thr,6);
  assert.equal(reopened.parts.find(p=>p.material==='Air').x,102);
});

test('instrument parameters reject invalid types, ranges and unknown keys', () => {
  for (const change of [
    p=>{p.step=0;}, p=>{delete p.barS;}, p=>{p.gap='100';},
    p=>{p.nsl=55;}, p=>{p.pitch=0.25;p.fibD=1;},
    p=>{p.custom={inputs:[]};}, p=>{p.voidOn=NaN;}
  ]) {
    const p=defaultPlan(); change(p.instrument.parameters);
    assert.throws(()=>validatePlan(p));
    assert.equal(instrumentCompatibility(p).ok,false);
  }
});

test('inspector updates linked dimensions in survey coordinates and preserves fixed measurements', () => {
  const original=defaultPlan(), offset=[27,42,-13];
  for (const obj of [...original.parts,...original.panels]) {
    obj.x+=offset[0]; obj.y+=offset[1]; obj.z+=offset[2];
  }
  const lower=original.parts.find(p=>p.id==='lower-mat');
  lower.id='older-random-id'; lower.name='Site reinforcement';
  original.panels[0].name='Roof tracker'; original.panels[0].controlUnitId='CR-11';
  const extra={...original.panels[0],id:'another',x:500};
  original.panels.push(extra);
  original.panels[0].margin = 35;
  original.measurements.push({id:'benchmark',name:'Surveyed reference',axis:'free',a:[2,3,4],b:[5,6,7]});
  const copy=structuredClone(original);
  const incoming=liveSetup({detX:350,detY:400,barD:30,voidOn:0,meshTop:0,step:1,nsl:3,lever:200});
  const updated=overlayInstrumentSetup(original,'upper-arm','lower-arm',incoming,offset);
  assert.deepEqual(original,copy);
  assert.equal(instrumentCompatibility(updated).ok,true);
  assert.deepEqual(updated.zones,original.zones);
  assert.deepEqual(updated.measurements[1],original.measurements[1]);
  assert.deepEqual(updated.measurements[0],{
    ...original.measurements[0],
    a:[27-175,42-200,incoming.upperZ-13],
    b:[27-175,42-200,incoming.lowerZ-13]
  });
  assert.equal(updated.panels[0].margin,35);
  assert.equal(updated.panels[0].stackSpan,400);
  assert.equal(updated.panels[1].stackSpan,400);
  assert.deepEqual(updated.drawing,original.drawing);
  assert.deepEqual(updated.settings,original.settings);
  assert.deepEqual(updated.panels[2],extra);
  assert.equal(updated.panels[0].name,'Roof tracker');
  assert.equal(updated.panels[0].controlUnitId,'CR-11');
  assert.deepEqual([updated.panels[0].w,updated.panels[0].d,updated.panels[0].z],[350,400,incoming.upperZ+offset[2]]);
  assert.equal(updated.parts.find(o=>o.id==='older-random-id').name,'Site reinforcement');
  assert.deepEqual(updated.parts.map(o=>o.material),['Concrete','Steel']);
  assert.throws(()=>overlayInstrumentSetup(updated,'upper-arm','lower-arm',incoming,[0,0,0]),/origin/);
  const stale = {...incoming, upperZ:incoming.upperZ+50};
  assert.throws(()=>overlayInstrumentSetup(original,'upper-arm','lower-arm',stale,offset),/detector planes/);
  const changed=structuredClone(original); changed.parts[0].w+=1;
  assert.throws(()=>overlayInstrumentSetup(changed,'upper-arm','lower-arm',incoming,offset),/geometry/);
});

test('an unchanged legacy arm dimension follows gap edits but manual edits stay fixed', () => {
  const legacy = defaultPlan();
  delete legacy.measurements[0].panelIds;
  for (const panel of legacy.panels) delete panel.stackSpan;
  const changed = overlayInstrumentSetup(legacy, 'upper-arm', 'lower-arm', liveSetup({gap:200}));
  const spacing = changed.measurements[0];
  assert.deepEqual(spacing.panelIds, ['upper-arm','lower-arm']);
  assert.equal(spacing.a[2] - spacing.b[2], 954);
  assert.deepEqual(validatePlan(JSON.parse(JSON.stringify(changed))), changed);
  assert.equal(validatePlan(legacy).panels[1].stackSpan, 300);

  for (const patch of [{a:[-250,-250,380]}, {name:'Independent survey'}, {axis:'free'}, {panelIds:null}]) {
    const plan = structuredClone(legacy);
    Object.assign(plan.measurements[0],patch);
    plan.panels[0].z = 477;
    assert.deepEqual(validatePlan(plan).measurements, plan.measurements);
  }
});

test('linked dimensions follow rotated panels by ID and disappear with their referenced panel', () => {
  const plan = defaultPlan();
  const spacing = plan.measurements[0];
  plan.measurements.push({...spacing,id:'copy',name:'Fixed dimension',panelIds:null});
  Object.assign(plan.panels[0],{x:100,y:200,z:300,yaw:90,w:600,d:400});
  plan.panels.reverse();
  const moved = validatePlan(plan);
  const [x,y,z] = moved.measurements[0].a;
  assert.ok(Math.abs(x-300) < 1e-9 && Math.abs(y+100) < 1e-9);
  assert.equal(z,300);
  assert.deepEqual(moved.measurements[0].b,spacing.b);
  assert.deepEqual(moved.measurements[1],plan.measurements[1]);
  moved.panels.pop();
  assert.deepEqual(validatePlan(moved).measurements,[plan.measurements[1]]);
});

test('panel clearances and dimension links reject invalid values before replacing a plan', () => {
  const plan = defaultPlan();
  plan.panels[0].margin = 0;
  plan.panels[0].stackSpan = 0;
  assert.deepEqual(validatePlan(plan),plan);
  for (const key of ['margin','stackSpan']) {
    for (const value of [-1,NaN,Infinity,'50']) {
      const malformed = structuredClone(plan);
      malformed.panels[1][key] = value;
      assert.throws(() => validatePlan(malformed));
    }
  }
  for (const links of [[],[12,34],['upper-arm','upper-arm'],'upper-arm']) {
    plan.measurements[0].panelIds = links;
    assert.throws(() => validatePlan(plan),/two distinct detector IDs/);
  }
});

test('reinstating an air cavity preserves an unrelated older ID', () => {
  const noAir=fromLiveGeometry(liveSetup({voidOn:0}));
  noAir.zones[0].id='air-cavity';
  const r=overlayInstrumentSetup(noAir,'upper-arm','lower-arm',liveSetup(),[0,0,0]);
  assert.equal(r.zones[0].id,'air-cavity');
  assert.notEqual(r.parts.find(o=>o.material==='Air').id,'air-cavity');
  assert.equal(instrumentCompatibility(r).ok,true);
});
