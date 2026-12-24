import { defaultPlan, fromLiveGeometry, makeId, overlayInstrumentSetup, validatePlan } from './model.js';
import { collisions, estimate } from './physics.js';
import { clearanceEnvelope } from './clearance.js';
import { createScene } from './scene.js';
import { createEditor } from './editor.js';
import { createDrawing } from './drawing.js';
import { createExposure } from './exposure.js';
import { createEvents } from './events.js';
import { createLiveDisplay } from './live-display.js';

const get = id => document.getElementById(id);
const draftKey = 'scifi.planner.draft.v1';
const groups = ['panels','parts','zones','measurements'];
const history = [];
const notice = get('message');
const fileMenu = get('survey-file');
const fileTrigger = get('survey-trigger');
function closeFileMenu(restoreFocus = false) {
  if (!fileMenu.open) return;
  fileMenu.open = false;
  if (restoreFocus) fileTrigger.focus();
}
document.addEventListener('pointerdown', e => {
  if (!fileMenu.contains(e.target)) closeFileMenu();
});
document.addEventListener('focusin', e => {
  if (!fileMenu.contains(e.target)) closeFileMenu();
});
window.addEventListener('blur', () => {
  requestAnimationFrame(() => {
    if (document.activeElement?.tagName === 'IFRAME') closeFileMenu();
  });
});
document.querySelector('.skip-link').addEventListener('click', e => {
  e.preventDefault();
  get('workspace-content').focus();
});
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
let overlaps = false;
let lastKey = '';
let sequence = 0;
let pending = null;
let inFlight = false;
let worker;
let editorPlan = null;
let lastSaved = '';
let eventFrame = {event:null,layers:{},pair:null};
let preferredDisplay = 'instrument';
let nativeVisible = false;
let renderedPairOptions = '';
const views = {
  events: {title:'Event display',description:'Inspect simulated muon tracks, detector hits and reconstruction in the survey geometry.'},
  layout: {title:'Deployment layout',description:'Position detector arms, structures and inspection regions in survey coordinates.'},
  exposure: {title:'Exposure forecast',description:'Estimate coincidence rates and counts for the selected deployment duration.'},
  drawing: {title:'Field drawing',description:'Set the plan and section scales, annotate the deployment and export the field sheet.'}
};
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
      const offset = match.group === 'panels'
        ? (obj.role === 'upper' ? 1 : -1) * clearanceEnvelope(obj,plan).t / 2 : 0;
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
const exposure = createExposure(get('exposure'),{
  onSettings:patch=>apply({...plan,settings:{...plan.settings,...patch}}),
  onInspectPair:(upperId,lowerId)=>openEvents({upperId,lowerId})
});
const events = createEvents(get('events'),{
  transportHost:get('event-transport'),
  onFrame(event,layers,pair) {
    const old = eventFrame.pair;
    eventFrame = {event,layers,pair};
    renderScene();
    if (page === 'events' && pair && (pair.upperId !== old?.upperId || pair.lowerId !== old?.lowerId)) {
      queueMicrotask(syncDisplay);
    }
  },
  onEdit(pair) {
    showPage('layout');
    if (pair) select(pair.upperId);
  },
  onExposure:()=>showPage('exposure'),
  onDrawing:()=>showPage('drawing'),
  onDetail:() => chooseDisplay('instrument'),
  onMarkROI(event) {
    if (!event?.reconstructed || !event.poca?.every(Number.isFinite)) return;
    const [x,y,z] = event.poca.map(roundMm);
    const id = makeId('roi');
    const zone = {id,name:'PoCA inspection '+(plan.zones.filter(z=>z.kind==='roi').length+1),
      kind:'roi',x,y,z,w:50,d:50,h:50};
    if (apply({...plan,zones:[...plan.zones,zone]},id)) {
      showPage('layout');
      message('Added a 50 mm inspection cube at the fitted PoCA. You can edit its size and position.');
    }
  }
});
function openEvents(pair) {
  if (pair) events.preparePair(pair.upperId,pair.lowerId);
  showPage('events');
  get('events-tab').focus();
}
const live = createLiveDisplay({
  host:get('live-display'), status:get('live-status'), applyButton:get('apply-live-setup'),
  describe:() => events.describeInstrument(),
  onEvent:(event,pair) => events.adoptInstrumentEvent(event,pair),
  onApply(pair,origin,setup) {
    const updated = overlayInstrumentSetup(plan,pair.upperId,pair.lowerId,setup,origin);
    if (!apply(updated,pair.upperId)) throw Error('Could not apply the instrument geometry.');
    message('Applied the instrument settings to the survey. Undo edit is available in Layout.');
  }
});
function chooseDisplay(mode) {
  preferredDisplay = mode;
  syncDisplay();
}
get('instrument-mode').onclick = () => chooseDisplay('instrument');
get('survey-mode').onclick = () => chooseDisplay('survey');
get('live-pair').onchange = e => {
  events.preparePair(...JSON.parse(e.target.value));
  syncDisplay();
};
function showPairSelector(pair) {
  const pairs = candidatePairs();
  get('live-pair-label').hidden = pairs.length < 2;
  if (pairs.length < 2) return;
  const names = new Map(plan.panels.map(p => [p.id,p.name]));
  const options = pairs.map(({upperId,lowerId}) => [JSON.stringify([upperId,lowerId]),names.get(upperId)+' / '+names.get(lowerId)]);
  const key = JSON.stringify(options);
  const select = get('live-pair');
  if (key !== renderedPairOptions) {
    select.replaceChildren(...options.map(([value,label]) => new Option(label,value)));
    renderedPairOptions = key;
  }
  select.value = JSON.stringify([pair.upperId,pair.lowerId]);
}
function syncDisplay() {
  const viewingEvents = page === 'events';
  const context = viewingEvents ? events.describeInstrument() : null;
  const available = Boolean(context?.inspection.supported && !context.blocked);
  nativeVisible = viewingEvents && preferredDisplay === 'instrument' && available;
  document.body.classList.toggle('instrument-primary',nativeVisible);
  get('display-switch').hidden = !viewingEvents;
  get('instrument-mode').disabled = !available;
  get('instrument-mode').title = available ? 'Open the fibre-level detector'
    : context?.blocked || context?.inspection.reason || 'Select an upper and lower detector in Layout.';
  get('instrument-mode').setAttribute('aria-pressed',String(nativeVisible));
  get('survey-mode').setAttribute('aria-pressed',String(viewingEvents && !nativeVisible));
  get('live-display').hidden = !nativeVisible;
  get('scene-page').hidden = page !== 'layout' && !(viewingEvents && !nativeVisible);
  if (nativeVisible) {
    events.setActive(false);
    showPairSelector(context.pair);
    live.show(context);
  } else {
    if (viewingEvents && !available) live.discard(); else live.hide();
    events.setActive(viewingEvents);
  }
}

