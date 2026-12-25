import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveDisplay } from '../planner/live-display.js';

function fixture(t, apply) {
  const window = new EventTarget();
  const location = new URL('https://example.test/muons/planner/#events');
  const frames = [], messages = [], received = [], pendingStates = [];
  const document = {createElement() {
    return {remove() { this.removed = true; },contentWindow:{postMessage(data,origin) {
      assert.equal(origin,location.origin);
      messages.push(data);
    }}};
  }};
  Object.assign(globalThis,{window,document,location});
  t.after(() => { for (const key of ['window','document','location']) delete globalThis[key]; });
  const applyButton = new EventTarget(), status = {};
  const context = {pair:{upperId:'a',lowerId:'b'},
    inspection:{supported:true,origin:[100,20,-40],parameters:{gap:160}},seed:2345,event:null};
  const live = createLiveDisplay({host:{append(frame) {frames.push(frame);}}, status, applyButton,
    describe:() => context,onEvent:(event,pair) => received.push([event,pair]),
    onPending:state => pendingStates.push(state),
    onApply:(pair,origin,setup) => {
      if (apply) return apply(context,setup);
      context.inspection.parameters = setup;
      live.show(context);
    }});
  function receive(data,{source=frames.at(-1).contentWindow,origin=location.origin}={}) {
    window.dispatchEvent(Object.assign(new Event('message'),{source,origin,data}));
  }
  return {context,live,frames,messages,received,applyButton,receive,status,pendingStates};
}
const event = {seed:2345,truth:[[0,0,0],[1,2,3]],hits:[[4,5,6]],
  fits:[[[1,2,3],[4,5,6]]],poca:[1,-1,2],tries:4};

test('translate native events, suspend hidden frames and seek without replacing the camera', t => {
  const {context,live,frames,messages,received,receive} = fixture(t);
  live.show(context);
  const frame = frames[0];
  assert.equal(new URL(frame.src).pathname,'/muons/instrument.html');
  assert.equal(new URL(frame.src).searchParams.get('primary'),'1');
  assert.equal(new URL(frame.src).searchParams.get('upperId'),context.pair.upperId);
  assert.equal(new URL(frame.src).searchParams.get('lowerId'),context.pair.lowerId);
  receive({type:'scifi:instrument-ready'});
  const data = {type:'scifi:live-event',event,seed:event.seed,changed:false};
  receive(data,{origin:'https://other.test'});
  receive(data,{source:{}});
  receive(data);
  assert.deepEqual(received,[[{...event,truth:[[100,20,-40],[101,22,-37]],
    hits:[[104,25,-34]],fits:[[[101,22,-37],[104,25,-34]]],poca:[101,19,-38]},context.pair]]);
  live.hide(); receive(data);
  assert.equal(received.length,1);
  assert.deepEqual(messages.at(-1),{type:'scifi:live-active',active:false});
  live.show({...context,seed:54,event:{tries:2}});
  assert.equal(frames.length,1);
  assert.deepEqual(messages.slice(-2),[{type:'scifi:live-seek',seed:54,tries:2},{type:'scifi:live-active',active:true}]);
  receive(data);
  assert.equal(received.length,1);
  // A geometric ray can have the same numerical seed as the native event.
  // Re-entering Instrument must still publish a fibre event to the survey.
  live.hide();
  live.show({...context,seed:54,event:null});
  assert.deepEqual(messages.at(-2),{type:'scifi:live-seek',seed:54,tries:undefined});
});

test('apply native edits in place and reject stale frames after a new survey geometry', t => {
  const {context,live,frames,messages,received,receive,applyButton} = fixture(t);
  live.show(context);
  const initial = frames[0];
  receive({type:'scifi:instrument-ready'});
  receive({type:'scifi:live-dirty',dirty:true});
  receive({type:'scifi:live-event',event,seed:event.seed,changed:true});
  assert.equal(received.length,0);
  assert.equal(applyButton.hidden,false);
  applyButton.dispatchEvent(new Event('click'));
  assert.deepEqual(messages.at(-1),{type:'scifi:request-setup'});
  receive({type:'scifi:apply-setup',setup:{gap:250}});
  assert.equal(context.inspection.parameters.gap,250);
  assert.deepEqual(messages.at(-1),{type:'scifi:live-applied'});
  receive({type:'scifi:live-dirty',dirty:false});
  assert.equal(applyButton.hidden,true);
  assert.equal(frames.length,1);
  live.hide();
  context.inspection.origin = [0,0,0];
  live.show(context);
  assert.equal(initial.removed,true);
  assert.equal(frames.length,2);
  receive({type:'scifi:live-event',event,seed:event.seed},{source:initial.contentWindow});
  assert.equal(received.length,0);
});

test('replacing a different run requires an explicit choice with its counts', t => {
  const {live,frames,context} = fixture(t);
  live.show(context);
  const frame = frames[0];
  frame.readRunTotals = () => ({tracks:1001,trials:8944,points:829});
  const original = live.navigation(context.pair,context.inspection);
  live.hide();
  assert.ok(live.show(structuredClone(context)));
  live.hide();
  const changed = {...context,inspection:{...context.inspection,origin:[0,0,0]}};
  window.confirm = message => {
    assert.match(message,/1,001 tracks, 8,944 trials and 829 image points/);
    return false;
  };
  assert.equal(live.show(changed),false);
  assert.equal(frame.removed,undefined);
  assert.equal(live.navigation(context.pair,context.inspection),original);
  assert.equal(live.navigation(context.pair,changed.inspection),undefined);
  window.confirm = () => true;
  assert.ok(live.show(changed));
  assert.equal(frame.removed,true);
  assert.equal(frames.length,2);
  assert.equal(live.navigation(context.pair,context.inspection),undefined);
});

