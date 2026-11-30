import { defaultPlan, fromLiveGeometry, makeId, validatePlan } from './model.js';
import { collisions, estimate } from './physics.js';
import { createScene } from './scene.js';
import { createEditor } from './editor.js';
import { createDrawing } from './drawing.js';
import { createExposure } from './exposure.js';

const get = id => document.getElementById(id);
const draftKey = 'scifi.planner.draft.v1';
const groups = ['panels','parts','zones','measurements'];
const history = [];
const notice = get('message');
function message(text, error = false) {
  notice.textContent = text;
  notice.dataset.error = String(error);
  notice.hidden = !text;
}
function readDraft() {
  try {
    const saved = localStorage.getItem(draftKey);
    return saved ? validatePlan(JSON.parse(saved)) : null;
  } catch {
    message('The browser draft could not be opened. You can open a previously saved plan file.', true);
    return null;
  }
}
function getLivePlan() {
  const params = new URLSearchParams(location.search);
  if (params.get('from') !== 'live') return null;
  try {
    const raw = params.get('setup') || sessionStorage.getItem('scifi.planner.live.v1');
    if (!raw) throw Error('Missing setup');
    return fromLiveGeometry(JSON.parse(raw));
  } catch {
    message('The telescope setup could not be transferred. The planner opened its saved draft or baseline layout.', true);
    return null;
  }
}
const draft = readDraft();
let livePlan = getLivePlan();
let plan = draft || livePlan || defaultPlan();
if (livePlan && !draft) {
  message('Loaded the active slab and tracker geometry from the event display.');
  livePlan = null;
}
get('offered-setup').hidden = !livePlan;
if (new URLSearchParams(location.search).get('from') === 'live') {
  window.history.replaceState(null, '', location.pathname + location.hash);
}
let selectedId = plan.panels[0]?.id ?? null;
let page = 'layout';
let pickMode = null;
let firstPoint = null;
let pairResult = null;
let lastKey = '';
let sequence = 0;
let pending = null;
let inFlight = false;
let worker;
let editorPlan = null;
let lastSaved = '';
const formatRate = new Intl.NumberFormat('en', {maximumSignificantDigits:3});
const pendingText = document.createElement('p');
pendingText.className = 'notice';
pendingText.textContent = 'Calculating geometric acceptance…';
get('exposure').before(pendingText);

function autosave() {
  try {
    const json = JSON.stringify(plan);
    if (json !== lastSaved) localStorage.setItem(draftKey, json);
    lastSaved = json;
    get('draft-state').textContent = 'Saved on this device';
  } catch {
    get('draft-state').textContent = 'Use Save plan to keep changes';
  }
}
function itemFor(id) {
  for (const group of groups) {
    const item = plan[group].find(obj => obj.id === id);
    if (item) return {group,item};
  }
  return null;
}
function apply(next, selection = selectedId) {
  try {
    const checked = validatePlan(next);
    history.push({plan,selectedId});
    if (history.length > 12) history.shift();
    plan = checked;
    selectedId = itemFor(selection) ? selection : null;
    pickMode = null;
    firstPoint = null;
    message('');
    autosave();
    render();
    return true;
  } catch (error) {
    message(error.message, true);
    return false;
  }
}
function select(id) {
  if (!itemFor(id)) return;
  pickMode = null;
  firstPoint = null;
  selectedId = id;
  editor.render(plan,selectedId);
  renderScene();
}
const roundMm = value => Math.round(value * 1000) / 1000;
function move(id,coords) {
  const match = itemFor(id);
  if (!match || match.group === 'measurements') return;
  const patch = Object.fromEntries(['x','y','z'].map(k => [k,roundMm(coords[k])]));
  apply({...plan,[match.group]:plan[match.group].map(obj => obj.id === id ? {...obj,...patch} : obj)},id);
}
function pick(mode) {
  if (mode === 'place' && !itemFor(selectedId)) return;
  showPage('layout');
  pickMode = mode;
  firstPoint = null;
  if (mode === 'section' || mode === 'north') setCamera('top');
  renderScene();
  get('scene').scrollIntoView({block:'nearest'});
}
function picked({x,y,z}) {
  if (!pickMode) return;
  const p = [x,y,z].map(roundMm);
  if (pickMode === 'place') {
    const match = itemFor(selectedId);
    if (match) {
      // Position the lower face of an upper-arm panel on the picked surface.
      // The lower-arm top face touches the surface when mounting underneath it.
      const obj = match.item;
      const offset = match.group === 'panels' ? (obj.role === 'upper' ? obj.t/2 : -obj.t/2) : 0;
      move(obj.id,{x:p[0],y:p[1],z:p[2]+offset});
    }
    return;
  }
  if (!firstPoint) {
    firstPoint = p;
    renderScene();
    return;
  }
  const mode = pickMode;
  const a = firstPoint;
  const equal = mode === 'measure' ? p.every((value,i) => a[i] === value) : p[0] === a[0] && p[1] === a[1];
  if (equal) {message('Choose a different second point.',true);return;}
  if (mode === 'measure') {
    const id = makeId('dim');
    apply({...plan,measurements:[...plan.measurements,{id,name:'Set-out dimension '+(plan.measurements.length+1),a,b:p,axis:'free'}]},id);
  } else {
    const patch = mode === 'section' ? {section:[a.slice(0,2),p.slice(0,2)]}
      : {northDeg:Math.atan2(p[0]-a[0],p[1]-a[1]) * 180 / Math.PI};
    if (apply({...plan,drawing:{...plan.drawing,...patch}})) showPage('drawing');
  }
}
const scene = createScene(get('scene'),{onSelect:select,onMove:move,onPick:picked});
const editor = createEditor(get('editor'),{onChange:apply,onSelect:select,onPick:pick,onMessage:text=>message(text)});
const drawing = createDrawing(get('drawing'),{onChange:patch=>apply({...plan,drawing:{...plan.drawing,...patch}}),onPick:pick});
const exposure = createExposure(get('exposure'),{onSettings:patch=>apply({...plan,settings:{...plan.settings,...patch}})});

