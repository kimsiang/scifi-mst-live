import test from 'node:test';
import assert from 'node:assert/strict';
import { drawSheet } from '../planner/drawing.js';
import { defaultPlan } from '../planner/model.js';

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

test('field dimensions distinguish true length, XY projection and off-section verticals', () => {
  const plan = defaultPlan();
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
  const plan = defaultPlan();
  plan.drawing.paper = 'A4';
  plan.measurements = Array.from({length:64}, (_, i) => ({
    name:'Vertical '+(i+1), axis:'z', a:[0,0,0], b:[0,0,i+1]
  }));
  const sheet = drawSheet(plan, undefined, ['Upper touches structure']);
  assert.equal(sheet.pages.length,2);
  assert.equal(sheet.draft,true);
  for (const page of sheet.pages) {
    assert.ok(labels(page).includes('DRAFT'));
    assert.ok(labels(page).some(text => text.includes('Upper touches structure')));
  }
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
  assert.equal(drawSheet(plan).pages.length,1);
});

test('clipping is marked on the sheet and auto fit resolves only the affected view', () => {
  const plan = defaultPlan();
  plan.drawing.planScale = 1;
  plan.drawing.sectionScale = 25;
  const sheet = drawSheet(plan);
  assert.deepEqual(sheet.clipped,['plan']);
  assert.ok(labels(sheet.svg).includes('DRAFT'));
  plan.drawing.planScale = 'auto';
  const fitted = drawSheet(plan);
  assert.equal(fitted.warning,'');
  assert.equal(fitted.draft,false);
  assert.ok(labels(fitted.svg).includes('1 : 25'));
});
