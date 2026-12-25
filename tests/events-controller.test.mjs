import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvents } from '../planner/events.js';
import { defaultPlan, validatePlan } from '../planner/model.js';
import { captureFit, nextInstrumentEvent } from '../planner/instrument-events.js';
import { issueFor } from '../planner/storage.js';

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
function fixture(t, actions = {}) {
  const document = new Element(), media = new EventTarget(), window = new EventTarget();
  document.createElement = () => new Element();
  window.matchMedia = () => media;
  Object.assign(globalThis, {window,document});
  t.after(() => {delete globalThis.window; delete globalThis.document;});
  const host = new Element(), dock = new Element(), inspector = new Element();
  host.append(dock, inspector);
  const frames = [];
  const events = createEvents(inspector,{transportHost:dock,onFrame:e => frames.push(e),...actions});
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
  const firstId = host.find(n=>n.className==='evt-number').textContent;
  assert.match(firstId,/^U\/L · S20261001 · T[1-9]\d*$/);
  press(host,'Next'); events.reset();
  assert.equal(host.find(n=>n.className==='evt-number').textContent,firstId);
  const moved=validatePlan({...plan,panels:plan.panels.map((p,i)=>({...p,x:i===0?20:p.x}))});
  update(moved); assert.equal(frame().source,'geometry');
  assert.equal(host.find(n=>n.className==='evt-number').textContent,'U/L · G20261001 · T'+frame().tries);
});

test('scene playback keeps the same controls and fit when switching between desktop and phone', t => {
  const {host,dock,media,events,update,press} = fixture(t);
  update(defaultPlan()); events.setActive(true);
  const angle = () => host.find(n => n.children[0]?.textContent === 'Fitted scattering angle').children[1].textContent;
  assert.equal(angle(), '21.42 mrad');
  const player = dock.children[0];
  const next = dock.find(n => n.textContent === 'Next');
  assert.equal(player.className, 'evt-player evt-desktop-player');
  media.matches=true; media.dispatchEvent(new Event('change'));
  assert.equal(dock.find(n=>n.textContent==='Next'),next);
  assert.equal(player.className, 'evt-player evt-mobile-player');
  const mobileFit = dock.find(n => n.className === 'evt-mobile-fit');
  assert.equal(mobileFit.textContent, 'Fit ' + angle());
  press(dock,'Next');
  const selected = events.describeInstrument().event;
  assert.equal(angle(), '18.90 mrad');
  assert.equal(mobileFit.textContent, 'Fit ' + angle());
  assert.ok(Math.abs(selected.thetaMrad - 18.8992737744) < 1e-9);
  const id = 'U/L · S' + selected.seed + ' · T' + selected.tries;
  assert.equal(dock.find(n=>n.className==='evt-mobile-number').textContent,id);
  media.matches=false; media.dispatchEvent(new Event('change'));
  assert.equal(dock.find(n=>n.textContent==='Next'),next);
  assert.equal(player.className, 'evt-player evt-desktop-player');
  assert.equal(host.find(n=>n.className==='evt-number').textContent,id);
});

test('an empty survey has a single detector prompt with a direct route to Layout', t => {
  let edited;
  const {host,dock,media,events,update,press} = fixture(t, {onEdit(pair) { edited = pair; }});
  events.update(validatePlan({...defaultPlan(),panels:[],parts:[],zones:[]}), []);
  events.setActive(true);
  const prompt = host.find(n => n.id === 'roi-eligibility');
  assert.match(prompt.textContent, /upper detector above a lower detector/);
  assert.equal(host.find(n => n.className === 'evt-status').textContent, '');
  const action = host.find(n => n.textContent === 'Open Layout');
  assert.equal(action.hidden, false);
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  assert.equal(dock.find(n => n.id === 'roi-eligibility'), prompt);
  press(dock, 'Open Layout');
  assert.equal(edited, null);
  update(defaultPlan());
  assert.equal(action.hidden, true);
  assert.equal(dock.find(n => n.className === 'evt-transport').hidden, false);
  assert.doesNotMatch(prompt.textContent, /upper detector/);
});