function renderScene() {
  if (page !== 'layout') return;
  scene.render(plan,{selectedId,showCoverage:get('coverage').checked,pickMode,pairs:pairResult?.pairs ?? []});
  const hint = get('pick-instruction');
  hint.hidden = !pickMode;
  if (!pickMode) return;
  const messages = {
    place:'Click a surface to place the selected item.',
    measure:'Select '+(firstPoint ? 'the second endpoint.' : 'the first endpoint of the dimension.'),
    section:'Select '+(firstPoint ? 'the end of section A–A.' : 'the start of section A–A.'),
    north:firstPoint ? 'Select a point in the north direction.' : 'Select the origin of the north arrow.'
  };
  hint.firstElementChild.textContent = messages[pickMode];
}
function renderConflicts() {
  const panel = get('conflicts');
  const conflicts = collisions(plan);
  panel.hidden = !conflicts.length;
  panel.replaceChildren();
  for (const {panelId,zoneId} of conflicts) {
    const row = document.createElement('div');
    const b = document.createElement('button');
    b.textContent = itemFor(panelId).item.name;
    b.onclick = () => select(panelId);
    row.append(b,document.createTextNode(' touches or enters '+itemFor(zoneId).item.name+'.'));
    panel.append(row);
  }
}
function rateUI() {
  get('panel-count').textContent = String(plan.panels.length);
  get('pair-count').textContent = pairResult ? String(pairResult.pairs.length) : '…';
  get('rate-value').textContent = pairResult ? formatRate.format(pairResult.summedHz)+' Hz' : '…';
  if (page === 'exposure') {
    pendingText.hidden = Boolean(pairResult);
    get('exposure').hidden = !pairResult;
    if (pairResult) exposure.render(plan,pairResult);
  }
  renderScene();
}
function deliver({id,result,error}) {
  if (id === sequence) {
    if (error) message('Exposure calculation failed. '+error,true);
    pairResult = result ?? null;
    rateUI();
  }
}
function pump() {
  if (!pending || inFlight) return;
  const job = pending;
  pending = null;
  if (worker) {
    inFlight = true;
    worker.postMessage(job);
  } else {
    try { deliver({id:job.id,result:estimate(job.input)}); }
    catch (error) { deliver({id:job.id,error:error.message}); }
  }
}
function updateRates() {
  const { intensity, efficiency, transmission } = plan.settings;
  const input = {panels:plan.panels,zones:plan.zones,settings:{intensity,efficiency,transmission}};
  const key = JSON.stringify(input);
  if (key !== lastKey) {
    lastKey = key;
    pairResult = null;
    pending = {id:++sequence,input};
    pump();
  }
  rateUI();
}
try {
  worker = new Worker(new URL('./rate-worker.js',import.meta.url),{type:'module'});
  worker.onmessage = event => { inFlight = false; deliver(event.data); pump(); };
  worker.onerror = () => {
    worker.terminate(); worker = null; inFlight = false; pending = null; lastKey = ''; updateRates();
  };
} catch { /* Synchronous fallback also works when module workers are unavailable. */ }

