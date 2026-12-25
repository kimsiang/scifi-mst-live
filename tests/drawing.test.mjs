import test from 'node:test';
import assert from 'node:assert/strict';
import { drawSheet, reviewSummary } from '../planner/drawing.js';
import { defaultPlan, validatePlan } from '../planner/model.js';

// The drawing engine only needs this small SVG surface to construct the sheet.
test.before(() => {
  globalThis.document = {
    createElementNS(_namespace, tag) {
      return {
        tag, children: [], attrs: {},
        setAttribute(key, value) { this.attrs[key] = value; },
        appendChild(child) { this.children.push(child); }
      };
    }
  };
});
test.after(() => { delete globalThis.document; });
const nodes = element => [element, ...element.children.flatMap(nodes)];
const labels = page => nodes(page).filter(node => node.tag === 'text').map(node => node.textContent);

function reviewedPlan(){
  const plan = defaultPlan();
  plan.issue = {id:'B7085D08A903173E',revision:3,date:'2026-12-24',datum:'Bench A',state:'reviewed'};
  return plan;
}

test('field dimensions distinguish true length, XY projection and off-section verticals', () => {
  const plan = reviewedPlan();
  plan.drawing.section = [[-500, 0], [500, 0]];
  plan.measurements = [
    {name:'Diagonal', axis:'free', a:[0,0,0], b:[300,0,400]},
    {name:'Vertical', axis:'z', a:[0,50,0], b:[80,90,100]}
  ];
  const sheet = drawSheet(plan);
  assert.deepEqual(sheet.measurements.map(m => [m.mode,m.length,m.xy,m.inSection]), [
    ['3D',500,300,true], ['Z',100,0,false]
  ]);
  assert.deepEqual(plan.measurements[1].b,[80,90,100]);
  const text = labels(sheet.svg);
  for (const value of ['D01 · XY 300 mm','D01 · 3D 500 mm','Vertical','100','Off','Clearance envelope']) {
    assert.ok(text.includes(value), value);
  }
  const section = nodes(sheet.svg).find(node => node.attrs['clip-path'] === 'url(#drawing-clip-1)');
  assert.ok(nodes(section).some(node => node.attrs['stroke-dasharray'] === '1.8 1.2'));
  assert.equal(sheet.draft, false);
});

test('maximum schedule fits A4 and conflict stamp appears on each page', () => {
  const plan = reviewedPlan();
  plan.drawing.paper = 'A4';
  plan.measurements = Array.from({length:64}, (_, i) => ({
    name:'Vertical '+(i+1), axis:'z', a:[0,0,0], b:[0,0,i+1]
  }));
  const sheet = drawSheet(plan, undefined, ['Upper touches structure']);
  assert.equal(sheet.pages.length,2);
  assert.equal(sheet.draft,true);
  for (const page of sheet.pages) {
    const title = page.children.find(node => node.tag === 'title').textContent;
    for (const value of ['ID B7085D08A903173E','Rev 3','2026-12-24','Datum Bench A','DRAFT']) {
      assert.ok(labels(page).includes(value));
      assert.ok(title.includes(value));
    }
    assert.ok(labels(page).some(text => text.includes('Upper touches structure')));
  }
  assert.ok(sheet.filename.endsWith('-B7085D08A903173E-R3-2026-12-24-Bench A-DRAFT'));
  const schedule = sheet.pages[1];
  const contents = labels(schedule);
  for (const m of sheet.measurements) {
    assert.ok(contents.includes(m.code));
    assert.ok(contents.includes(m.name));
  }
  for (const label of nodes(schedule).filter(node => node.tag === 'text')) {
    assert.ok(+label.attrs.y > 0 && +label.attrs.y < 210);
    assert.ok(+label.attrs.x > 0 && +label.attrs.x < 297);
  }
  plan.drawing.layers = {dimensions:false};
  const hidden = drawSheet(plan);
  assert.equal(hidden.pages.length,1);
  assert.equal(hidden.measurements.length,64);
});

test('crowded labels defer to the full schedule without reducing print type', () => {
  const plan = reviewedPlan();
  plan.drawing.paper = 'A4';
  plan.drawing.section = [[-500,0],[500,0]];
  plan.measurements = Array.from({length:64}, (_, i) => ({
    name:'基準'.repeat(49)+String(i).padStart(2,'0'), axis:'free', a:[0,0,0], b:[300,0,0]
  }));
  const sheet = drawSheet(plan);
  const captions = labels(sheet.svg).filter(value => /^D\d+ · XY/.test(value));
  assert.ok(captions.length > 0 && captions.length <= 2);
  for (const page of sheet.pages) {
    for (const label of nodes(page).filter(n => n.tag === 'text')) {
      assert.ok(+label.attrs['font-size'] >= 3.18);
    }
  }
  const rows = sheet.pages.slice(1).flatMap(nodes).filter(n => n.attrs['data-dimension-ref']);
  assert.equal(rows.length,64);
  rows.forEach((row,i)=>{
    const lines=nodes(row).filter(n=>n.tag==='text' && +n.attrs.x===21);
    assert.ok(lines.length>1);
    assert.equal(lines.map(n=>n.textContent).join(''),plan.measurements[i].name);
    assert.ok(lines.every(line=>+line.attrs.y<192));
  });
  assert.ok(sheet.frames.plan.x + sheet.frames.plan.w < sheet.frames.section.x);
});

