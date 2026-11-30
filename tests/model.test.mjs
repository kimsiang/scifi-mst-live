import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPlan, fromLiveGeometry, validatePlan, importMeshes } from '../planner/model.js';

function stlSolid(name, x) {
  return [
    'solid ' + name, 'facet normal 0 0 1', 'outer loop',
    'vertex ' + x + ' 0 0', 'vertex ' + (x+1) + ' 0 0', 'vertex ' + x + ' 1 0',
    'endloop', 'endfacet', 'endsolid ' + name
  ].join('\n');
}
const file = (name, data) => new File([data],name);

test('baseline geometry matches the live arm midpoint convention and round-trips', () => {
  const plan=defaultPlan();
  assert.deepEqual(plan.panels.map(p => [p.role,p.w,p.d,p.z]),[
    ['upper',500,500,377],['lower',500,500,-377]
  ]);
  assert.equal(plan.parts[0].h,250);
  assert.equal(plan.parts.filter(p => p.material === 'Steel').length,2);
  assert.ok(plan.parts[1].faces.length > plan.parts[2].faces.length);
  assert.deepEqual(validatePlan(JSON.parse(JSON.stringify(plan))),plan);
});

test('optional hardware labels round-trip and can be cleared on older field plans', () => {
  const plan = defaultPlan();
  assert.equal('controlUnitId' in validatePlan(plan).panels[0], false);
  plan.panels[0].controlUnitId = '  A5202-07 / X  ';
  const reopened = validatePlan(JSON.parse(JSON.stringify(plan)));
  assert.equal(reopened.panels[0].controlUnitId, 'A5202-07 / X');
  reopened.panels[0].controlUnitId = '';
  assert.equal('controlUnitId' in validatePlan(reopened).panels[0], false);
  for (const invalid of [42, 'a'.repeat(101), 'line\nbreak']) {
    plan.panels[0].controlUnitId = invalid;
    assert.throws(() => validatePlan(plan), /Control unit ID/);
  }
});

test('a live geometry handoff changes dimensions and does not invent reinforcement', () => {
  const g={detX:300,detY:420,objX:777,objY:601,objZ:155,upperZ:212,lowerZ:-251,panelThickness:2};
  const plan=fromLiveGeometry(g);
  assert.deepEqual(plan.panels.map(p=>[p.w,p.d,p.z,p.t]),[[300,420,212,2],[300,420,-251,2]]);
  assert.deepEqual(plan.parts.map(p=>[p.w,p.d,p.h]),[[777,601,155]]);
});

test('site transmission defaults to open sky for version 1 plans and persists an explicit zero', () => {
  const plan = defaultPlan();
  assert.equal(plan.settings.transmission, 1);
  delete plan.settings.transmission;
  assert.equal(validatePlan(plan).settings.transmission, 1);
  for (const value of [0, 0.45, 1]) {
    plan.settings.transmission = value;
    assert.equal(validatePlan(JSON.parse(JSON.stringify(plan))).settings.transmission, value);
  }
  for (const value of [-0.1, 1.1, null, '0.5']) {
    plan.settings.transmission = value;
    assert.throws(() => validatePlan(plan), /transmission/);
  }
});

test('malformed plans are rejected before replacing existing geometry', () => {
  for (const mutate of [
    p => { p.version=2; }, p => { p.name=' '; }, p => { p.settings.days=0; },
    p => { p.settings.efficiency=1.01; }, p => { p.parts[0].w=Infinity; },
    p => { p.zones[0].id=p.panels[0].id; }, p => { p.parts[0].id='constructor'; },
    p => { p.drawing.section=[[1,1],[1,1]]; }, p => { p.panels[0].w='500'; },
    p => { p.parts[1].faces[0][0]=1000000; }, p => { p.parts[1].vertices[0][0]+=2000; }
  ]) {
    const p=defaultPlan();
    mutate(p);
    assert.throws(() => validatePlan(p));
  }
});

