import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPlan, validatePlan } from '../planner/model.js';
import { createStore, issueFor, reviewedIssue, reviewMatches } from '../planner/storage.js';

class MemoryStorage {
  items = new Map();
  get length() { return this.items.size; }
  key(index) { return Array.from(this.items.keys())[index] ?? null; }
  getItem(key) { return this.items.get(key) ?? null; }
  setItem(key, value) { this.items.set(key,value); }
  removeItem(key) { this.items.delete(key); }
}

function survey(name = 'Test survey') {
  return {...defaultPlan(), name, issue:issueFor()};
}

function edit(plan, name) {
  return {...plan, name, issue:issueFor(plan.issue)};
}

test('issue metadata is validated, retained and returned to draft after an edit', () => {
  const first = issueFor();
  assert.match(first.id,/^[0-9A-F]{16}$/);
  assert.equal(first.revision,1);
  assert.match(first.revisionId,/^[0-9A-F]{16}$/);
  assert.equal(first.parentRevisionId,null);
  assert.equal(first.datum,'Local XYZ · mm');
  assert.equal(first.state,'draft');
  assert.equal(first.date,new Date().toISOString().slice(0,10));
  const reviewed = issueFor(first,{datum:'Bench B',state:'reviewed'});
  assert.equal(reviewed.revision,2);
  assert.equal(reviewed.state,'reviewed');
  assert.equal(reviewed.parentRevisionId,first.revisionId);
  assert.notEqual(reviewed.revisionId,first.revisionId);
  const third = issueFor(reviewed);
  assert.notEqual(third.revisionId,reviewed.revisionId);
  assert.deepEqual(third,{...first,revision:3,datum:'Bench B',revisionId:third.revisionId,parentRevisionId:reviewed.revisionId});
  const plan = survey();
  for (const patch of [
    {id:'123'}, {id:'abcdefabcdef'}, {revision:0}, {revision:1.5}, {revision:2**53},
    {date:'2025-02-29'}, {date:'2026-1-2'}, {datum:' '}, {datum:'a'.repeat(49)}, {state:'approved'},
    {revisionId:'ABC'}, {revisionId:null}, {parentRevisionId:reviewed.revisionId},
    {revision:2,parentRevisionId:first.revisionId}, {revision:2,parentRevisionId:'ABC'}
  ]) {
    assert.throws(() => validatePlan({...plan,issue:{...first,...patch}}));
  }
  const issue = {...first, date:'2024-02-29',id:'ABCDEF123456'};
  assert.deepEqual(validatePlan({...plan,issue}).issue,issue);
});

test('review survives portable JSON, local storage and recalculation of linked dimensions', async () => {
  const draft = survey();
  draft.panels[0].yaw = 12.5;
  const issue = await reviewedIssue(draft);
  assert.equal(issue.parentRevisionId, draft.issue.revisionId);
  assert.equal(issue.state, 'reviewed');
  assert.match(issue.reviewDigest, /^v1:[a-f0-9]{64}$/);
  const plan = {...draft, issue};
  const store = createStore(new MemoryStorage());
  store.write(plan);
  const reopened = store.load();
  assert.equal(await reviewMatches(reopened), true);
  const portable = JSON.parse(JSON.stringify(reopened));
  portable.selectedPair = {upperId:'upper-arm', lowerId:'lower-arm'};
  portable.settings = Object.fromEntries(Object.entries(portable.settings).reverse());
  portable.measurements[0].a[0] += 1;
  assert.equal(await reviewMatches(portable), true);
  assert.equal(await reviewMatches(draft), false);
  assert.equal(issueFor(issue).reviewDigest, undefined);
});

test('review binds the issued revision, geometry, forecast, drawing and free measurements', async () => {
  const draft = survey();
  draft.measurements[0].panelIds = null;
  const reviewed = {...draft, issue:await reviewedIssue(draft)};
  assert.equal(await reviewMatches(reviewed), true);
  for (const change of [
    plan => { plan.issue.datum = 'Bench B'; },
    plan => { plan.issue.revision++; },
    plan => { plan.settings.days = 30; },
    plan => { plan.drawing.northDeg = 90; },
    plan => { plan.drawing.layers = {zones:false}; },
    plan => { plan.instrument.parameters.noise = 0; },
    plan => { plan.panels[0].x++; },
    plan => { plan.parts[1].faces[0].reverse(); },
    plan => { plan.zones[0].x++; },
    plan => { plan.measurements[0].a[0]++; }
  ]) {
    const copy = structuredClone(reviewed);
    change(copy);
    assert.equal(await reviewMatches(validatePlan(copy)), false, change.toString());
  }
});