test('reviewed A4 schedules retain all numbered stations and locate the following regions', () => {
  const plan = reviewedPlan();
  plan.drawing.paper = 'A4';
  plan.measurements = Array.from({length:64}, (_,i)=>({
    id:'distance-'+i, name:'Shanghai Tunnel Northbound Station Offset '+(i+1),
    axis:'free', a:[-200,i*5,10], b:[200,i*5,30]
  }));
  plan.zones = Array.from({length:24}, (_,i)=>({
    ...plan.zones[0], id:'region-'+i, name:'Northbound sector • Reinforcement / '+(i+1),
    x:i*10+0.123, y:-90.546
  }));
  const {pages} = drawSheet(plan);
  const rows = pages.flatMap(nodes).filter(node=>node.attrs['data-dimension-ref']);
  assert.equal(rows.length,64);
  rows.forEach((row,i)=>{
    const code='D'+String(i+1).padStart(2,'0');
    assert.equal(row.attrs['data-dimension-ref'],code);
    assert.equal(row.attrs['data-dimension-id'],plan.measurements[i].id);
    assert.deepEqual(labels(row).slice(0,2),[code,plan.measurements[i].name]);
  });
  const firstRegion=pages.findIndex(page=>labels(page).includes('Region schedule'));
  assert.ok(firstRegion>2);
  assert.ok(labels(pages[0]).some(text=>text.includes('Regions p. '+(firstRegion+1))));
  assert.equal(pages.slice(firstRegion).flatMap(nodes).filter(node=>node.attrs['data-zone-ref']).length,24);
  assert.ok(labels(pages[firstRegion]).includes('-90.55'));
  assert.equal(validatePlan(JSON.parse(JSON.stringify(plan))).zones[0].y,-90.546);
  pages.forEach((page,i)=>{
    const text=labels(page);
    assert.ok(text.includes('REVIEWED'));
    assert.ok(text.some(value=>value.includes('rounded to 0.01 mm') && value.includes('survey JSON')));
    assert.ok(text.includes('SciFi Muography · Sheet '+(i+1)+' of '+pages.length));
  });
});

test('a wrapped inline name stays complete and growing schedules move off the drawing', () => {
  const plan = reviewedPlan();
  plan.drawing.paper = 'A4';
  const name='測定'.repeat(44)+' station 101';
  plan.measurements[0].name=name;
  const inline=drawSheet(plan);
  assert.equal(inline.pages.length,1);
  const row=nodes(inline.svg).find(node=>node.attrs['data-dimension-ref']==='D01');
  const parts=nodes(row).filter(n=>n.tag==='text' && +n.attrs.x===21);
  assert.equal(parts.length,2);
  assert.equal(parts.map(n=>n.textContent).join(''),name);
  plan.measurements=Array.from({length:4},(_,i)=>({...plan.measurements[0],id:'dimension-'+i}));
  const expanded=drawSheet(plan);
  assert.equal(expanded.pages.length,2);
  assert.ok(expanded.frames.plan.h>inline.frames.plan.h);
  assert.equal(nodes(expanded.pages[1]).filter(node=>node.attrs['data-dimension-ref']).length,4);
});

test('all 24 region names can be matched to plan references on A3 and A4', () => {
  const plan = reviewedPlan();
  plan.zones = Array.from({length:24}, (_,i) => ({
    ...plan.zones[0], id:'region-'+i, name:'ROI-'+String(i).padStart(2,'0'),
    x:i%6*60-150, y:Math.floor(i/6)*60-90, z:0, w:50, d:50, h:50
  }));
  for(const paper of ['A3','A4']){
    plan.drawing.paper = paper;
    const sheet = drawSheet(plan);
    assert.equal(sheet.pages.length,2);
    const refs = labels(sheet.pages[0]);
    const rows = nodes(sheet.pages[1]).filter(node=>node.attrs['data-zone-id']);
    assert.equal(rows.length,24);
    plan.zones.forEach((zone,i)=>{
      const ref='Z'+(i+1);
      assert.ok(refs.includes(ref));
      assert.equal(rows[i].attrs['data-zone-id'],zone.id);
      assert.deepEqual(labels(rows[i]),[ref,zone.name,'ROI',String(zone.x),String(zone.y),'0']);
    });
    assert.ok(labels(sheet.pages[1]).includes('REVIEWED'));
  }
});