test('drawing controls and azimuth settings survive save/open', () => {
  const plan=defaultPlan();
  Object.assign(plan.drawing, {northDeg:270,planScale:10,sectionScale:'auto',paper:'A4',
    ink:'#9900ab',weight:'bold',layers:{parts:false,dimensions:true}});
  const clean=validatePlan(plan);
  assert.equal(clean.drawing.northDeg,-90);
  assert.deepEqual(validatePlan(clean),clean);
  assert.deepEqual(clean.drawing.layers,{parts:false,dimensions:true});
  plan.drawing.layers.parts='false';
  assert.throws(()=>validatePlan(plan));
});

test('multipart ASCII STL and OBJ retain registration, units, names, materials and local origins', async () => {
  const obj=['o Deck','g skirt','usemtl steel','v 2 0 0','v 3 0 0','v 3 1 0','v 2 1 0',
    'f -4 -3 -2 -1','g ledge','usemtl concrete','v 4 0 0','v 5 0 0','v 5 1 0','f 5 6 7'].join('\n');
  const parts=await importMeshes([file('beam.obj',obj),file('deck.stl',stlSolid('left',8)+'\n'+stlSolid('right',12))],'cm');
  assert.deepEqual(parts.map(p=>[p.name,p.material,p.x,p.w,p.h,p.faces.length]),[
    ['Deck / skirt','steel',25,10,0,2],['Deck / ledge','concrete',45,10,0,1],
    ['left','Unspecified',85,10,0,1],['right','Unspecified',125,10,0,1]
  ]);
  const plan=defaultPlan();
  plan.parts=parts;
  assert.deepEqual(validatePlan(plan).parts,parts);
});

test('OBJ concave polygon triangulation preserves its area', async () => {
  const points=[[0,0],[2,0],[2,2],[1,1],[0,2]];
  const obj=points.map(([x,y])=>'v '+x+' '+y+' 0').concat('f 1//1 2//1 3//1 4//1 5//1').join('\n');
  const [p]=await importMeshes([file('concave.obj',obj)],'mm');
  assert.equal(p.faces.length,3);
  const area=p.faces.reduce((sum,face)=>{
    const [a,b,c]=face.map(i=>p.vertices[i]);
    return sum + Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2;
  },0);
  assert.equal(area,3);
});

test('binary STL with an ASCII-looking header retains metric coordinates', async () => {
  const buffer=new ArrayBuffer(134),view=new DataView(buffer);
  new Uint8Array(buffer).set(new TextEncoder().encode('solid model'));
  view.setUint32(80,1,true);
  const vertices=[1,1,2, 1.5,1,2, 1,2,2];
  vertices.forEach((n,i)=>view.setFloat32(96+4*i,n,true));
  const [p]=await importMeshes([file('metric.stl',buffer)],'m');
  assert.deepEqual([p.x,p.y,p.z,p.w,p.d,p.h],[1250,1500,2000,500,1000,0]);
});

test('incomplete STL, bad OBJ topology, invalid units, and oversized batches fail atomically', async () => {
  const good=file('good.stl',stlSolid('good',1));
  for (const other of [
    file('bad.stl','solid partial\nfacet normal 0 0 1'),file('bad.obj','v 1 2 3\nf 2 3 4'),
    file('bad.obj','v 1 2 3\nv 4 5 6\nv 7 8 9\nf 1 2 3'),
    file('bad.stl',new Uint8Array(90)),file('bad.obj','v Infinity 0 0'),file('bad.step','ISO-10303-21')
  ]) await assert.rejects(importMeshes([good,other],'mm'));
  await assert.rejects(importMeshes([good],'in'));
  await assert.rejects(importMeshes(Array(129).fill(good),'mm'));
  await assert.rejects(importMeshes([{name:'big.obj',size:9*1024*1024}],'mm'));
});