test('legacy and unreadable checksums allow opening the plan for a fresh review', async () => {
  const draft = survey();
  const legacy = issueFor(draft.issue, {state:'reviewed'});
  for (const issue of [legacy, {...legacy, reviewDigest:'invalid'}]) {
    const loaded = validatePlan({...draft, issue});
    assert.equal(await reviewMatches(loaded), false);
    const next = issueFor(loaded.issue);
    assert.equal(next.state, 'draft');
    assert.equal(next.parentRevisionId, legacy.revisionId);
    assert.notEqual(next.revisionId, legacy.revisionId);
  }
});

test('independent reviews of one portable survey keep separate revision histories', () => {
  const plan = survey();
  function branch(northDeg) {
    const store = createStore(new MemoryStorage());
    store.write(JSON.parse(JSON.stringify(plan)));
    const next = {...plan, issue:issueFor(plan.issue), drawing:{...plan.drawing, northDeg}};
    store.write(next,plan.issue);
    const reviewed = {...next,issue:issueFor(next.issue,{state:'reviewed'})};
    store.write(reviewed,next.issue);
    assert.deepEqual(store.load(),reviewed);
    assert.equal(reviewed.issue.parentRevisionId,next.issue.revisionId);
    assert.equal(next.issue.parentRevisionId,plan.issue.revisionId);
    return {store,reviewed};
  }
  const a = branch(45), b = branch(60);
  assert.equal(a.reviewed.issue.id,b.reviewed.issue.id);
  assert.equal(a.reviewed.issue.revision,b.reviewed.issue.revision);
  assert.notEqual(a.reviewed.issue.revisionId,b.reviewed.issue.revisionId);
  assert.equal(a.store.isCurrent(b.reviewed.issue),false);
  assert.throws(() => a.store.write(edit(b.reviewed,'Foreign'),a.reviewed.issue),{code:'conflict'});
  assert.throws(() => a.store.write(edit(b.reviewed,'Foreign'),b.reviewed.issue),{code:'conflict'});
  assert.throws(() => a.store.write(b.reviewed),{code:'conflict'});
  assert.deepEqual(a.store.load(),a.reviewed);
});

test('legacy imports and existing snapshots gain stable IDs without rewriting the old snapshot', () => {
  const storage = new MemoryStorage(), store = createStore(storage);
  const legacy = survey();
  delete legacy.issue.revisionId;
  delete legacy.issue.parentRevisionId;
  const bytes = JSON.stringify(legacy);
  const key = 'scifi.planner.survey.v2.'+legacy.issue.id+'.1.123.0123456789ABCDEF';
  storage.setItem('scifi.planner.active.v2',legacy.issue.id);
  storage.setItem(key,bytes);
  const loaded = store.load();
  assert.equal(loaded.issue.revisionId,'0123456789ABCDEF');
  assert.deepEqual(createStore(storage).load(),loaded);
  const imported = store.identify(validatePlan(legacy));
  assert.deepEqual(imported,loaded);
  store.write(imported);
  assert.equal(storage.getItem(key),bytes);
  assert.equal(store.list().length,1);
  const changed = store.identify(validatePlan({...legacy,name:'Different'}));
  assert.notEqual(changed.issue.revisionId,loaded.issue.revisionId);
  const next = edit(loaded,'Edited');
  store.write(next,loaded.issue);
  assert.equal(store.load().issue.parentRevisionId,loaded.issue.revisionId);

  const clean = createStore(new MemoryStorage());
  const portable = clean.identify(validatePlan(legacy));
  clean.write(portable);
  assert.deepEqual(clean.identify(validatePlan(legacy)),portable);
  assert.deepEqual(clean.load(),portable);
});