function render() {
  get('plan-name').value = plan.name;
  get('undo').disabled = !history.length;
  if (editorPlan !== plan || page === 'layout') {
    editor.render(plan,selectedId);
    editorPlan = plan;
  }
  if (page === 'layout') renderConflicts();
  if (page === 'drawing') drawing.render(plan);
  updateRates();
}
function showPage(next) {
  page = next;
  pickMode = null;
  firstPoint = null;
  for (const button of document.querySelectorAll('[data-page]')) {
    const active = button.dataset.page === next;
    if (active) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
    get(button.dataset.page+'-page').hidden = !active;
  }
  render();
}
function setCamera(mode) {
  scene.setCamera(mode);
  for (const btn of document.querySelectorAll('[data-camera]')) btn.setAttribute('aria-pressed',String(btn.dataset.camera === mode));
}
document.querySelectorAll('[data-page]').forEach(b => b.onclick = () => showPage(b.dataset.page));
document.querySelectorAll('[data-camera]').forEach(b => b.onclick = () => setCamera(b.dataset.camera));
get('fit').onclick = () => {scene.reset(); setCamera('orbit');};
get('minus').onclick = () => scene.zoom(1/1.22);
get('plus').onclick = () => scene.zoom(1.22);
get('coverage').onchange = renderScene;
get('see-rates').onclick = () => {showPage('exposure');get('exposure-tab').focus();};
function cancelPick() {pickMode=null; firstPoint=null; renderScene();}
get('cancel-pick').onclick = cancelPick;
document.addEventListener('keydown',e=>{if(e.key==='Escape' && pickMode) cancelPick();});
get('plan-name').onchange = event => {
  if (event.target.value.trim() !== plan.name && !apply({...plan,name:event.target.value})) event.target.value = plan.name;
};
get('undo').onclick = () => {
  if (!history.length) return;
  ({plan,selectedId} = history.pop());
  cancelPick(); message(''); autosave(); render();
};
get('new-plan').onclick = () => {
  const empty = {version:1, name:'Untitled survey', panels:[], parts:[], zones:[], measurements:[],
    settings:{intensity:70, efficiency:1, transmission:1, days:1}, drawing:{section:[[-500,0],[500,0]],northDeg:0}};
  if (apply(empty,null)) {
    scene.reset();
    showPage('layout');
    get('plan-name').focus();
    get('plan-name').select();
    message('Started an empty plan. Add detectors or import a structure. Undo edit restores your previous layout.');
  }
};
get('open-plan').onclick = () => get('plan-file').click();
get('plan-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 16*1024*1024) throw Error('Plan file exceeds 16 MiB.');
    const replacement = validatePlan(JSON.parse(await file.text()));
    if (apply(replacement,replacement.panels[0]?.id)) {
      scene.reset();
      showPage('layout');
      message('Opened '+file.name+'.');
    }
  } catch (error) { message('Could not open plan. '+error.message,true); }
};
get('save-plan').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(plan,null,2)+'\n'],{type:'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = (plan.name.replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(0,90) || 'scifi')+'.plan.json';
  document.body.append(link); link.click(); link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
  message('Saved a portable plan with geometry, exposure settings and drawing preferences.');
};
get('use-live').onclick = () => {
  if (livePlan && apply(livePlan,livePlan.panels[0]?.id)) {
    livePlan = null; get('offered-setup').hidden = true; scene.reset(); showPage('layout');
    message('Loaded the active telescope. Undo edit restores your previous layout.');
  }
};
get('dismiss-live').onclick = () => {livePlan=null;get('offered-setup').hidden=true;};
if (!draft && notice.dataset.error !== 'true') autosave();
else if (draft) get('draft-state').textContent = 'Saved on this device';
render();
