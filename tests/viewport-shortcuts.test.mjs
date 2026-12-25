import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../instrument.html', import.meta.url), 'utf8');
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
    resetStats:() => cleared.push('tracks'), imgReset:() => cleared.push('image'),
    ptsRebuild:() => cleared.push('points'), toast() {}, scheduleFrame() {scope.frames++;},
  };
  runInNewContext(reset + '\n' + shortcuts,scope);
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
  scope.$('burst').disabled = true;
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
  assert.equal(scope.$('burst').disabled,false);
  assert.equal(scope.$('burst-progress').textContent,'');
  assert.equal(scope.vox3dDirty,true);
});