test('legacy survey load has no side effects and can be upgraded before starting a new one', () => {
  const storage = new MemoryStorage();
  const store = createStore(storage);
  assert.equal(store.load(),null);
  const legacy = defaultPlan();
  storage.setItem('scifi.planner.draft.v1',JSON.stringify(legacy));
  assert.deepEqual(store.load(),legacy);
  assert.equal(storage.length,1);
  const upgraded = {...legacy,issue:issueFor()};
  store.write(upgraded);
  const next = survey('New survey');
  store.write(next);
  const afterReload = createStore(storage);
  assert.deepEqual(afterReload.load(),next);
  const previous = afterReload.list().find(row => row.issue.id === upgraded.issue.id);
  assert.deepEqual(afterReload.read(previous.key),upgraded);
  afterReload.write(upgraded);
  assert.deepEqual(store.load(),upgraded);
});

test('an identical file can reopen while a foreign or stale edit must be saved separately', () => {
  const storage = new MemoryStorage();
  const a = createStore(storage), b = createStore(storage);
  const initial = survey();
  a.write(initial);
  b.write(JSON.parse(JSON.stringify(initial)));
  assert.equal(b.list().length,1);
  assert.equal(b.isCurrent(initial.issue),true);
  assert.throws(() => b.write({...initial,name:'Different plan'}),{code:'conflict'});
  assert.throws(() => b.write(edit(initial,'Different plan edited'),initial.issue),{code:'conflict'});
  const visible = b.load();
  const second = edit(initial,'Changed by A');
  a.write(second,initial.issue);
  assert.equal(b.isCurrent(visible.issue),false);
  const pending = edit(visible,'Changed by B');
  assert.throws(() => b.write(pending,visible.issue),{code:'conflict'});
  assert.throws(() => b.write(edit(second,'Skipped predecessor'),initial.issue),{code:'conflict'});
  assert.deepEqual(b.load(),second);
  b.write({...pending,issue:issueFor()});
  assert.equal(a.isCurrent(second.issue),true);
  assert.equal(a.load().name,'Changed by B');
  const savedByA = a.list().find(row => row.issue.id === second.issue.id);
  assert.deepEqual(a.read(savedByA.key),second);
});

test('competing writes to the same revision have distinct records and cannot silently replace each other', () => {
  const storage = new MemoryStorage(), store = createStore(storage);
  const initial = survey();
  store.write(initial);
  const contender = edit(initial,'Other tab');
  const set = storage.setItem.bind(storage);
  storage.setItem = (key, value) => {
    if (key.startsWith('scifi.planner.survey.v2.')) {
      const otherKey = key.slice(0,key.lastIndexOf('.')+1)+'0000000000000000';
      set(otherKey,JSON.stringify(contender));
    }
    set(key,value);
  };
  assert.throws(() => store.write(edit(initial,'My tab'),initial.issue),{code:'conflict'});
  assert.deepEqual(store.load(),contender);
  assert.equal(store.list().length,2);
});

test('failed snapshot or active survey writes leave the previous draft recoverable', () => {
  const storage = new MemoryStorage(), store = createStore(storage);
  const initial = survey();
  store.write(initial);
  const before = [...storage.items];
  const set = storage.setItem.bind(storage);
  for (const prefix of ['scifi.planner.active.', 'scifi.planner.survey.']) {
    storage.setItem = (key,value) => {
      if (key.startsWith(prefix)) throw new Error('Quota exceeded');
      set(key,value);
    };
    assert.throws(() => store.write(survey('New')), /Quota exceeded/);
    assert.deepEqual([...storage.items],before);
    assert.deepEqual(store.load(),initial);
  }
});

test('history retains the last two revisions per ID and a corrupt head leaves recovery accessible', () => {
  const storage = new MemoryStorage(), store = createStore(storage);
  const first = survey();
  store.write(first);
  const second = edit(first,'Revision two');
  store.write(second,first.issue);
  const third = edit(second,'Revision three');
  store.write(third,second.issue);
  assert.deepEqual(store.list().map(item=>item.issue.revision),[3,2]);
  storage.setItem(store.list()[0].key,'corrupt');
  assert.throws(() => store.load());
  assert.equal(store.list().length,1);
  assert.deepEqual(store.read(store.list()[0].key),second);
  assert.throws(() => store.read('scifi.planner.draft.v1'));
});
