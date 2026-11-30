import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveDisplay } from '../planner/live-display.js';

function fixture(t) {
  const window = new EventTarget();
  const location = new URL('https://example.test/muons/planner/#events');
  const frames = [], messages = [], received = [];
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
    onApply:(pair,origin,setup) => {context.inspection.parameters = setup;live.show(context);}});
  function receive(data,{source=frames.at(-1).contentWindow,origin=location.origin}={}) {
    window.dispatchEvent(Object.assign(new Event('message'),{source,origin,data}));
  }
  return {context,live,frames,messages,received,applyButton,receive};
}
const event = {seed:2345,truth:[[0,0,0],[1,2,3]],hits:[[4,5,6]],
  fits:[[[1,2,3],[4,5,6]]],poca:[1,-1,2],tries:4};

test('translate native events, suspend hidden frames and seek without replacing the camera', t => {
  const {context,live,frames,messages,received,receive} = fixture(t);
  live.show(context);
  const frame = frames[0];
  assert.equal(new URL(frame.src).pathname,'/muons/instrument.html');
  assert.equal(new URL(frame.src).searchParams.get('primary'),'1');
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
