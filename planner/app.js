import { defaultPlan, roundMm, fromLiveGeometry, makeId, overlayInstrumentSetup, validatePlan } from './model.js';
import { createStore, issueFor, reviewedIssue, reviewMatches } from './storage.js';
import { collisions, detectorPairs, estimate } from './physics.js';
import { clearanceEnvelope } from './clearance.js';
import { createScene } from './scene.js';
import { createEditor, distinctName, focusInView } from './editor.js';
import { createDrawing, drawSheet, reviewContent, reviewScope, reviewSummary } from './drawing.js';
import { createExposure } from './exposure.js';
import { createEvents } from './events.js';
import { captureFit, matchesFitSetup } from './instrument-events.js';
import { createLiveDisplay, runCounts } from './live-display.js';

const get = id => document.getElementById(id);
const store = createStore();
let saveFailure = null;
let instrumentEdited = false;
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
function undoLabel() {
  return history.length ? 'Undo ' + history.at(-1).action : 'Undo';
}
function message(text, error = false, undoable = false) {
  const showUndo = undoable && history.length > 0;
  notice.querySelector('span').textContent = text;
  get('undo-last').hidden = !showUndo;
  get('undo-last').textContent = showUndo ? undoLabel() : '';
  notice.dataset.error = String(error);
  notice.hidden = !text;
}
function readDraft() {
  try {
    return store.load();
  } catch (error) {
    saveFailure = error;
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
// Re-evaluate earlier reviewed files against today's field checks before
// presenting or exporting them as reviewed. Keep the original as the parent.
const reviewReminder = 'Review could not be verified. Check the new draft before marking it reviewed.';
async function checkedImport(source) {
  if (source?.issue?.state !== 'reviewed') return source;
  if (await reviewMatches(source) && !reviewContent(source) &&
      !collisions(source).length && !drawSheet(source).clipped.length) return source;
  return {...source, issue:issueFor(source.issue)};
}
const draft = readDraft();
let livePlan = getLivePlan();
let plan = await checkedImport(draft) || livePlan || defaultPlan();
if (draft && draft !== plan) message(reviewReminder,true);
let reviewing = false;
const initialWrite = !plan.issue;
if (initialWrite) plan = {...plan,issue:issueFor()};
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
let activePick = null;
let pairResult = null;
let overlaps = false;
let lastKey = '';
let sequence = 0;
let pending = null;
let inFlight = false;
let worker;
let editorPlan = null;
let selectedConflict = null;
let eventFrame = {event:null,layers:{},pair:null};
let preferredDisplay = 'instrument';
let nativeVisible = false;
let renderedPairOptions = '';
const views = {
  events: {title:'Event display',description:'Inspect simulated muon tracks, detector hits and reconstruction in the survey geometry.'},
  layout: {title:'Deployment layout',description:'Position detector arms, structures and regions of interest (ROIs) in survey coordinates.'},
  exposure: {title:'Exposure forecast',description:'Estimate coincidence rates and counts for the selected deployment duration.'},
  drawing: {title:'Field drawing',description:'Set the plan and section scales, annotate the deployment and export the field sheet.'}
};
const formatRate = new Intl.NumberFormat('en', {maximumSignificantDigits:3});
const pendingText = document.createElement('p');
pendingText.className = 'notice';
pendingText.textContent = 'Calculating geometric acceptance…';
get('exposure').before(pendingText);

function storageStatus(error) {
  const warning = get('storage-warning');
  // A failed attempt to save a separate copy cannot resolve the original conflict.
  if (saveFailure?.code === 'conflict' && error && error.code !== 'conflict') {
    warning.querySelector('span').textContent = 'This local revision has changed and the copy could not be saved. Download a separate JSON copy.';
    return;
  }
  saveFailure = error;
  warning.hidden = !error;
  warning.querySelector('span').textContent = error?.code === 'conflict'
    ? 'This revision differs from the local survey. Save your work as a separate copy.'
    : 'Local storage is unavailable or full. Download this survey before leaving.';
  get('draft-state').textContent = error ? 'Local save pending' : 'Saved on this device';
}
function autosave(previousIssue = null) {
  if (previousIssue && saveFailure) return;
  try {
    store.write(plan,previousIssue);
    storageStatus(null);
  } catch (error) {
    storageStatus(error);
  }
}
function asCopy(source) {
  return {...source,issue:issueFor(null,{datum:source.issue.datum})};
}
function allowChange() {
  if (!live.pending()) return true;
  get('review-setup').focus();
  return false;
}
function inputHold() {
  if (editor.pending()) return 'Correct or restore the edited field in Layout.';
  if (exposure.pendingField()) return 'Correct or restore the edited exposure settings.';
  if (drawing.northPending()) return 'Correct or restore north in Field drawing.';
  return '';
}
function drawingBlock() {
  if (editor.pending() || exposure.pendingField()) return inputHold();
  if (instrumentEdited) return 'Apply or discard the edited instrument before exporting.';
  if (saveFailure?.code === 'conflict') return 'Resolve the local revision conflict before exporting.';
  return '';
}
function syncPending() {
  const pending = drawing.sectionPending() || Boolean(inputHold());
  get('save-plan').disabled = get('download-plan').disabled = pending || instrumentEdited || reviewing;
  get('live-pair').disabled = instrumentEdited;
  get('exposure').querySelectorAll('.exp-input,.exp-presets button').forEach(control=>{
    control.disabled = instrumentEdited;
  });
  const clearance = !get('conflicts').hidden;
  const reason = (reviewing ? 'Checking revision…' : '') || inputHold() || (drawing.sectionPending() ? 'Apply or discard the section in Field drawing.' : '')
    || (instrumentEdited ? 'Apply or discard instrument changes.' : '')
    || (saveFailure ? 'Resolve the local save warning first.' : '')
    || (clearance ? 'Resolve clearance warnings in Layout.' : '') || reviewContent(plan);
  get('review-plan').disabled = Boolean(reason);
  drawing.reviewAvailability(reason);
  get('copy-plan').disabled = pending || instrumentEdited;
  const hold = get('review-hold');
  hold.hidden = !reason;
  hold.querySelector('span').textContent = reason;
  get('fix-review').hidden = !inputHold() && !drawing.sectionPending();
  get('edited-setup').hidden = !instrumentEdited;
  if (instrumentEdited) describeChanges();
  get('save-plan').title = pending ? reason : drawingBlock();
}
function describeChange(next) {
  if (next.name !== plan.name) return 'rename';
  if (next.settings !== plan.settings) return 'forecast edit';
  if (next.drawing !== plan.drawing) return 'drawing edit';
  for (const group of groups) {
    if (next[group] === plan[group]) continue;
    const delta = next[group].length - plan[group].length;
    if (delta > 0) return group === 'parts' ? 'structure import' : 'addition';
    if (delta < 0) return 'removal';
    return group === 'panels' ? 'detector edit' : 'geometry edit';
  }
  return 'edit';
}
function itemFor(id) {
  for (const group of groups) {
    const item = plan[group].find(obj => obj.id === id);
    if (item) return {group,item};
  }
  return null;
}
function apply(next, selection = selectedId, options = {}) {
  if (!options.instrument && !options.sheet && !allowChange()) return false;
  try {
    const action = options.action ?? describeChange(next);
    const previous = plan.issue;
    const issue = options.replace ? next.issue ?? issueFor()
      : options.reviewedIssue ?? issueFor(previous,options.issue);
    const checked = validatePlan({...next,issue});
    history.push({plan,selectedId,action,replace:Boolean(options.replace)});
    if (history.length > 12) history.shift();
    plan = checked;
    selectedId = itemFor(selection) ? selection : null;
    activePick = null;
    autosave(options.replace ? null : previous);
    message(options.localFeedback ? '' : 'Applied survey R' + issue.revision + ' · ' + issue.state, false, true);
    // replaceSurvey renders the new plan directly in Layout. Starting an
    // intermediate Events view here would replace the suspended run.
    if (!options.replace) render();
    return true;
  } catch (error) {
    message(error.message, true);
    return false;
  }
}
function select(id) {
  if (!itemFor(id)) return;
  activePick = null;
  selectedId = id;
  editor.render(plan,selectedId);
  renderScene();
}
function move(id,coords) {
  const match = itemFor(id);
  if (!match || match.group === 'measurements') return;
  const patch = Object.fromEntries(['x','y','z'].map(k => [k,roundMm(coords[k])]));
  apply({...plan,[match.group]:plan[match.group].map(obj => obj.id === id ? {...obj,...patch} : obj)},id);
}
const numericPick = document.createElement('button');
numericPick.type = 'button';
numericPick.id = 'numeric-pick';
get('cancel-pick').before(numericPick);
function pick(mode, trigger) {
  if (mode === 'place' && !itemFor(selectedId)) return;
  showPage('layout');
  activePick = { mode, trigger, firstPoint: null };
  if (mode === 'section' || mode === 'north') setCamera('top');
  renderScene();
  get('scene').querySelector('canvas').focus({ preventScroll: true });
  get('scene').scrollIntoView({block:'center'});
  get('pick-instruction').scrollIntoView({block:'nearest'});
}
function returnToDrawing(target) {
  showPage('drawing');
  get('drawing').querySelector('.fd-details').open = true;
  focusInView(target);
}
numericPick.onclick = () => {
  const {mode, firstPoint} = activePick;
  if (mode === 'measure') {
    // A successful addition clears the pick in apply(). A failed one can be retried.
    editor.enterCoordinates(mode, firstPoint);
    return;
  }
  if (mode === 'place') {
    activePick = null;
    renderScene();
    editor.enterCoordinates(mode);
    return;
  }
  if (mode === 'north') {
    returnToDrawing(get('drawing').querySelector('[data-key="northDeg"]'));
    return;
  }
  const fields = get('drawing').querySelectorAll('[data-xy]');
  returnToDrawing(fields[firstPoint ? 2 : 0]);
  if (firstPoint) {
    fields[0].value = firstPoint[0];
    fields[1].value = firstPoint[1];
    fields[1].dispatchEvent(new Event('input', { bubbles: true }));
  }
};
function picked({x,y,z}) {
  if (!activePick) return;
  const {mode, firstPoint, trigger} = activePick;
  const p = [x,y,z].map(roundMm);
  if (mode === 'place') {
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
    activePick.firstPoint = p;
    renderScene();
    return;
  }
  const a = firstPoint;
  const equal = mode === 'measure' ? p.every((value,i) => a[i] === value) : p[0] === a[0] && p[1] === a[1];
  if (equal) {message('Choose a different second point.',true);return;}
  if (mode === 'measure') {
    const id = makeId('dim');
    if (apply({...plan,measurements:[...plan.measurements,{id,name:'Set-out dimension '+(plan.measurements.length+1),a,b:p,axis:'free'}]},id)) {
      editor.focusSelection();
    }
  } else {
    const patch = mode === 'section' ? {section:[a.slice(0,2),p.slice(0,2)]}
      : {northDeg:Math.atan2(p[0]-a[0],p[1]-a[1]) * 180 / Math.PI};
    if (apply({...plan,drawing:{...plan.drawing,...patch}})) returnToDrawing(trigger);
  }
}
const scene = createScene(get('scene'),{onSelect:select,onMove:move,onPick:picked});
const editor = createEditor(get('editor'),{
  onChange:apply, onSelect:select, onPick:pick, onMessage:text=>message(text),
  onPending:syncPending, onUndo:undo, getConflict:()=>selectedConflict,
  onReplay(fit) {
    if (!allowChange()) return;
    events.replay(fit);
    preferredDisplay = 'survey';
    message('');
    showPage('events');
    focusInView(get('scene').querySelector('canvas'));
  }
});
const drawing = createDrawing(get('drawing'),{
  onChange:patch=>apply({...plan,drawing:{...plan.drawing,...patch}},selectedId,{sheet:true}),
  onPick:mode=>pick(mode, get('drawing').querySelector(`[data-act="pick-${mode}"]`)),
  onPending:()=>syncPending(),
  onReview:changeReview

});
const exposure = createExposure(get('exposure'),{
  onSettings:patch=>apply({...plan,settings:{...plan.settings,...patch}}),
  onConfigurePair(missingRole) {
    if (!allowChange()) return;
    showPage('layout');
    if (missingRole) editor.openDetectorMenu(missingRole);
    else {
      const target = plan.panels.find(panel => panel.role === 'lower') ?? plan.panels[0];
      select(target.id);
      editor.focusSelection();
    }
  },
  onPending(restore) {
    if (restore) rateUI();
    syncPending();
  },
  onInspectPair:(upperId,lowerId)=>openEvents({upperId,lowerId})
});
get('fix-review').onclick = () => {
  if (editor.pending()) {
    showPage('layout');
    editor.focusPending();
  } else if (exposure.pendingField()) {
    showPage('exposure');
    focusInView(exposure.pendingField());
  } else {
    const field = drawing.northPending() ? '[data-key=northDeg]' : '[data-xy]';
    returnToDrawing(get('drawing').querySelector(field));
  }
};
const events = createEvents(get('events'),{
  transportHost:get('event-transport'), allowPairChange:allowChange,
  runNavigation:(pair,inspection) => live.navigation(pair,inspection),
  onFrame(event,layers,pair,label) {
    const old = eventFrame.pair;
    eventFrame = {event,layers,pair};
    const title = get('scene-title');
    if (label && title.textContent !== label) title.textContent = label;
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
  existingROI(event, pair, inspection) {
    if (!event?.reconstructed || !event.poca || !pair) return;
    const [x,y,z] = event.poca.map(roundMm);
    return plan.zones.find(zone => zone.kind === 'roi' && zone.w === 50 && zone.d === 50 && zone.h === 50 &&
      zone.x === x && zone.y === y && zone.z === z &&
      zone.provenance?.seed === event.seed && zone.provenance.tries === event.tries &&
      zone.provenance.upperId === pair.upperId && zone.provenance.lowerId === pair.lowerId &&
      matchesFitSetup(inspection,zone.provenance));
  },
  onMarkROI(event,pair,existing) {
    if (existing) {
      showPage('layout');
      select(existing.id);
      editor.focusObject();
      return;
    }
    if (!event?.reconstructed || !event.poca?.every(Number.isFinite)) return;
    const [x,y,z] = event.poca.map(roundMm);
    const id = makeId('roi');
    const name = distinctName(plan.zones, 'PoCA ROI', plan.zones.filter(z => z.kind === 'roi').length + 1);
    const zone = {id,name,
      kind:'roi',x,y,z,w:50,d:50,h:50,
      provenance:captureFit(event,pair,events.describeInstrument().inspection,plan.issue)};
    if (apply({...plan,zones:[...plan.zones,zone]},id,{action:'ROI addition',localFeedback:true})) {
      showPage('layout');
      get('roi-added-revision').textContent = 'R' + plan.issue.revision;
      editor.confirmRegion();
    }
  }
});
function openEvents(pair) {
  if (pair && !allowChange()) return;
  if (pair) events.preparePair(pair.upperId,pair.lowerId);
  showPage('events');
  get('events-tab').focus();
}
const comparison = get('setup-comparison');
function currentChanges() {
  return get('live-frame')?.readSurveyChanges?.() || [];
}
function describeChanges() {
  const changes = currentChanges();
  const first = changes[0];
  const prefix = first?.group === 'obj' ? first.section + ' · ' : '';
  const label = first ? prefix + first.label + ' ' + first.before + ' → ' + first.after + ' ' + first.unit : 'Instrument edits';
  const more = changes.length > 1 ? ' · +' + (changes.length - 1) + ' more' : '';
  get('edited-setup').querySelector('span').textContent = 'Pending · R' + plan.issue.revision + ' · ' + label + more;
}
function showChanges() {
  const pair = events.currentPair;
  const names = [pair.upperId,pair.lowerId].map(id => itemFor(id)?.item.name || id);
  get('comparison-pair').textContent = names.join(' / ') + ' · Survey R' + plan.issue.revision;
  get('comparison-reset').textContent = 'Applying starts a new run and clears the event history, ' +
    runCounts(get('live-frame').readRunTotals()) +
    '. To keep this run, choose Back, then Discard.';
  get('comparison-apply').textContent = 'Apply and start new run';
  const table = get('comparison-changes');
  table.replaceChildren();
  for (const change of currentChanges()) {
    const row = table.insertRow();
    const heading = document.createElement('th');
    heading.scope = 'row';
    const link = document.createElement('button');
    link.type = 'button';
    link.textContent = change.label;
    link.onclick = () => {
      comparison.close();
      preferredDisplay = 'instrument';
      showPage('events');
      get('live-frame')?.focusSurveySetting?.(change);
    };
    const group = document.createElement('small');
    group.textContent = change.section;
    heading.append(group,link);
    row.append(heading);
    const unit = change.unit ? ' ' + change.unit : '';
    row.insertCell().textContent = change.before + unit;
    const edited = row.insertCell();
    edited.textContent = change.after + unit;
    if (change.requested !== null) {
      const adjustment = document.createElement('small');
      adjustment.textContent = 'Input ' + change.requested + unit;
      edited.append(adjustment);
    }
  }
  if (!comparison.open) comparison.showModal();
}
get('review-setup').onclick = showChanges;
get('comparison-back').onclick = () => comparison.close();
get('comparison-apply').onclick = () => get('apply-live-setup').click();
const live = createLiveDisplay({
  host:get('live-display'), status:get('live-status'), applyButton:get('apply-live-setup'),
  describe:() => events.describeInstrument(),
  onError:text=>message(text,true),
  onChanges:describeChanges,
  beforeApply() {
    if (!comparison.open) {
      showChanges();
      return false;
    }
    comparison.close();
    return true;
  },
  onFocusROI() {
    chooseDisplay('survey');
    events.focusMark();
  },
  onPending(edited) {
    instrumentEdited = edited;
    if (edited && notice.dataset.error !== 'true') message('');
    if (!edited) comparison.close();
    syncPending();
    if (page === 'drawing') drawing.render(plan,renderConflicts(),drawingBlock());
  },
  onEvent:(event,pair) => events.adoptInstrumentEvent(event,pair),
  onApply(pair,origin,setup) {
    const updated = overlayInstrumentSetup(plan,pair.upperId,pair.lowerId,setup,origin);
    if (!apply(updated,pair.upperId,{action:'instrument setup',instrument:true})) throw Error('Could not apply the instrument geometry.');
    message('Applied the instrument settings to survey R' + plan.issue.revision + '.', false, true);
  }
});
get('discard-setup').onclick = () => {
  if (!live.discardEdits()) return;
  syncDisplay();
  message('Restored the applied survey settings. Kept the current run.');
};
function chooseDisplay(mode) {
  preferredDisplay = mode;
  syncDisplay();
}
get('instrument-mode').onclick = () => chooseDisplay('instrument');
get('survey-mode').onclick = () => chooseDisplay('survey');
get('live-pair').onchange = e => {
  if (!allowChange()) {
    showPairSelector(events.currentPair);
    return;
  }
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
  if (nativeVisible && !live.show(context)) {
    preferredDisplay = 'survey';
    nativeVisible = false;
    message('Kept the previous run. Return to its detector setup to resume it.');
  }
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
  } else {
    live.hide();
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
    pickMode:activePick?.mode, firstPoint:activePick?.firstPoint, readOnly:inspecting,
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
  hint.hidden = !activePick;
  if (!activePick) return;
  const {mode,firstPoint} = activePick;
  const messages = {
    place:['Select a surface for placement.', 'Enter centre'],
    measure:[firstPoint ? 'Select the second endpoint.' : 'Select the first endpoint.', 'Add numeric dimension'],
    section:[firstPoint ? 'Select the end of section A–A′.' : 'Select the start of section A–A′.', 'Enter section'],
    north:[firstPoint ? 'Select a point in the north direction.' : 'Select the origin of the north arrow.', 'Enter angle']
  };
  hint.firstElementChild.textContent = messages[mode][0];
  numericPick.textContent = messages[mode][1];
}
function renderConflicts() {
  const panel = get('conflicts');
  const conflicts = collisions(plan);
  selectedConflict = null;
  panel.tabIndex = -1;
  panel.setAttribute('aria-label', 'All clearance conflicts');
  overlaps = conflicts.some(c => c.otherPanelId || (c.partId && !c.unchecked));
  const messages = [];
  panel.hidden = !conflicts.length;
  panel.replaceChildren();
  for (const conflict of conflicts) {
    const {panelId,zoneId,otherPanelId,partId,expectedSpan} = conflict;
    const row = document.createElement('div');
    const b = document.createElement('button');
    const first = itemFor(panelId).item.name;
    const other = itemFor(zoneId ?? otherPanelId ?? partId)?.item.name;
    let detail;
    if (expectedSpan !== undefined) {
      detail = first + ' needs a ' + expectedSpan + ' mm stack span. Check the imported setup.';
    } else if (conflict.unchecked) {
      detail = first + ' · Clearance against mesh ' + other + ' is unchecked.';
    } else if (partId) {
      detail = first + ' enters ' + other + ' by ' + formatRate.format(conflict.penetrationMm) + ' mm.';
    } else {
      detail = first + (otherPanelId ? ' overlaps ' : ' touches or enters ') + other + '.';
    }
    // Prefer the deepest measured penetration, then other confirmed
    // overlaps, exclusion or setup warnings, and finally unchecked meshes.
    if ([panelId,otherPanelId,partId,zoneId].includes(selectedId)) {
      const rank = conflict.penetrationMm ?? (otherPanelId ? 0 : conflict.unchecked ? -2 : -1);
      if (!selectedConflict || rank > selectedConflict.rank) {
        selectedConflict = {rank, detail, count:conflicts.length};
      }
    }
    messages.push(detail);
    b.textContent = 'Review in Layout';
    b.setAttribute('aria-label', 'Review ' + first + ' in Layout');
    b.onclick = () => {
      showPage('layout');
      select(panelId);
      get('scene').querySelector('canvas').focus();
    };
    row.append(document.createTextNode(detail + ' '), b);
    if (expectedSpan !== undefined) {
      const correct = document.createElement('button');
      correct.type = 'button';
      correct.textContent = 'Use ' + expectedSpan + ' mm span';
      correct.onclick = () => {
        const panels = plan.panels.map(p=>p.id===panelId ? {...p,stackSpan:expectedSpan} : p);
        apply({...plan,panels},panelId);
      };
      row.append(' ',correct);
    }
    panel.append(row);
  }
  return messages;
}
function candidatePairs() {
  if (pairResult) return pairResult.pairs;
  return detectorPairs(plan.panels).map(({upper,lower})=>({upperId:upper.id,lowerId:lower.id}));
}
function rateUI() {
  const pairs = candidatePairs();
  events.update(plan,pairs);
  syncDisplay();
  get('panel-count').textContent = String(plan.panels.length);
  get('pair-count').textContent = String(pairs.length);
  const rate = get('rate-value');
  if (!pairs.length) rate.textContent = 'No valid pair';
  else if (overlaps) rate.textContent = 'On hold';
  else if (!pairResult) rate.textContent = '…';
  else rate.textContent = pairResult.summedHz === null ? 'Unresolved' : formatRate.format(pairResult.summedHz)+' Hz';
  if (page === 'exposure') {
    pendingText.hidden = Boolean(pairResult);
    pendingText.textContent = overlaps ? 'Resolve the detector overlap in Layout to calculate exposure.' : 'Calculating geometric acceptance…';
    get('exposure').hidden = !pairResult && !exposure.pendingField();
    if (pairResult) exposure.render(plan,pairResult);
    syncPending();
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
  const hasPairs = detectorPairs(plan.panels).length > 0;
  if (!hasPairs || overlaps) {
    // Discard results in flight so an old valid total cannot reappear.
    sequence++;
    lastKey = '';
    pending = null;
    pairResult = hasPairs ? null : estimate(plan);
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
  const {id,revision,datum,state,date} = plan.issue;
  get('survey-name').textContent = plan.name;
  get('survey-id').textContent = id.slice(0,8);
  get('survey-revision').textContent = 'R' + revision;
  get('datum').value = datum;
  const key = plan.issue.revisionId.slice(0,8);
  const scope = reviewScope(plan);
  get('issue-details').textContent = `R${revision} · ${key}\n${state} · ${date}\n${id}\n${scope.label}`;
  get('forecast-revision').textContent = 'Applied survey · ' + plan.name + ' · ' + id + ' · R' + revision + ' · ' + key;
  get('review-plan').textContent = scope.action;
  fileTrigger.setAttribute('aria-label',`Survey file: ${plan.name} · ${id} · R${revision}`);
  get('undo').disabled = !history.length;
  get('undo').textContent = undoLabel();
  if (editorPlan !== plan || page === 'layout') {
    editor.render(plan,selectedId);
    editorPlan = plan;
  }
  const conflicts = renderConflicts();
  if (page === 'drawing') drawing.render(plan,conflicts,drawingBlock());
  syncPending();
  updateRates();
}
function showPage(next, recordNavigation = true) {
  if (!Object.hasOwn(views,next)) next = 'layout';
  closeFileMenu();
  const {title,description} = views[next];
  document.title = title+' · SciFi Muography';
  get('title').textContent = title;
  get('view-description').textContent = description;
  page = next; activePick = null;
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
  get('selection-strip').hidden = next !== 'layout';
  if (next !== 'layout') editor.clearRegionFeedback();
  get('workspace-inspector').setAttribute('aria-label',next === 'events' ? 'Event inspector' : 'Layout editor');
  if (next === 'layout') get('scene-title').textContent = 'Survey volume';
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
function cancelPick() {
  const {mode, trigger} = activePick;
  activePick = null;
  if (mode === 'north' || mode === 'section') {
    returnToDrawing(trigger);
  } else {
    renderScene();
    editor.restorePick(trigger);
  }
}
get('cancel-pick').onclick = cancelPick;
document.addEventListener('keydown',e => {
  if (e.defaultPrevented || e.key !== 'Escape') return;
  if (fileMenu.open) closeFileMenu(true);
  else if (activePick) cancelPick();
});
get('plan-name').onkeydown = e => {
  if (e.key === 'Enter') fileTrigger.focus();
};
get('plan-name').onchange = event => {
  if (event.target.value.trim() !== plan.name && !apply({...plan,name:event.target.value})) event.target.value = plan.name;
};
function undo() {
  if (!history.length || !allowChange()) return;
  const last = history.at(-1);
  if (last.replace && !canReplace()) return;
  const fromRegion = get('roi-added').contains(document.activeElement);
  const previous = plan.issue;
  history.pop();
  selectedId = last.selectedId;
  // A reopened survey can have acquired newer local revisions since the switch.
  // Reversing an edit within that survey must advance its existing write base.
  const sameSurvey = last.plan.issue.id === previous.id;
  const returnToSaved = last.replace && (!sameSurvey || saveFailure ||
    previous.revisionId === last.plan.issue.revisionId);
  plan = returnToSaved ? last.plan : {...last.plan,issue:issueFor(previous,{datum:last.plan.issue.datum})};
  autosave(returnToSaved ? null : previous);
  activePick = null;
  message('Restored ' + plan.name + ' · R' + plan.issue.revision + '.');
  render();
  if (fromRegion) editor.focusObject();
}
get('undo').onclick = get('undo-last').onclick = get('undo-roi').onclick = undo;
document.addEventListener('keydown',e=>{
  if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'z') return;
  if (e.target.isContentEditable || e.target.closest('input,textarea,select')) return;
  e.preventDefault();
  undo();
});
get('datum').onchange = e => {
  const datum = e.target.value.trim();
  if (datum === plan.issue.datum || !apply(plan,selectedId,{action:'datum change',issue:{datum}})) {
    e.target.value = plan.issue.datum;
  }
};
async function changeReview() {
  if (get('review-plan').disabled || reviewing) return;
  if (plan.issue.state === 'reviewed') {
    apply(plan,selectedId,{action:'review status'});
    return;
  }
  const sheet = drawSheet(plan);
  if (sheet.clipped.length) {
    showPage('drawing');
    message('Fit the entire drawing on the sheet before marking it as reviewed.',true);
    focusInView(get('drawing').querySelector('[data-act="auto-fit"]'));
    return;
  }
  const question = sheet.scope.pairCount ? 'Mark this survey as reviewed?' : 'Mark only the geometry as reviewed?';
  if (!confirm(reviewSummary(plan,sheet) + '\n\n' + question + ' Further edits start a draft.')) return;
  const source = plan;
  reviewing = true;
  syncPending();
  let issue;
  try {
    issue = await reviewedIssue(source);
  } catch (error) {
    message(error.message,true);
    return;
  } finally {
    reviewing = false;
    syncPending();
  }
  if (plan !== source || get('review-plan').disabled) {
    message('The survey changed during review. Check the current revision and review it again.',true);
    return;
  }
  apply(source,selectedId,{action:'review status',reviewedIssue:issue});
}
get('review-plan').onclick = changeReview;
function canReplace() {
  if (!allowChange()) return false;
  if (saveFailure && !confirm('This survey has unsaved local changes. Continue without saving them?')) return false;
  if (drawing.sectionPending() && !confirm('Discard unapplied section coordinates?')) return false;
  if (inputHold() && !confirm('Discard unapplied layout, exposure or north edits?')) return false;
  editor.reset();
  drawing.reset();
  exposure.reset();
  return true;
}
function replaceSurvey(next) {
  if (!canReplace()) return false;
  live.hide();
  if (!apply(next,next.panels[0]?.id ?? null,{replace:true,action:'survey switch'})) {
    syncDisplay();
    return false;
  }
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
    message('Started an empty plan. Add detectors or import a structure.', false, true);
  }
};
get('open-plan').onclick = () => get('plan-file').click();
get('plan-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  const feedback = get('plan-error');
  feedback.textContent = '';
  try {
    if (file.size > 16*1024*1024) throw Error('Plan file exceeds 16 MiB.');
    const saved = JSON.parse(await file.text());
    const imported = store.identify(validatePlan(saved));
    const replacement = await checkedImport(imported);
    if (replaceSurvey(replacement)) {
      const pair = candidatePairs().find(p => p.upperId === saved.selectedPair?.upperId && p.lowerId === saved.selectedPair?.lowerId);
      if (pair) {
        events.preparePair(pair.upperId,pair.lowerId);
        select(pair.upperId);
      }
      const downgraded = imported !== replacement;
      message('Opened '+file.name+'.' + (downgraded ? ' ' + reviewReminder : ''), downgraded, true);
    }
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'Choose a .plan.json file saved from SciFi Muography.' : error.message;
    const text = 'Could not open plan. ' + reason;
    if (!fileMenu.open) return message(text, true);
    feedback.textContent = text;
    feedback.scrollIntoView({block:'nearest'});
  }
};
get('save-plan').onclick = get('download-plan').onclick = () => {
  if (!allowChange() || drawing.sectionPending() || inputHold()) return;
  // Pair selection is a viewing preference. It does not advance the engineering revision.
  const saved = saveFailure?.code === 'conflict' ? asCopy(plan) : plan;
  const output = {...saved,selectedPair:events.currentPair};
  const url = URL.createObjectURL(new Blob([JSON.stringify(output,null,2)+'\n'],{type:'application/json'}));
  const link = document.createElement('a');
  link.href = url;
  const safeName = Array.from(plan.name.replace(/[^\p{L}\p{N}._-]+/gu,'-')).slice(0,50).join('') || 'scifi';
  link.download = safeName+'-'+output.issue.id+'-R'+output.issue.revision+'-'+output.issue.revisionId+'.plan.json';
  document.body.append(link); link.click(); link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
  closeFileMenu(true);
  message('Saved a portable plan with geometry, exposure settings and drawing preferences.');
};
get('use-live').onclick = () => {
  if (!livePlan) return;
  if (replaceSurvey(livePlan)) {
    livePlan = null; get('offered-setup').hidden = true;
    message('Loaded the active telescope.', false, true);
  }
};
get('dismiss-live').onclick = () => {livePlan=null;get('offered-setup').hidden=true;};
function showRecoverySelection() {
  const selected = get('recover-list').selectedOptions[0];
  get('recover-selection').textContent = selected?.dataset.description || '';
}
get('recover-list').addEventListener('change', showRecoverySelection);
function recentSurveys() {
  const list = get('recover-list');
  try {
    const options = store.list().map(({key,name,issue}) => {
      const revision = 'R' + issue.revision + ' · ' + issue.revisionId.slice(0,8);
      const option = new Option(revision + ' · ' + name,key);
      option.dataset.description = name + ' · R' + issue.revision + ' · ' + issue.date;
      return option;
    });
    list.replaceChildren(...options);
  } catch (error) {
    list.replaceChildren();
    storageStatus(error);
  }
  get('recover-plan').disabled = list.disabled = !list.options.length;
  showRecoverySelection();
}
fileMenu.addEventListener('toggle', () => {
  if (fileMenu.open) recentSurveys();
  else get('plan-error').textContent = '';
});
get('recover-plan').onclick = () => {
  try {
    const source = store.read(get('recover-list').value);
    if (replaceSurvey(asCopy(source))) {
      message('Recovered ' + source.name + ' R' + source.issue.revision + ' as a separate survey.', false, true);
    }
  } catch (error) {
    message('Could not recover that revision. ' + error.message,true);
    recentSurveys();
  }
};
get('copy-plan').onclick = () => {
  if (!allowChange()) return;
  const copy = asCopy(plan);
  try {
    store.write(copy);
    plan = copy;
    history.length = 0;
    storageStatus(null);
    message('Saved a separate local copy.');
    render();
  } catch (error) {
    storageStatus(error);
  }
};
window.addEventListener('storage',event=>{
  if (saveFailure?.code === 'conflict' || (event.key && !event.key.startsWith('scifi.planner.survey.v2.'+plan.issue.id+'.'))) return;
  try {
    if (store.isCurrent(plan.issue)) return;
    storageStatus({code:'conflict'});
  } catch (error) {
    storageStatus(error);
  }
  syncPending();
  if (page === 'drawing') drawing.render(plan,renderConflicts(),drawingBlock());
});
window.addEventListener('beforeunload',event=>{
  if (!saveFailure && !live.pending() && !drawing.sectionPending() && !inputHold()) return;
  event.preventDefault();
  event.returnValue = true;
});
if (initialWrite && !saveFailure) autosave();
else if (draft && draft !== plan && !saveFailure) autosave(draft.issue);
else storageStatus(saveFailure);
showPage(location.hash.slice(1) || 'layout',false);
