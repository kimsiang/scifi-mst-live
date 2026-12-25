import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../instrument.html', import.meta.url), 'utf8');
const batches = html.slice(html.indexOf('const BATCH_TIME_MS'), html.indexOf('function rebuildAll()'));
const toggle = html.slice(html.indexOf("$('burst').onclick"), html.indexOf("$('reset').onclick"));
const reset = html.slice(html.indexOf("$('reset').onclick"), html.indexOf("$('imgHide').onclick"));
const shortcuts = html.slice(html.indexOf("document.addEventListener('DOMContentLoaded'"), html.indexOf('function loop(now)'));

function fixture(portable) {
  const controls = {}, clicks = [], prompts = [], cleared = [];
  function element(id) {
    const node = new EventTarget();
    node.setAttribute = (key, value) => {node[key] = value;};
    node.click = () => {clicks.push(id); node.onclick?.();};
    return node;
  }
  const $ = id => controls[id] ??= element(id);
  const document = new EventTarget();
  const canvas = portable ? $('fallback') : $('stage');
  document.querySelector = selector => selector === '#portable-stage canvas' && portable ? canvas : null;
  document.querySelectorAll = selector => selector === '[data-cam]' ? ['iso','side','end','top'].map($) : [];
  document.activeElement = canvas;
  const scope = {
    document, $, window:{confirm(message) {prompts.push(message); return scope.approved;}},
    approved:false, burst:{size:5000}, warmupTrials:200, vox3dDirty:false, frames:0,
    P:{burst:5000}, nf:n=>n.toLocaleString('en-US'), playing:false,
    setPlaying(value) {scope.playing = value;},
    resetStats:() => cleared.push('tracks'), imgReset:() => cleared.push('image'),
    ptsRebuild:() => cleared.push('points'), toast() {}, scheduleFrame() {scope.frames++;},
  };
  runInNewContext([batches,reset,shortcuts].join('\n'),scope);
  document.dispatchEvent(new Event('DOMContentLoaded'));
  function key(key, options = {}) {
    const event = Object.assign(new Event('keydown',{cancelable:true}),{key},options);
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {canvas, clicks, key, scope, prompts, cleared};
}

for (const portable of [false,true]) {
  test((portable ? 'portable' : 'WebGL') + ' shortcuts require explicit canvas focus', () => {
    const {canvas, clicks, key, scope, prompts} = fixture(portable);
    assert.equal(canvas['aria-describedby'],'stage-shortcuts');
    assert.match(canvas['aria-keyshortcuts'],/Space N B R M/);
    scope.document.activeElement = scope.$('play');
    for (const k of [' ', 'n', 'b', 'r', '1']) assert.equal(key(k),false);
    assert.deepEqual(prompts,[]);
    scope.document.activeElement = canvas;
    for (const modifier of ['ctrlKey','metaKey','altKey','shiftKey','isComposing']) {
      assert.equal(key('n',{[modifier]:true}),false);
    }
    assert.equal(key(' ',{repeat:true}),true);
    assert.equal(key('Tab'),false);
    assert.equal(key('ArrowLeft'),false);
    assert.deepEqual(clicks,[]);
    for (const k of [' ', 'N', 'b', 'm', '1', '2', '3', '4']) assert.equal(key(k),true);
    assert.deepEqual(clicks,['play','step','burst','sound','iso','side','end','top']);
    assert.equal(scope.frames,8);
    assert.equal(key('c'),!portable);
    scope.$('sh_vox').disabled = true;
    assert.equal(key('v'),false);
  });
}

test('cancel keeps accumulated data and confirmation clears the burst and reconstructed image', () => {
  const {key, scope, prompts, cleared} = fixture(false);
  scope.$('burst').textContent = 'Stop and keep tracks';
  scope.$('burst-progress').textContent = '500 / 5,000';
  key('r');
  assert.equal(prompts.length,1);
  assert.deepEqual(cleared,[]);
  assert.equal(scope.burst.size,5000);
  assert.equal(scope.warmupTrials,200);
  assert.equal(scope.$('burst-progress').textContent,'500 / 5,000');
  scope.approved = true;
  scope.$('reset').click();
  assert.equal(prompts.length,2);
  assert.deepEqual(cleared,['tracks','image','points']);
  assert.equal(scope.burst,null);
  assert.equal(scope.warmupTrials,0);
  assert.equal(scope.$('burst').textContent,'Accumulate 5,000 tracks');
  assert.equal(scope.$('burst-progress').textContent,'');
  assert.equal(scope.vox3dDirty,true);
});

function batchFixture() {
  const f = fixture(true);
  const {scope} = f;
  Object.assign(scope,{
    primary:true, geometryPending:false, burst:null, now:0, accept:false,
    S:{gen:400, acc:30}, ST:{n:30}, CAP:500000, IMG:{dirty:false},
    performance:{now:()=>scope.now}, G:{}, SFX:{tick(){},done(){}},
    SIM:{simulate() {scope.now += 1; return scope.accept;}},
    account(ok) {
      scope.S.gen++;
      if (ok) {scope.ST.n++; scope.S.acc++;}
    }
  });
  runInNewContext(toggle,scope);
  scope.$('burst').click();
  return f;
}

test('stopping with B preserves existing and new tracks, then allows another batch', () => {
  const {scope,key,cleared} = batchFixture();
  scope.playing = scope.accept = true;
  scope.advanceSimulation();
  assert.equal(scope.$('burst').textContent,'Stop and keep tracks');
  assert.equal(scope.ST.n,37);
  key('b');
  assert.equal(scope.playing,false);
  assert.equal(scope.burst,null);
  assert.equal(scope.IMG.dirty,true);
  assert.equal(scope.vox3dDirty,true);
  assert.match(scope.$('burst-progress').textContent,/7 \/ 5,000 accepted tracks · 7 trials/);
  assert.deepEqual(cleared,[]);
  key('b');
  scope.advanceSimulation();
  assert.equal(scope.ST.n,44);
  assert.equal(scope.burst.firstTrack,37);
});

test('empty and low-yield simulations have distinct trial ceilings and preserve prior work', () => {
  const {scope} = batchFixture();
  scope.S.gen += 5000;
  scope.advanceSimulation();
  assert.match(scope.$('burst-status').textContent,/Low acceptance.*light yield.*threshold/);
  scope.S.gen = scope.burst.firstTrial + 49998;
  scope.advanceSimulation();
  assert.equal(scope.burst,null);
  assert.equal(scope.ST.n,30);
  assert.match(scope.$('burst-progress').textContent,/50,000 trials/);
  scope.runBurst(1000);
  scope.account(true);
  scope.S.gen = scope.burst.firstTrial + 99999;
  scope.advanceSimulation();
  assert.equal(scope.burst,null);
  assert.equal(scope.ST.n,31);
  assert.match(scope.$('burst-status').textContent,/Trial limit/);
});

test('active-time ceiling, normal completion and storage capacity end a batch cleanly', () => {
  const {scope} = batchFixture();
  scope.now = 120000;
  scope.advanceSimulation();
  assert.equal(scope.burst,null);
  assert.match(scope.$('burst-status').textContent,/Two-minute/);
  scope.accept = true;
  scope.runBurst(2);
  scope.advanceSimulation();
  assert.equal(scope.ST.n,32);
  assert.equal(scope.burst,null);
  assert.match(scope.$('burst-status').textContent,/complete/);
  scope.CAP = 34;
  scope.runBurst(5000);
  scope.advanceSimulation();
  assert.equal(scope.ST.n,34);
  assert.equal(scope.burst,null);
  assert.match(scope.$('burst-status').textContent,/full/);
});

test('graphics loss freezes a queued frame and preserves the batch until the portable view paints', () => {
  const {scope,cleared} = batchFixture();
  scope.playing = scope.accept = true;
  scope.advanceSimulation();
  const graphics = {getContext:()=>({isContextLost:()=>true}),dispose() {}};
  let painted;
  Object.assign(scope, {
    ready3d:true, changedSetup:false, canRun:()=>true, frame:1, renderer:graphics, controls:graphics,
    anim:{}, camAnim:{}, curCam:'iso', tab:'det', lastShown:{seed:20261001},
    startFallback(callback) {painted = callback;},
    bindShortcuts() {}, fitCamera() {}
  });
  const loop = html.slice(html.indexOf('function loop(now)'), html.indexOf('/* sound controls */'));
  const recovery = html.slice(html.indexOf('function recoverDetector('), html.indexOf('function init3d('));
  const replay = html.slice(html.indexOf('function selectedTrace()'), html.indexOf('function announceStep()'));
  scope.$('log').querySelector = () => ({nextElementSibling:{}});
  runInNewContext(loop + replay + recovery,scope);
  scope.loop(400);
  assert.equal(scope.ST.n,37);
  scope.recoverDetector({preventDefault() {}});
  assert.equal(scope.playing,false);
  assert.equal(scope.burst,null);
  assert.equal(scope.ST.n,37);
  assert.deepEqual(cleared,[]);
  assert.equal(scope.$('play').disabled,true);
  assert.equal(scope.$('step').disabled,true);
  assert.equal(scope.$('previous').disabled,true);
  assert.equal(scope.$('burst').disabled,true);
  painted();
  assert.equal(scope.$('play').disabled,false);
  assert.equal(scope.$('step').disabled,false);
  assert.equal(scope.$('previous').disabled,false);
  assert.equal(scope.$('burst').disabled,false);
  assert.equal(scope.playing,false);
});