test('a moved region replays its source fit across a handover and rejects changed transport', t => {
  const {events,update,host,press,frame} = fixture(t);
  const plan = {...defaultPlan(), issue:issueFor()};
  update(plan);
  events.setActive(true);
  press(host,'Next');
  const event = frame();
  const {pair,inspection} = events.describeInstrument();
  const provenance = captureFit(event,pair,inspection,plan.issue);
  const [x,y,z] = event.poca;
  const region = {...plan.zones[0],x:x+5,y,z,provenance};
  const moved = {...plan,issue:issueFor(plan.issue),zones:[region]};
  const imported = validatePlan(JSON.parse(JSON.stringify(moved)));
  const fit = imported.zones[0].provenance;
  assert.equal(fit.setupIssue.revisionId,plan.issue.revisionId);
  assert.deepEqual(fit.poca,event.poca);
  assert.equal(imported.zones[0].x,fit.poca[0]+5);
  events.setActive(false);
  events.reset();
  update(imported);
  events.replay(fit);
  events.setActive(true);
  assert.deepEqual(frame(),event);
  assert.equal(host.find(n=>n.className==='evt-play').textContent,'Play');
  const replayed = frame();
  assert.throws(() => events.replay({...fit,tries:1}),/reproduce/);
  assert.throws(() => events.replay({...fit,thetaMrad:0}),/reproduce/);
  assert.equal(frame(),replayed);
  const changed = structuredClone(imported);
  changed.instrument.parameters.thr += 1;
  update(changed);
  assert.throws(() => events.replay(fit),/setup has changed/);
  changed.panels.pop();
  const archived = validatePlan(changed);
  assert.deepEqual(archived.zones[0].provenance,fit);
  events.update(archived,[]);
  assert.throws(() => events.replay(fit),/pair is missing/);
  for (const patch of [{seed:-1},{tries:401},{poca:[1,2]},{upperId:fit.lowerId},{source:'geometry'}]) {
    assert.throws(() => validatePlan({...moved,zones:[{...region,provenance:{...fit,...patch}}]}));
  }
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
  const number = host.find(n => n.className === 'evt-number');
  assert.equal(number.textContent,'U/L · S20261001 · T1');
  const selectedMiss = frame();
  events.setActive(false);
  events.adoptInstrumentEvent(fitted,pair);
  events.setActive(true);
  assert.equal(number.textContent,'U/L · S20261001 · T' + fitted.tries);
  assert.ok(frame().reconstructed);
  press(host,'Previous');
  assert.equal(frame(), selectedMiss);
  assert.equal(number.textContent,'U/L · S20261001 · T1');
  events.setActive(false);
  events.adoptInstrumentEvent(miss,pair);
  events.setActive(true);
  assert.equal(frame(), selectedMiss);
  press(host,'Next');
  assert.deepEqual(frame(), {...fitted,source:'instrument'});
  assert.equal(number.textContent,'U/L · S20261001 · T' + fitted.tries);
});

test('a survey handoff preserves the selected fit and labels both translated coordinate frames', t => {
  let marked;
  const {events,host,update,press} = fixture(t, {
    onMarkROI(event,pair) { marked = {event,pair}; },
    existingROI(event) { return marked && marked.event === event; }
  });
  const plan = defaultPlan();
  for (const item of [...plan.parts,...plan.panels]) {
    item.x += 375; item.y -= 90; item.z += 45;
  }
  update(validatePlan(plan));
  const {pair,inspection} = events.describeInstrument();
  const parallel = nextInstrumentEvent(inspection,1726);
  events.adoptInstrumentEvent(parallel,pair);
  assert.equal(events.describeInstrument().roiAction,'');
  const fit = nextInstrumentEvent(inspection,20261001);
  events.adoptInstrumentEvent(fit,pair);
  assert.equal(events.describeInstrument().roiAction,'Preview ROI in survey');
  events.setActive(true);
  const value = name => host.find(node => node.children[0]?.textContent === name).children[1].textContent;
  assert.equal(value('Survey PoCA (x, y, z)'),'366.454, -12.645, 65.785 mm');
  assert.equal(value('Slab-local PoCA (x, y, z)'),'-8.546, 77.355, 20.785 mm');
  press(host,'Add 50 mm ROI');
  assert.deepEqual(marked,{event:{...fit,source:'instrument'},pair});
  assert.equal(events.describeInstrument().roiAction,'View ROI in survey');
});

test('the visible event key and its accessible details follow the actual detector IDs', t => {
  const {events,update,host,frame} = fixture(t);
  const plan = defaultPlan();
  plan.panels[0].id = 'X5';
  plan.panels[1].id = 'Y7';
  update(plan);
  events.setActive(true);
  const number = host.find(n => n.className === 'evt-number');
  assert.equal(number.textContent,'X5/Y7 · S20261001 · T' + frame().tries);
  assert.match(number.title,/upper X5, lower Y7/);
  const longId = 'panel-' + 'a'.repeat(90);
  update({...plan,panels:plan.panels.map((row,i) => i ? row : {...row,id:longId})});
  assert.ok(number.title.includes(longId));
  assert.match(number.textContent,/^P[A-Z0-9]+ · S20261001 · T/);
  assert.equal(number.dataset.eventId,number.textContent);
});

test('a suspended run restores the selected fit, prior history and independent forward cursor', t => {
  const run = {};
  const {events,update,press,host,frame} = fixture(t,{
    runNavigation:(pair,inspection) => inspection?.supported ? run : undefined
  });
  const plan = defaultPlan();
  update(plan);
  events.setActive(true);
  const first = frame();
  press(host,'Next');
  const second = frame();
  press(host,'Next');
  const third = frame();
  press(host,'Previous');
  const resume = events.describeInstrument().resumeSeed;
  const blocked = validatePlan({...plan,settings:{...plan.settings,transmission:0}});
  const offset = validatePlan({...plan,panels:plan.panels.map((p,i) => i ? p : {...p,x:p.x + 10})});
  for (const preview of [blocked,offset]) {
    update(preview);
    assert.notEqual(frame(),second);
    update(plan);
    assert.equal(frame(),second);
    assert.equal(events.describeInstrument().resumeSeed,resume);
  }
  press(host,'Previous');
  assert.equal(frame(),first);
  press(host,'Next');
  press(host,'Next');
  assert.equal(frame(),third);
  press(host,'Next');
  assert.equal(frame().seed,resume);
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