test('coincident zones and wrapped names remain complete after the dimension appendix', () => {
  const plan = reviewedPlan();
  plan.drawing.paper = 'A4';
  plan.measurements = Array.from({length:5},(_,i)=>({...plan.measurements[0], id:'distance-'+i}));
  plan.zones = Array.from({length:24}, (_,i)=>({
    ...plan.zones[0], id:'target-'+i, name:'測定'.repeat(49)+String(i).padStart(2,'0')
  }));
  const {pages}=drawSheet(plan);
  assert.ok(labels(pages[1]).includes('Dimension schedule'));
  const rows=pages.slice(2).flatMap(nodes).filter(node=>node.attrs['data-zone-id']);
  assert.equal(rows.length,24);
  const view=nodes(pages[0]).find(node=>node.attrs['clip-path']==='url(#drawing-clip-0)');
  const refs=labels(view);
  plan.zones.forEach((zone,i)=>{
    assert.ok(refs.includes('Z'+(i+1)));
    const parts=nodes(rows[i]).filter(n=>n.tag==='text' && +n.attrs.x===22);
    assert.equal(parts.map(n=>n.textContent).join(''),zone.name);
    assert.ok(parts.every(n=>+n.attrs.y<197 && +n.attrs['font-size']>=3.2));
  });
  pages.forEach((page,i)=>{
    assert.ok(labels(page).includes('SciFi Muography · Sheet '+(i+1)+' of '+pages.length));
  });
});

test('clipping is marked on the sheet and auto fit resolves only the affected view', () => {
  const plan = reviewedPlan();
  plan.drawing.planScale = 1;
  plan.drawing.sectionScale = 25;
  const sheet = drawSheet(plan);
  assert.deepEqual(sheet.clipped,['plan']);
  assert.equal(sheet.warning,'Plan exceeds sheet.');
  assert.ok(labels(sheet.svg).includes('DRAFT'));
  assert.ok(sheet.filename.endsWith('-DRAFT'));
  plan.drawing.sectionScale = 1;
  assert.equal(drawSheet(plan).warning,'Plan and section exceed sheet.');
  plan.drawing.planScale = 'auto';
  assert.equal(drawSheet(plan).warning,'Section exceeds sheet.');
  plan.drawing.sectionScale = 25;
  const fitted = drawSheet(plan);
  assert.equal(fitted.warning,'');
  assert.equal(fitted.draft,false);
  assert.ok(labels(fitted.svg).includes('1 : 25'));
  assert.ok(labels(fitted.svg).includes('REVIEWED'));
  assert.ok(fitted.filename.endsWith('-B7085D08A903173E-R3-2026-12-24-Bench A-REVIEWED'));
});

test('unreviewed issues stay in draft, preserving the datum in a safe export name', () => {
  const plan = reviewedPlan();
  plan.issue.state = 'draft';
  plan.name = '測線'.repeat(40);
  plan.issue.datum = '原点'.repeat(23)+'/A';
  const sheet = drawSheet(plan);
  assert.ok(labels(sheet.svg).includes('DRAFT'));
  assert.ok(labels(sheet.svg).includes('Datum '+plan.issue.datum));
  assert.ok(sheet.filename.endsWith(plan.issue.datum.replace('/','-')+'-DRAFT'));
  assert.ok(Buffer.byteLength(sheet.filename+'.svg') <= 255);
  delete plan.issue;
  assert.ok(drawSheet(plan).draft);
});

test('review and every issued page distinguish geometry-only work from a predicted zero rate', () => {
  const plan = reviewedPlan();
  const [upper, lower] = plan.panels;
  plan.settings.transmission = 0;
  plan.measurements = Array.from({length:5}, (_, i) => ({
    name:'Height '+i, axis:'z', a:[0,0,0], b:[0,0,i+1]
  }));
  for (const panels of [[upper], [lower], [upper, {...lower, x:800, z:upper.z + 50}]]) {
    plan.panels = panels;
    const sheet = drawSheet(plan);
    const summary = reviewSummary(plan,sheet);
    assert.equal(sheet.status, 'REVIEWED');
    assert.match(summary, /Geometry only · 0 valid pairs/);
    assert.doesNotMatch(summary, /Exposure|Transmission|Efficiency/);
    assert.ok(sheet.pages.length > 1);
    for (const page of sheet.pages) {
      assert.ok(labels(page).includes('Geometry only · 0 valid pairs'));
    }
  }
  plan.panels = [];
  assert.equal(drawSheet(plan).status, 'DRAFT');
  plan.panels = [upper, lower];
  const paired = drawSheet(plan);
  assert.match(reviewSummary(plan, paired), /1 valid pair/);
  assert.match(reviewSummary(plan, paired), /Transmission 0%/);
  assert.ok(labels(paired.svg).includes('Geometry and exposure · 1 valid pair'));
});
