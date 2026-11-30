import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvents } from '../planner/events.js';
import { defaultPlan, validatePlan } from '../planner/model.js';
import { nextInstrumentEvent } from '../planner/instrument-events.js';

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

test('cold instrument inspection is independent of overlay source and does not sample', t => {
  const {events,update,host,frame} = fixture(t);
  assert.equal(events.describeInstrument(), null);
  const plan = defaultPlan();
  update(plan);
  const first = events.describeInstrument();
  assert.deepEqual(first.pair, {upperId:plan.panels[0].id, lowerId:plan.panels[1].id});
  assert.ok(first.inspection.supported);
  assert.equal(first.blocked, '');
  assert.equal(first.event, null);
  assert.equal(first.seed, 20261001);
  assert.equal(events.describeInstrument().inspection, first.inspection);
  assert.equal(frame(), undefined);

  events.setActive(true);
  const source = host.find(n => n.children.some(c => c.value === 'geometry'));
  source.value = 'geometry';
  source.dispatchEvent(new Event('change'));
  assert.equal(frame().source, 'geometry');
  assert.ok(host.find(n => n.textContent === 'Zenith angle'));
  assert.equal(events.describeInstrument().inspection, first.inspection);
  assert.equal(events.describeInstrument().event, null);
  assert.equal(host.find(n => n.textContent === 'Instrument view').hidden, false);

  const seed = 8751;
  const native = nextInstrumentEvent(first.inspection, seed);
  events.setActive(false);
  assert.ok(events.adoptInstrumentEvent(native, first.pair));
  events.setActive(true);
  assert.deepEqual(frame(), {...native,source:'instrument'});
  assert.equal(frame(), events.describeInstrument().event);
  assert.equal(events.describeInstrument().seed, seed);
  assert.equal(source.value, 'instrument');
  assert.ok(host.find(n => n.textContent === 'Fitted scattering angle'));
});

test('native misses and fitted tracks are replayed and deduplicated by seed and trial', t => {
  const {events,update,host,press,frame} = fixture(t);
  update(defaultPlan());
  const {pair,inspection} = events.describeInstrument();
  const fitted = nextInstrumentEvent(inspection, 20261001);
  assert.ok(fitted.reconstructed && fitted.tries > 1);
  const miss = {...fitted, tries:1, truth:[], hits:[], fits:[], poca:null, thetaMrad:null,
    reconstructed:false, status:'Missed lower arm'};
  assert.ok(events.adoptInstrumentEvent(miss, pair));
  assert.ok(events.adoptInstrumentEvent(structuredClone(miss), pair));
  events.setActive(true);
  assert.ok(host.find(n => n.textContent === miss.status));
  assert.ok(host.find(n => n.className === 'evt-number' && n.textContent === '#0001'));
  const selectedMiss = frame();
  events.setActive(false);
  events.adoptInstrumentEvent(fitted,pair);
  events.setActive(true);
  assert.ok(host.find(n => n.className === 'evt-number' && n.textContent === '#0002'));
  assert.ok(frame().reconstructed);
  press(host,'Previous');
  assert.equal(frame(), selectedMiss);
  events.setActive(false);
  events.adoptInstrumentEvent(miss,pair);
  events.setActive(true);
  assert.equal(frame(), selectedMiss);
  press(host,'Next');
  assert.deepEqual(frame(), {...fitted,source:'instrument'});
});

test('unrelated pairs, incompatible layouts and unavailable exposure reject native handoffs', t => {
  const {events,update,frame} = fixture(t);
  const plan = defaultPlan();
  update(plan);
  const {pair,inspection} = events.describeInstrument();
  const event = nextInstrumentEvent(inspection, 20261001);
  assert.equal(events.adoptInstrumentEvent(event, {...pair,lowerId:'another-arm'}), false);
  assert.equal(events.adoptInstrumentEvent({...event, seed:-1}, pair), false);
  assert.equal(events.describeInstrument().event, null);
  update(validatePlan({...plan, settings:{...plan.settings,transmission:0}}));
  assert.match(events.describeInstrument().blocked, /transmission is zero/i);
  assert.equal(events.adoptInstrumentEvent(event, pair), false);
  const moved = validatePlan({...plan, panels:plan.panels.map((p,i) => ({...p, x:i === 0 ? 20 : p.x}))});
  update(moved);
  assert.equal(events.describeInstrument().inspection.supported, false);
  assert.equal(events.adoptInstrumentEvent(event, pair), false);
  assert.equal(frame(), undefined);
  events.setActive(true);
  assert.equal(frame().source, 'geometry');
});

test('native playback retains the most recent 64 events and advances from the captured seed', t => {
  const {events,update,press,host,frame} = fixture(t);
  update(defaultPlan());
  const {pair} = events.describeInstrument();
  for (let seed=0; seed<70; seed++) {
    assert.ok(events.adoptInstrumentEvent({seed,tries:1,truth:[],fits:[],hits:[],poca:null,
      reconstructed:false,status:'Missed lower arm'},pair));
  }
  events.setActive(true);
  assert.equal(frame().seed, 69);
  for (let i=0; i<63; i++) press(host, 'Previous');
  assert.equal(frame().seed, 6);
  assert.equal(host.find(n => n.textContent === 'Previous').disabled, true);
  for (let i=0; i<63; i++) press(host, 'Next');
  assert.equal(frame().seed, 69);
  press(host, 'Next');
  assert.equal(frame().seed, (69 + 0x9e3779b1) >>> 0);
});