test('take the final visible muon before the survey handles input', t => {
  const {context,live,frames,received,receive} = fixture(t);
  live.show(context);
  receive({type:'scifi:live-event',event,seed:event.seed});
  const final = {...event,seed:event.seed + 1};
  frames[0].readSurveySelection = () => final;
  live.hide();
  assert.deepEqual(received.map(([muon]) => muon.seed),[event.seed,final.seed]);
  receive({type:'scifi:live-event',event:final,seed:final.seed});
  assert.equal(received.length,2);
  live.show({...context,event:final,seed:final.seed});
  live.hide();
  assert.equal(received.length,2);
});

test('protect edits even before the dirty message and ignore queued changes after discard', t => {
  const {context,live,frames,receive,received,messages,pendingStates} = fixture(t);
  live.show(context);
  const initial = frames[0];
  receive({type:'scifi:instrument-ready'});
  let edited = true;
  initial.readSurveyPending = () => edited;
  assert.equal(live.pending(),true);
  receive({type:'scifi:live-dirty',dirty:false});
  receive({type:'scifi:live-event',event,changed:false});
  assert.equal(received.length,0);
  live.hide();
  live.show({...context,pair:{upperId:'c',lowerId:'b'}});
  assert.equal(frames.length,1);
  assert.equal(initial.removed,undefined);
  live.show(context);
  assert.equal(messages.some(m => m.type === 'scifi:live-seek'),false);
  assert.deepEqual(pendingStates,[true]);
  edited = false;
  receive({type:'scifi:live-dirty',dirty:true});
  assert.equal(live.pending(),false);
  edited = true;
  live.hide();
  assert.deepEqual(pendingStates,[true,false,true]);
  live.discard();
  assert.equal(initial.removed,true);
  live.show(context);
  receive({type:'scifi:live-dirty',dirty:true},{source:initial.contentWindow});
  assert.equal(live.pending(),false);
  assert.deepEqual(pendingStates,[true,false,true,false]);
});

test('apply in a hidden frame, then seek the survey event using the new geometry', t => {
  const {context,live,frames,receive,received,messages,applyButton,pendingStates} =
    fixture(t,(context,setup) => {context.inspection.parameters = setup;});
  live.show(context);
  receive({type:'scifi:instrument-ready'});
  receive({type:'scifi:live-dirty',dirty:true});
  live.hide();
  applyButton.dispatchEvent(new Event('click'));
  assert.deepEqual(messages.at(-1),{type:'scifi:request-setup'});
  receive({type:'scifi:apply-setup',setup:{gap:250}});
  assert.equal(context.inspection.parameters.gap,250);
  assert.deepEqual(messages.at(-1),{type:'scifi:live-applied'});
  assert.equal(applyButton.disabled,true);
  receive({type:'scifi:live-dirty',dirty:false,applied:true});
  receive({type:'scifi:live-event',event,changed:false});
  assert.equal(received.length,0);
  assert.deepEqual(pendingStates,[true,false]);
  live.show({...context,event});
  assert.equal(frames.length,1);
  assert.deepEqual(messages.slice(-2),[{type:'scifi:live-seek',seed:event.seed,tries:event.tries},
    {type:'scifi:live-active',active:true}]);
  receive({type:'scifi:live-event',event:{...event,tries:1},changed:false});
  assert.equal(received.length,0);
  receive({type:'scifi:live-event',event,changed:false});
  assert.equal(received.length,1);
});

test('retain hidden settings on failed apply and allow retry with a newer edit still pending', t => {
  let reject = true;
  const {context,live,frames,receive,messages,applyButton,pendingStates,status} = fixture(t,(context,setup) => {
    if (reject) throw Error('Setup rejected.');
    context.inspection.parameters = setup;
  });
  live.show(context);
  receive({type:'scifi:instrument-ready'});
  receive({type:'scifi:live-dirty',dirty:true});
  live.hide();
  applyButton.dispatchEvent(new Event('click'));
  receive({type:'scifi:apply-setup',setup:{gap:260}});
  assert.equal(status.textContent,'Setup rejected.');
  assert.equal(live.pending(),true);
  assert.equal(applyButton.disabled,false);
  assert.equal(messages.some(m => m.type === 'scifi:live-applied'),false);
  assert.deepEqual(pendingStates,[true]);
  reject = false;
  applyButton.dispatchEvent(new Event('click'));
  receive({type:'scifi:apply-setup',setup:{gap:260}});
  receive({type:'scifi:live-dirty',dirty:false,applied:false});
  assert.equal(applyButton.disabled,true);
  receive({type:'scifi:live-dirty',dirty:true,applied:true});
  assert.equal(live.pending(),true);
  assert.equal(applyButton.disabled,false);
  assert.deepEqual(pendingStates,[true]);
  live.show(context);
  assert.equal(frames.length,1);
  assert.equal(context.inspection.parameters.gap,260);
});
