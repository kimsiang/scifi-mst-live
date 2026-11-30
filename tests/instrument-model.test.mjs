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
  p.parts=p.parts.filter(q=>q.material !== 'Air');
  const info=instrumentCompatibility(validatePlan(p));
  assert.equal(info.ok,true);
  assert.equal(info.legacy,true);
  assert.match(info.reason,/assumed/);
  assert.equal(info.parameters.voidOn,0);
  p.parts[1].z+=0.1;
  assert.equal(instrumentCompatibility(p).ok,false);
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

test('inspector return changes only physical geometry in original survey coordinates', () => {
  const original=defaultPlan(), offset=[27,42,-13];
  for (const obj of [...original.parts,...original.panels]) {
    obj.x+=offset[0]; obj.y+=offset[1]; obj.z+=offset[2];
  }
  const lower=original.parts.find(p=>p.id==='lower-mat');
  lower.id='older-random-id'; lower.name='Site reinforcement';
  original.panels[0].name='Roof tracker'; original.panels[0].controlUnitId='CR-11';
  const extra={...original.panels[0],id:'another',x:500};
  original.panels.push(extra);
  const copy=structuredClone(original);
  const incoming=liveSetup({detX:350,detY:400,barD:30,voidOn:0,meshTop:0,step:1});
  const updated=overlayInstrumentSetup(original,'upper-arm','lower-arm',incoming,offset);
  assert.deepEqual(original,copy);
  assert.equal(instrumentCompatibility(updated).ok,true);
  assert.deepEqual(updated.zones,original.zones);
  assert.deepEqual(updated.measurements,original.measurements);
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

test('reinstating an air cavity preserves an unrelated older ID', () => {
  const noAir=fromLiveGeometry(liveSetup({voidOn:0}));
  noAir.zones[0].id='air-cavity';
  const r=overlayInstrumentSetup(noAir,'upper-arm','lower-arm',liveSetup(),[0,0,0]);
  assert.equal(r.zones[0].id,'air-cavity');
  assert.notEqual(r.parts.find(o=>o.material==='Air').id,'air-cavity');
  assert.equal(instrumentCompatibility(r).ok,true);
});
