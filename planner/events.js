import { crossedRegions, sampleGeometricEvent } from './event-geometry.js';
import { displayEventId, FIRST_SEED, SEED_STEP } from './event-id.js';
import { inspectInstrument, nextInstrumentEvent, replayFit } from './instrument-events.js';
import { insidePanel, panelGeometry } from './physics.js';
import { formatMm, formatMrad, LIMITS, zoneLabel } from './model.js';

const MEMORY = 64;
const INTERVAL_MS = 1200;
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const momentum = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const coords = value => value.map(formatMm).join(', ');
const keyOf = (pair) => pair ? JSON.stringify([pair.upperId, pair.lowerId]) : '';
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function button(label, fn, css = '') {
  const el = element('button', css, label);
  el.type = 'button';
  el.addEventListener('click', fn);
  return el;
}
function option(value, title) {
  const el = element('option', '', title);
  el.value = value;
  return el;
}
function field(label, control) {
  const el = element('label', 'evt-field');
  el.append(element('span', '', label), control);
  return el;
}
function readout(list, title, value) {
  const row = element('div', 'evt-row');
  row.append(element('dt', '', title), element('dd', '', value));
  list.append(row);
}
function midplane(path, panel) {
  if (!panel) return null;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (!a || !b || a[2] === b[2]) continue;
    const t = (panel.z - a[2]) / (b[2] - a[2]);
    if (t >= 0 && t <= 1) return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), panel.z];
  }
  return null;
}

// Classification boxes, labels and exposure duration do not change the sampled ray.
// Compare transport geometry once per immutable plan edit, including local mesh topology.
const panelFields = ['id', 'role', 'x', 'y', 'z', 'w', 'd', 't', 'yaw', 'stackSpan'];
const partFields = ['x', 'y', 'z', 'w', 'd', 'h'];
function sameRows(a, b) {
  return a === b || Boolean(a && b && a.length === b.length && a.every((row, i) =>
    row.length === b[i].length && row.every((value, k) => value === b[i][k])));
}
function sameSimulationGeometry(a, b) {
  if (!a || a.panels.length !== b.panels.length || a.parts.length !== b.parts.length) return false;
  if (!a.panels.every((p,i) => panelFields.every(k => p[k] === b.panels[i][k]))) return false;
  const ap = a.instrument?.parameters, bp = b.instrument?.parameters;
  if (ap !== bp && (!ap || !bp || Object.keys(ap).length !== Object.keys(bp).length ||
      !Object.keys(ap).every(k => ap[k] === bp[k]))) return false;
  return a.parts.every((p,i) => {
    const q = b.parts[i];
    return p === q || (p.material.trim().toLowerCase() === q.material.trim().toLowerCase() &&
      partFields.every(k => p[k] === q[k]) && sameRows(p.vertices,q.vertices) && sameRows(p.faces,q.faces));
  });
}
function hasFlux(plan) {
  return Boolean(plan && plan.settings.intensity > 0 && plan.settings.efficiency > 0 &&
    (plan.settings.transmission ?? 1) > 0);
}