function renderScene() {
  if (nativeVisible) return;
  const inspecting = page === 'events';
  if (!inspecting && page !== 'layout') return;
  const {event,layers,pair} = eventFrame;
  scene.render(plan,{selectedId:inspecting ? null : selectedId, showCoverage:get('coverage').checked,
    showClearance:get('clearance').checked,
    pickMode:inspecting ? null : pickMode, readOnly:inspecting,
    pairs:inspecting ? (pair ? [pair] : []) : pairResult?.pairs ?? [],
    event:inspecting ? event : null, layers});
  if (inspecting) {
    const key = get('event-key');
    const geometric = event?.source === 'geometry' || event?.status === 'Geometric panel crossings';
    key.querySelector('[data-key-label]').textContent = geometric ? 'Panel crossings' : 'Fibre clusters';
    for (const swatch of key.querySelectorAll('[data-layer]')) {
      const layer = swatch.dataset.layer;
      swatch.hidden = layers[layer] === false || (geometric && (layer === 'poca' || layer === 'fits'));
    }
  }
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
  overlaps = conflicts.some(c => c.otherPanelId);
  const messages = [];
  panel.hidden = !conflicts.length;
  panel.replaceChildren();
  for (const {panelId,zoneId,otherPanelId} of conflicts) {
    const row = document.createElement('div');
    const b = document.createElement('button');
    const first = itemFor(panelId).item.name;
    const other = itemFor(zoneId ?? otherPanelId).item.name;
    const detail = first + (otherPanelId ? ' overlaps ' : ' touches or enters ') + other + '.';
    messages.push(detail);
    b.textContent = 'Review in Layout';
    b.setAttribute('aria-label', 'Review ' + first + ' in Layout');
    b.onclick = () => {
      showPage('layout');
      select(panelId);
      get('scene').querySelector('canvas').focus();
    };
    row.append(document.createTextNode(detail + ' '), b);
    panel.append(row);
  }
  return messages;
}
function candidatePairs() {
  if (pairResult) return pairResult.pairs;
  const lower = plan.panels.filter(p=>p.role==='lower');
  return plan.panels.filter(p=>p.role==='upper').flatMap(u=>
    lower.filter(l=>l.z < u.z).map(l=>({upperId:u.id,lowerId:l.id})));
}
function rateUI() {
  events.update(plan,candidatePairs());
  syncDisplay();
  get('panel-count').textContent = String(plan.panels.length);
  get('pair-count').textContent = String(candidatePairs().length);
  get('rate-value').textContent = overlaps ? 'On hold' : pairResult ? formatRate.format(pairResult.summedHz)+' Hz' : '…';
  if (page === 'exposure') {
    pendingText.hidden = Boolean(pairResult);
    pendingText.textContent = overlaps ? 'Resolve the detector overlap in Layout to calculate exposure.' : 'Calculating geometric acceptance…';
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
  if (overlaps) {
    // Discard results in flight so an old valid total cannot reappear.
    sequence++;
    lastKey = '';
    pairResult = pending = null;
    rateUI();
    return;
  }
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
  get('survey-label').textContent = plan.name;
  fileTrigger.setAttribute('aria-label','Survey file: '+plan.name);
  get('undo').disabled = !history.length;
  if (editorPlan !== plan || page === 'layout') {
    editor.render(plan,selectedId);
    editorPlan = plan;
  }
  const conflicts = renderConflicts();
  if (page === 'drawing') drawing.render(plan,conflicts);
  updateRates();
}
function showPage(next, recordNavigation = true) {
  if (!Object.hasOwn(views,next)) next = 'layout';
  closeFileMenu();
  const {title,description} = views[next];
  document.title = title+' · SciFi Muography';
  get('title').textContent = title;
  get('view-description').textContent = description;
  page = next; pickMode = null; firstPoint = null;
  if (recordNavigation && location.hash !== '#'+next) window.history.pushState(null,'','#'+next);
  for (const button of document.querySelectorAll('[data-page]')) {
    if (button.dataset.page === next) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  get('exposure-page').hidden = next !== 'exposure';
  get('drawing-page').hidden = next !== 'drawing';
  get('scene-page').setAttribute('aria-labelledby',next+'-tab');
  get('events').hidden = next !== 'events';
  get('editor').hidden = next !== 'layout';
  get('workspace-inspector').setAttribute('aria-label',next === 'events' ? 'Event inspector' : 'Layout editor');
  get('scene-title').textContent = next === 'events' ? 'Event display' : 'Survey volume';
  get('layout-key').hidden = next !== 'layout';
  get('event-key').hidden = next !== 'events';
  get('event-transport').hidden = next !== 'events';
  get('see-events').hidden = next === 'events';
  if (next !== 'events') events.setActive(false);
  render();
}
window.addEventListener('hashchange',()=>showPage(location.hash.slice(1),false));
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
get('clearance').onchange = renderScene;
get('see-events').onclick = () => {
  const pairs = candidatePairs();
  openEvents(pairs.find(p=>p.upperId===selectedId || p.lowerId===selectedId));
};
get('see-rates').onclick = () => {showPage('exposure');get('exposure-tab').focus();};
function cancelPick() {pickMode=null; firstPoint=null; renderScene();}
get('cancel-pick').onclick = cancelPick;
document.addEventListener('keydown',e => {
  if (e.key !== 'Escape') return;
  if (fileMenu.open) closeFileMenu(true);
  else if (pickMode) cancelPick();
});
get('plan-name').onkeydown = e => {
  if (e.key === 'Enter') fileTrigger.focus();
};
get('plan-name').onchange = event => {
  if (event.target.value.trim() !== plan.name && !apply({...plan,name:event.target.value})) event.target.value = plan.name;
};
get('undo').onclick = () => {
  if (!history.length) return;
  ({plan,selectedId} = history.pop());
  cancelPick(); message(''); autosave(); render();
};
function replaceSurvey(next) {
  if (drawing.sectionPending() && !confirm('Discard the unapplied section coordinates and replace the survey?')) return false;
  if (!apply(next,next.panels[0]?.id ?? null)) return false;
  drawing.reset();
  scene.reset();
  showPage('layout');
  events.reset();
  return true;
}
get('new-plan').onclick = () => {
  const empty = {version:1, name:'Untitled survey', panels:[], parts:[], zones:[], measurements:[],
    settings:{intensity:70, efficiency:1, transmission:1, days:1}, drawing:{section:[[-500,0],[500,0]],northDeg:0}};
  if (replaceSurvey(empty)) {
    fileMenu.open = true;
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
    if (replaceSurvey(replacement)) {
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
  closeFileMenu(true);
  message('Saved a portable plan with geometry, exposure settings and drawing preferences.');
};
get('use-live').onclick = () => {
  if (!livePlan) return;
  if (replaceSurvey(livePlan)) {
    livePlan = null; get('offered-setup').hidden = true;
    message('Loaded the active telescope. Undo edit restores your previous layout.');
  }
};
get('dismiss-live').onclick = () => {livePlan=null;get('offered-setup').hidden=true;};
if (!draft && notice.dataset.error !== 'true') autosave();
else if (draft) get('draft-state').textContent = 'Saved on this device';
showPage(location.hash.slice(1) || 'layout',false);
