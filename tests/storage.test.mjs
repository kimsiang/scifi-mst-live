import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPlan, validatePlan } from '../planner/model.js';
import { createStore, issueFor } from '../planner/storage.js';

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
  assert.equal(first.datum,'Local XYZ · mm');
  assert.equal(first.state,'draft');
  assert.equal(first.date,new Date().toISOString().slice(0,10));
  const reviewed = issueFor(first,{datum:'Bench B',state:'reviewed'});
  assert.equal(reviewed.revision,2);
  assert.equal(reviewed.state,'reviewed');
  const third = issueFor(reviewed);
  assert.deepEqual(third,{...first,revision:3,datum:'Bench B'});
  const plan = survey();
  for (const patch of [
    {id:'123'}, {id:'abcdefabcdef'}, {revision:0}, {revision:1.5}, {revision:2**53},
    {date:'2025-02-29'}, {date:'2026-1-2'}, {datum:' '}, {datum:'a'.repeat(49)}, {state:'approved'}
  ]) {
    assert.throws(() => validatePlan({...plan,issue:{...first,...patch}}));
  }
  const issue = {...first, date:'2024-02-29',id:'ABCDEF123456'};
  assert.deepEqual(validatePlan({...plan,issue}).issue,issue);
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