export function createEvents(host, { onFrame, onEdit, onExposure, onDrawing, onDetail, onMarkROI, existingROI, transportHost, runNavigation, allowPairChange = () => true }) {
  let plan = null, pairs = [], selected = null, pendingPair = null, inspection = null, needsInspection = true;
  let history = [], cursor = -1, timer = null, active = false;
  let nextSeed = FIRST_SEED;
  const layers = { truth: true, fits: true, hits: true, poca: true };
  const root = element('section', 'evt-inspector');
  const controls = element('div', 'evt-controls');
  controls.append(element('h2', '', 'Event controls'));
  const pairSelect = element('select');
  const sources = element('select');
  const automatic = option('auto', 'Automatic');
  const instrument = option('instrument', 'SciFi fibre simulation');
  const geometric = option('geometry', 'Geometric coincidence');
  sources.append(automatic, instrument, geometric);
  const sourceInfo = element('p', 'evt-note');
  controls.append(field('Detector pair', pairSelect), field('Event source', sources), sourceInfo);

  const box = element('div', 'evt-display');
  const heading = element('div', 'evt-display-heading');
  const eventNumber = element('output', 'evt-number', '—');
  eventNumber.setAttribute('aria-live','off');
  heading.append(element('h3', '', 'Event readout'), eventNumber);
  const status = element('p', 'evt-status');
  const values = element('dl', 'evt-values');
  const transport = element('div', 'evt-transport');
  const announcement = element('span', 'sr');
  announcement.setAttribute('role', 'status');
  function announceStep() {
    announcement.textContent = eventNumber.textContent + ' · ' + status.textContent;
  }
  const previous = button('Previous', () => {
    pause();
    if (cursor > 0) { cursor--; paint(); announceStep(); }
  });
  const next = button('Next', () => { pause(); advance(); announceStep(); });
  const play = button('Play', () => timer !== null ? pause() : start(), 'evt-play');
  transport.append(previous, play, next);
  const cadence = element('p', 'evt-note evt-cadence', 'Playback advances every 1.2 s.');

  const overlay = element('fieldset', 'evt-overlays');
  overlay.append(element('legend', '', 'Track overlays'));
  const hitHelp = element('p', 'evt-note evt-layer-help');
  const layerFields = {};
  for (const [key, text] of [['truth','Simulated path'],['fits','Track fits'],['hits','Hit positions'],['poca','PoCA']]) {
    const input = element('input'); input.type = 'checkbox'; input.checked = layers[key];
    const label = element('label', `evt-layer evt-${key}`);
    const name = element('span', '', text);
    label.append(input, name);
    overlay.append(label); layerFields[key] = { input, name };
    input.addEventListener('change', () => { layers[key] = input.checked; emitFrame(); });
  }
  overlay.append(hitHelp);
  const locations = element('details', 'evt-locations');
  locations.append(element('summary', '', 'Panel crossing coordinates'));
  const points = element('dl', 'evt-values');
  locations.append(element('p', 'evt-note', 'Simulated path at each arm midplane in survey (world) coordinates, x, y, z in mm.'), points);
  const actions = element('div', 'evt-actions');
  const mark = button('Add ROI at PoCA', () => {
    const event = history[cursor]?.event;
    const existing = existingROI?.(event, selected, inspection);
    if (existing || !markUnavailable(event)) {
      pause();
      onMarkROI(event, selection(), existing);
    }
  }, 'evt-mark');
  const detail = button('Instrument view', () => {
    const entry = eventSource() === 'instrument' ? history[cursor] : null;
    onDetail?.(selection(), entry?.event ?? null, entry?.seed ?? null);
  });
  const editLayout = () => onEdit?.(selection());
  const edit = button('Edit layout', editLayout);
  const openLayout = button('Open Layout', editLayout, 'evt-open-layout');
  actions.append(edit, button('Exposure', () => onExposure?.(selection())),
    button('Field drawing', () => onDrawing?.(selection())), detail);
  const player = element('div', 'evt-player');
  const mobileNumber = element('output', 'evt-mobile-number');
  mobileNumber.setAttribute('aria-live','off');
  const fitActions = element('div', 'evt-fit-actions');
  const mobileFit = element('span', 'evt-mobile-fit');
  const reason = element('p', 'evt-note evt-reason');
  reason.id = 'roi-eligibility';
  mark.setAttribute('aria-describedby', reason.id);
  openLayout.setAttribute('aria-describedby', reason.id);
  fitActions.append(mobileFit, mark);
  player.append(mobileNumber, fitActions, transport, reason, cadence, openLayout, announcement);
  box.append(heading, status, values, player);
  const narrow = transportHost && window.matchMedia?.('(max-width: 800px)');
  const compact = transportHost && window.matchMedia?.('(max-width: 950px) and (max-height: 690px)');
  const normalPosition = transportHost?.nextElementSibling;
  function placeTransport() {
    const mobile = narrow.matches || compact.matches;
    // Keep keyboard order aligned with the scene when playback moves above it.
    if (normalPosition) {
      if (compact.matches) transportHost.parentElement.prepend(transportHost);
      else normalPosition.before(transportHost);
    }
    player.className = mobile ? 'evt-player evt-mobile-player' : 'evt-player';
    const parent = mobile ? transportHost : box;
    if (player.parentNode !== parent) parent.append(player);
  }
  if (narrow) {
    narrow.addEventListener('change', placeTransport);
    compact.addEventListener('change', placeTransport);
    placeTransport();
  }
  root.append(controls, box, overlay, locations, actions);
  host.replaceChildren(root);

  function selection() { return selected && {upperId: selected.upperId, lowerId: selected.lowerId}; }
  function eventSource() { return sources.value === 'geometry' || !inspection?.supported ? 'geometry' : 'instrument'; }
  function pause() {
    clearTimeout(timer); timer = null;
    play.textContent = 'Play'; play.setAttribute('aria-pressed', 'false');
  }
  function start() {
    if (!active || unavailable() || document.hidden) return;
    play.textContent = 'Pause'; play.setAttribute('aria-pressed', 'true');
    const step = () => {
      if (!active || document.hidden || !advance()) { pause(); return; }
      timer = setTimeout(step, INTERVAL_MS);
    };
    timer = setTimeout(step, INTERVAL_MS);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
    else if (active && !history.length) displayFirst();
  });
  window.addEventListener('pagehide', pause);
  function resetHistory() { pause(); history = []; cursor = -1; nextSeed = FIRST_SEED; }
  function appendEntry(event, seed, message = '', replay = false) {
    if (!replay || !history.length) nextSeed = (seed + SEED_STEP) >>> 0;
    history.push({ event, seed, message });
    if (history.length > MEMORY) history.shift();
    cursor = history.length - 1;
  }
  function unavailable(pair = selected) {
    if (!plan || !pair) return 'Add an upper detector above a lower detector to view events.';
    const { intensity, efficiency, transmission } = plan.settings;
    if (intensity === 0) return 'Muon intensity is zero. Increase it in Exposure to sample events.';
    if (efficiency === 0) return 'Panel efficiency is zero. Increase it in Exposure to sample events.';
    if (transmission === 0) return 'Site transmission is zero. Increase it in Exposure to sample events.';
    if (pair.hz === 0) return 'This detector pair has zero estimated rate. Adjust its geometry in Layout.';
    return '';
  }
  function emitFrame() {
    if (!active) return;
    const label = pairSelect.selectedOptions?.[0]?.textContent || 'No valid pair';
    onFrame(history[cursor]?.event ?? null, {...layers}, selection(), label);
  }
  function markUnavailable(event) {
    const blocked = unavailable();
    if (blocked) return blocked;
    if (!onMarkROI) return 'Open the survey to place a region.';
    if (plan?.zones.length >= LIMITS.zones) return 'Zone limit reached. Remove a zone in Layout first.';
    if (eventSource() === 'geometry') {
      return 'Straight rays have no PoCA. Use Add object in Layout to place a region manually.';
    }
    if (!event?.reconstructed) return 'No track fit. Select Next to try another event.';
    if (!event.poca) return 'Parallel tracks have no unique PoCA. Select Next or place a region in Layout.';
    const point = event.poca;
    if (!Array.isArray(point) || point.length !== 3 ||
        !point.every(v => Number.isFinite(v) && Math.abs(v) <= LIMITS.coordinate)) {
      return 'No usable PoCA. Select Next to try another event.';
    }
    const upper = plan.panels.find(p => p.id === selected.upperId);
    const lower = plan.panels.find(p => p.id === selected.lowerId);
    if (point[2] < lower.z || point[2] > upper.z) return 'PoCA is outside the detector gap. Select Next.';
    const inside = plan.parts.some(p => Math.abs(point[0] - p.x) <= p.w / 2 &&
      Math.abs(point[1] - p.y) <= p.d / 2 && Math.abs(point[2] - p.z) <= p.h / 2);
    return inside ? '' : 'PoCA is outside the structure bounds. Select Next or use Add object in Layout.';
  }
  function paint() {
    const blocked = unavailable();
    const simple = eventSource() === 'geometry';
    const entry = history[cursor];
    const event = entry?.event;
    const hasFibre = Boolean(inspection?.supported);
    for (const control of [controls, heading, values, overlay, edit, mobileNumber, fitActions, transport]) {
      control.hidden = !selected;
    }
    openLayout.hidden = Boolean(selected);
    instrument.disabled = !hasFibre;
    automatic.textContent = hasFibre ? 'Automatic · SciFi fibres' : 'Automatic · geometric';
    detail.hidden = !hasFibre;
    detail.disabled = Boolean(blocked);
    const existing = existingROI?.(event, selected, inspection);
    mark.textContent = existing ? 'View existing ROI' : 'Add ROI at PoCA';
    mark.title = existing ? 'Select the existing region in Layout' : 'Add a region of interest (ROI) at the fitted point of closest approach';
    reason.textContent = existing ? 'This fit already has a region. Use Duplicate in Layout for a copy.' : markUnavailable(event);
    mark.disabled = !existing && Boolean(reason.textContent);
    const angle = Number.isFinite(event?.thetaMrad) ? formatMrad(event.thetaMrad) + ' mrad' : 'No track fit';
    mobileFit.textContent = simple ? 'Straight ray' : Number.isFinite(event?.thetaMrad) ? 'Fit ' + angle : angle;
    sourceInfo.textContent = !selected ? '' : simple
      ? `Straight rays sampled through both active panels. ${hasFibre ? 'Choose SciFi fibre simulation for readout and scattering.' : (inspection?.reason || 'This layout uses geometric coincidences.')}`
      : 'Next samples up to 400 muons for a track fit. The instrument view can also send individual trials, including misses.';
    if (!simple && !plan.instrument && inspection?.reason) sourceInfo.textContent += ' ' + inspection.reason;
    previous.disabled = cursor <= 0 || Boolean(blocked);
    next.disabled = play.disabled = Boolean(blocked);
    displayEventId(eventNumber, selected, event);
    displayEventId(mobileNumber, selected, event);
    // Blocking messages travel with the player so they stay visible on phones.
    status.hidden = Boolean(blocked);
    status.textContent = blocked ? '' : entry?.message || event?.status || 'Ready to sample';
    status.dataset.kind = entry?.message ? 'empty' : 'event';
    values.replaceChildren(); points.replaceChildren();
    locations.hidden = !event;
    layerFields.truth.name.textContent = simple ? 'Straight ray' : 'Simulated path';
    layerFields.hits.name.textContent = simple ? 'Panel crossings' : (event?.hitLabel || '1D fibre clusters');
    hitHelp.textContent = event?.hitDescription ?? '';
    hitHelp.hidden = !hitHelp.textContent;
    for (const key of Object.keys(layerFields)) {
      const available = Boolean(event && (key === 'poca' ? event.poca : event[key]?.length));
      const {input} = layerFields[key]; input.disabled = !available;
      input.checked = layers[key] && available;
    }
    if (event) {
      const truth = event.truth;
      const detectorIds = [selected.upperId, selected.lowerId];
      for (const id of detectorIds) {
        const panel = plan.panels.find(p => p.id === id);
        const xyz = midplane(truth, panel);
        const label = xyz && insidePanel(panelGeometry(panel), xyz[0], xyz[1]) ? coords(xyz)
          : xyz ? `${coords(xyz)} (outside panel)` : 'No crossing';
        readout(points, panel.name, label);
      }
      const rois = crossedRegions(plan, truth, ...detectorIds);
      const names = plan.zones.filter(z => rois.includes(z.id)).map(z => zoneLabel(plan.zones, z));
      if (simple) {
        const [a,b] = truth;
        const zenith = Math.atan2(Math.hypot(a[0]-b[0], a[1]-b[1]), a[2]-b[2]) * 180 / Math.PI;
        readout(values, 'Zenith angle', number.format(zenith) + '°');
        readout(values, 'Panel separation along ray', number.format(Math.hypot(...a.map((v,i) => b[i]-v))) + ' mm');
      } else {
        readout(values, 'Fitted scattering angle', angle);
        readout(values, 'Simulated momentum', Number.isFinite(event.momentumGeV) ? momentum.format(event.momentumGeV) + ' GeV/c' : 'Unavailable');
        readout(values, 'Survey PoCA (x, y, z)', event.poca ? coords(event.poca) + ' mm' : event.reconstructed ? 'No unique point' : 'No track fit');
        if (event.poca && inspection.origin.some(v => v !== 0)) {
          const local = event.poca.map((v,i) => v - inspection.origin[i]);
          readout(values, 'Slab-local PoCA (x, y, z)', coords(local) + ' mm');
        }
        readout(values, event.hitLabel || 'Fibre hit positions', String(event.hits.length));
        readout(values, 'Source trials', String(event.tries));
      }
      readout(values, 'ROIs crossed', names.join(', ') || 'None');
    }
    emitFrame();
  }
  function advance() {
    if (!active || unavailable()) { paint(); return false; }
    if (cursor < history.length - 1) { cursor++; paint(); return true; }
    const seed = nextSeed;
    let event = null, message = '';
    try {
      const source = eventSource();
      const frame = source === 'instrument' ? nextInstrumentEvent(inspection, seed)
        : sampleGeometricEvent(plan, selected.upperId, selected.lowerId, seed);
      if (frame) event = { ...frame, source };
      if (!event) message = 'No event in this sampling window. Select Next to try another sample.';
    } catch (error) { message = `Sampling failed. ${error.message}`; }
    appendEntry(event, seed, message);
    paint();
    return Boolean(event && (event.source === 'geometry' || event.reconstructed));
  }
  function inspect() {
    needsInspection = false;
    inspection = selected ? inspectInstrument(plan, selected.upperId, selected.lowerId) : null;
    if (sources.value === 'instrument' && !inspection?.supported) sources.value = 'auto';
    const run = runNavigation?.(selected, inspection);
    if (run?.saved && !unavailable()) {
      ({history, cursor, nextSeed} = run.saved);
      sources.value = run.saved.source;
      delete run.saved;
    }
  }
  function describeInstrument() {
    if (!selected) return null;
    if (needsInspection) inspect();
    const entry = history[cursor];
    const event = entry?.event?.source === 'instrument' ? entry.event : null;
    const blocked = unavailable();
    let roiAction = '';
    if (!blocked && event?.poca && onMarkROI) {
      if (existingROI?.(event, selected, inspection)) roiAction = 'View ROI in survey';
      else if (!markUnavailable(event)) roiAction = 'Mark ROI in survey';
    }
    return { pair: selection(), inspection, blocked, seed: event?.seed ?? FIRST_SEED,
      resumeSeed: event ? nextSeed : undefined, event, roiAction };
  }
  function focusMark() {
    if (!active || mark.disabled) return;
    pause();
    mark.focus({preventScroll:true});
    mark.scrollIntoView({block:'nearest'});
  }
  function adoptInstrumentEvent(event, pair, replay = false) {
    if (keyOf(pair) !== keyOf(selected) || unavailable() || !describeInstrument()?.inspection.supported) return false;
    if (!Number.isInteger(event?.seed) || event.seed < 0 || event.seed > 0xffffffff ||
        !Number.isInteger(event.tries) || event.tries < 1 ||
        !Array.isArray(event.truth) || !Array.isArray(event.fits) || !Array.isArray(event.hits)) return false;
    if (eventSource() === 'geometry') {
      resetHistory();
      sources.value = 'instrument';
    }
    // A reconstructed-only replay and a first-trial miss can share a seed.
    // For fixed deployment physics the seed and trial index identify the actual muon.
    const index = history.findIndex(entry => entry.seed === event.seed && entry.event?.tries === event.tries);
    if (index < 0) appendEntry({ ...event, source: 'instrument' }, event.seed, '', replay);
    else if (index !== cursor) cursor = index;
    else return true;
    if (active) paint();
    return true;
  }
  function displayFirst() {
    if (active && needsInspection) inspect();
    if (active && !document.hidden && !history.length && !unavailable()) advance();
    else paint();
  }
  function selectPair(pair) {
    const run = runNavigation?.(selected, inspection);
    if (run && history[cursor]?.event?.source === 'instrument') {
      run.saved = {history, cursor, nextSeed, source:sources.value};
    }
    selected = pair ?? null;
    pairSelect.value = keyOf(selected);
    resetHistory(); inspection = null; needsInspection = true;
    if (active) displayFirst();
  }
  pairSelect.addEventListener('change', () => {
    if (!allowPairChange()) {
      pairSelect.value = keyOf(selected);
      return;
    }
    selectPair(pairs.find(p => keyOf(p) === pairSelect.value));
  });
  sources.addEventListener('change', () => { resetHistory(); displayFirst(); });
  function update(nextPlan, nextPairs = []) {
    const oldPlan = plan, oldKey = keyOf(selected), oldRate = selected?.hz;
    const oldPairs = pairs;
    plan = nextPlan; pairs = nextPairs || [];
    const requested = keyOf(pendingPair);
    const candidate = pairs.find(p => keyOf(p) === requested) || pairs.find(p => keyOf(p) === oldKey) || pairs[0];
    if (requested && keyOf(candidate) === requested) pendingPair = null;
    const planChanged = oldPlan !== plan;
    const changed = oldKey !== keyOf(candidate) || (oldRate === 0) !== (candidate?.hz === 0) ||
      (planChanged && (hasFlux(oldPlan) !== hasFlux(plan) || !sameSimulationGeometry(oldPlan,plan)));
    if (planChanged || oldPairs.length !== pairs.length || !oldPairs.every((p,i) => keyOf(p) === keyOf(pairs[i]))) {
      const panels = new Map(plan.panels.map(p => [p.id, p.name]));
      const options = pairs.map(p => option(keyOf(p), `${panels.get(p.upperId)} / ${panels.get(p.lowerId)}`));
      pairSelect.replaceChildren(...(options.length ? options : [option('', 'No valid pair')]));
      pairSelect.disabled = pairs.length < 2;
      pairSelect.value = keyOf(candidate);
    }
    if (changed) selectPair(candidate);
    else {
      selected = candidate ?? null;
      if (active && planChanged) paint();
    }
  }
  function setActive(flag) {
    if (active === flag) return;
    active = flag;
    if (flag) displayFirst();
    else { pause(); onFrame(null, {...layers}, null); }
  }
  function preparePair(upperId, lowerId) {
    pendingPair = {upperId,lowerId};
    const pair = pairs.find(p => keyOf(p) === keyOf(pendingPair));
    if (pair) {
      pendingPair = null;
      if (keyOf(pair) !== keyOf(selected)) selectPair(pair);
    }
  }
  function replay(fit) {
    const pair = pairs.find(item => keyOf(item) === keyOf(fit));
    if (!pair) throw Error('The original detector pair is missing. Open the source revision to replay this fit.');
    const blocked = unavailable(pair);
    if (blocked) throw Error(blocked);
    const setup = inspectInstrument(plan, pair.upperId, pair.lowerId);
    const event = replayFit(setup,fit);
    pause();
    preparePair(pair.upperId,pair.lowerId);
    if (!adoptInstrumentEvent(event,pair,true)) throw Error('The source event is unavailable for this layout.');
  }
  function reset() {
    pendingPair = null; sources.value = 'auto';
    selectPair(pairs[0]);
  }
  return { update, setActive, preparePair, reset, describeInstrument, adoptInstrumentEvent, replay, focusMark,
    get currentPair() { return selection(); } };
}
