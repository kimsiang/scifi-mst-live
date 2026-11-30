import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvents } from '../planner/events.js';
import { defaultPlan, validatePlan } from '../planner/model.js';

// Only the DOM operations the controller uses. Event generation and plan validation
// use the production modules; no timer, WebGL context or site deployment is required.
class Element extends EventTarget {
  children = [];
  dataset = {};
  textContent = '';
  append(...nodes) {
    for (const node of nodes) {
      if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(n => n !== node);
      node.parentNode = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(key,value) { this[key] = value; }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) { const found = child.find(predicate); if (found) return found; }
  }
}
function fixture(t) {
  const document = new Element(), media = new EventTarget(), window = new EventTarget();
  document.createElement = () => new Element();
  window.matchMedia = () => media;
  Object.assign(globalThis, {window,document});
  t.after(() => {delete globalThis.window; delete globalThis.document;});
  const host = new Element(), dock = new Element();
  const frames = [];
  const events = createEvents(host,{transportHost:dock,onFrame:e => frames.push(e)});
  const update = p => events.update(p,[{upperId:p.panels[0].id,lowerId:p.panels[1].id}]);
  const press = (element,label) => element.find(n => n.textContent === label).dispatchEvent(new Event('click'));
  return {host,dock,media,events,update,press,frame:()=>frames.at(-1)};
}

test('reclassify a selected event after survey edits and reset it after transport edits', t => {
  const {host,events,update,press,frame} = fixture(t);
  let plan = defaultPlan();
  update(plan); events.setActive(true); press(host,'Next');
  const selected = frame();
  assert.ok(selected.reconstructed);
  plan = validatePlan({...plan, name:'Field trial', settings:{days:30,intensity:40,efficiency:.75,transmission:.8},
    zones:[{...plan.zones[0],name:'Reference ROI',x:0,y:0,z:0,w:2000,d:2000,h:150}],
    drawing:{...plan.drawing,northDeg:90}});
  plan.panels[0].name='Survey top'; plan.parts[0].name='Scanned slab';
  update(plan);
  assert.equal(frame(),selected);
  assert.ok(host.find(n=>n.textContent==='Reference ROI'));
  assert.ok(host.find(n=>n.textContent==='Survey top'));
  press(host,'Previous'); press(host,'Next'); assert.equal(frame(),selected);

  const stopped = validatePlan({...plan,settings:{...plan.settings,transmission:0}});
  update(stopped); assert.equal(frame(),null);
  update(plan); assert.notEqual(frame(),selected);
  assert.ok(host.find(n=>n.className==='evt-number' && n.textContent==='#0001'));
  press(host,'Next'); events.reset();
  assert.ok(host.find(n=>n.className==='evt-number' && n.textContent==='#0001'));
  const moved=validatePlan({...plan,panels:plan.panels.map((p,i)=>({...p,x:i===0?20:p.x}))});
  update(moved); assert.equal(frame().source,'geometry');
});

test('phone transport moves the same controls below the viewport and returns them on resize', t => {
  const {host,dock,media,events,update,press} = fixture(t);
  update(defaultPlan()); events.setActive(true);
  const next=host.find(n=>n.textContent==='Next');
  media.matches=true; media.dispatchEvent(new Event('change'));
  assert.equal(dock.find(n=>n.textContent==='Next'),next);
  assert.equal(host.find(n=>n.textContent==='Next'),undefined);
  press(dock,'Next'); assert.ok(dock.find(n=>n.textContent==='Event #0002'));
  media.matches=false; media.dispatchEvent(new Event('change'));
  assert.equal(host.find(n=>n.textContent==='Next'),next);
  assert.equal(dock.children.length,0);
  assert.ok(host.find(n=>n.className==='evt-number' && n.textContent==='#0002'));
});
