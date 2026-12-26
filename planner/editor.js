import { formatMm, formatMrad, importMeshes, makeId, LIMITS, roundMm, zoneLabel } from './model.js';
import { clearanceEnvelope, placeNewPanel } from './clearance.js';
import { displayEventId } from './event-id.js';

const GROUPS = [
  ['panels', 'Detectors'], ['zones', 'ROI and exclusions'],
  ['parts', 'Structure'], ['measurements', 'Dimensions'],
];
const AXES = ['x', 'y', 'z'];
const ICONS = {
  upper: 'M3 9 12 4l9 5-9 5z M3 13l9 5 9-5',
  lower: 'M3 11 12 6l9 5-9 5z M3 15l9 5 9-5',
  roi: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5 M9 12h6m-3-3v6',
  exclusion: 'M4 5h16v14H4z M5 16l7-10m0 12 7-11',
  parts: 'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 5 9-5 M12 12v9',
  measurements: 'M3 16 16 3l5 5L8 21z M8 12l3 3m1-7 3 3',
  add: 'M12 5v14 M5 12h14', import: 'M12 15V3m-4 4 4-4 4 4 M4 14v6h16v-6',
  place: 'M12 3v4m0 10v4M3 12h4m10 0h4 M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0z',
  copy: 'M8 8h12v13H8z M4 16H3V3h12v1', remove: 'M4 6h16 M9 6V3h6v3 M7 7l1 14h8l1-14',
};
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', ICONS[key]);
  svg.append(path);
  return svg;
}
function button(label, handler, glyph, className = '') {
  const node = el('button', `edi-btn ${className}`);
  node.type = 'button';
  if (glyph) node.append(icon(glyph));
  node.append(document.createTextNode(label));
  node.addEventListener('click', handler);
  return node;
}
function typeOf(group, obj) {
  if (group === 'panels') return [obj.role, obj.role === 'upper' ? 'Upper detector' : 'Lower detector'];
  if (group === 'zones') return [obj.kind, obj.kind === 'roi' ? 'Region of interest (ROI)' : 'Exclusion zone'];
  if (group === 'parts') return ['parts', obj.vertices ? 'Imported structure' : 'Structure'];
  return ['measurements', 'Dimension'];
}
function lengthOf(m) {
  const delta = m.b.map((b, i) => b - m.a[i]);
  return m.axis === 'free' ? Math.hypot(...delta) : Math.abs(delta[AXES.indexOf(m.axis)]);
}
function option(value, title) {
  const node = el('option', '', title);
  node.value = value;
  return node;
}
function labelledField(title, control) {
  const label = el('label', 'edi-field');
  label.append(el('span', '', title), control);
  return label;
}
export function distinctName(objects, base, start = 1) {
  const existing = new Set(objects.map(obj => obj.name));
  let n = start;
  while (existing.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

export function focusInView(control) {
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function createEditor(host, { onChange, onSelect, onPick, onMessage, onReplay, onPending, onUndo, getConflict }) {
  let plan, selection, formKey, listKey, bindings = [], importPending = false;
  const objectButtons = new Map();
  const fields = new Map();
  const drafts = new Map();
  let lastListSelection = null;
  const root = el('section', 'edi-root');
  const top = el('div', 'edi-head');
  const title = el('h2', '', 'Scene objects');
  const total = el('span', 'edi-count');
  top.append(title, total);
  const library = el('div', 'edi-list');
  library.setAttribute('role', 'group');
  library.setAttribute('aria-label', 'Scene objects');
  const commands = el('div', 'edi-toolbar');
  const addMenu = el('div', 'edi-menu');
  const importer = el('div', 'edi-import');
  const form = el('div', 'edi-properties');
  root.append(top, commands, addMenu, importer, library, form);
  host.replaceChildren(root);

  const strip = document.getElementById('selection-strip');
  const added = document.getElementById('roi-added');
  const addedStatus = document.getElementById('roi-added-status');
  const phone = window.matchMedia('(max-width: 800px)');
  const bar = el('div', 'edi-quick-bar');
  const summary = el('div', 'edi-quick-summary');
  const selectedName = el('strong');
  const position = el('span');
  summary.setAttribute('role', 'status');
  summary.append(selectedName, position);
  const edit = button('Edit', () => openPanel('edit'), null, 'edi-quick-edit');
  const add = button('Add', () => openPanel('add'), 'add', 'edi-quick-add');
  const back = button('Back to scene', returnToScene, null, 'edi-back');
  form.id = 'object-properties';
  addMenu.id = 'object-choices';
  edit.setAttribute('aria-controls', form.id);
  add.setAttribute('aria-controls', addMenu.id);
  bar.append(summary, edit, add, back);
  strip.classList.add('edi-root');
  strip.append(bar);

  const addButton = button('Add object', () => openPanel(addMenu.hidden ? 'add' : null), 'add');
  const importButton = button('Import CAD', () => openPanel(importer.hidden ? 'import' : null), 'import');
  addButton.setAttribute('aria-controls', addMenu.id);
  commands.append(addButton, importButton);
  function setPanel(mode) {
    addMenu.hidden = mode !== 'add';
    importer.hidden = mode !== 'import';
    form.hidden = phone.matches && mode !== 'edit';
    edit.hidden = add.hidden = !!mode;
    back.hidden = !mode;
    addButton.setAttribute('aria-expanded', String(!addMenu.hidden));
    importButton.setAttribute('aria-expanded', String(!importer.hidden));
  }
  function clearRegionFeedback() {
    added.hidden = true;
  }
  form.addEventListener('input', clearRegionFeedback);
  function confirmRegion() {
    setPanel(null);
    addedStatus.querySelector('strong').textContent = 'Added ' + locate()[1].name;
    added.hidden = false;
    addedStatus.focus({ preventScroll: true });
    if (phone.matches) strip.scrollIntoView({ block: 'end' });
    else added.scrollIntoView({ block: 'nearest' });
  }
  function focusObject() {
    setPanel(null);
    const current = objectButtons.get(selection);
    if (phone.matches) focusInView(current ? edit : add);
    else focusInView(current ?? addButton);
  }
  function openPanel(mode, target) {
    setPanel(mode);
    if (phone.matches) strip.scrollIntoView({ block: 'start' });
    if (target) focusInView(target);
    else if (mode === 'add') focusInView(addMenu.querySelector('button'));
    else if (mode === 'import') focusInView(importer.querySelector('select'));
    else if (mode === 'edit') focusInView(form.querySelector('input'));
  }
  function focusPending() {
    const draft = drafts.values().next().value;
    if (!draft) return;
    onSelect(draft.id);
    openPanel('edit', fields.get(draft.title));
  }
  function reset() {
    drafts.clear();
    formKey = null;
  }
  function returnToScene() {
    setPanel(null);
    const scene = document.querySelector('#scene canvas');
    scene.focus({ preventScroll: true });
    scene.scrollIntoView({ block: 'center' });
  }
  function startPick(mode, trigger) {
    setPanel(null);
    onPick(mode, trigger);
  }
  function restorePick(trigger) {
    openPanel(addMenu.contains(trigger) ? 'add' : 'edit', trigger);
  }
  function enterCoordinates(mode, firstPoint) {
    if (mode === 'measure' && !addObject('measurements', firstPoint)) return;
    const fields = form.querySelectorAll('.edi-coords input');
    openPanel('edit', fields[firstPoint ? 3 : 0]);
  }
  strip.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || back.hidden) return;
    event.preventDefault();
    if (!importer.hidden) openPanel('add', importButton);
    else {
      const trigger = addMenu.hidden ? edit : add;
      setPanel(null);
      focusInView(trigger);
    }
  });
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const trigger = !addMenu.hidden ? addButton : !importer.hidden ? importButton : null;
    if (trigger) { event.preventDefault(); setPanel(null); focusInView(trigger); }
  });

  function locate(id = selection) {
    for (const [group] of GROUPS) {
      const object = plan[group].find(item => item.id === id);
      if (object) return [group, object];
    }
    return [];
  }
  function change(group, values, id) {
    try {
      if (values.length > LIMITS[group]) throw new Error(`A plan can contain up to ${LIMITS[group]} ${GROUPS.find(([key]) => key === group)[1].toLowerCase()} objects.`);
      return onChange({ ...plan, [group]: values }, id) !== false;
    } catch (err) { onMessage(err.message); return false; }
  }
  function patchSelected(update) {
    const [group, selected] = locate();
    if (selected) return change(group, plan[group].map(obj => obj.id === selected.id ? { ...obj, ...update } : obj), selected.id);
  }
  function appendObject(group, item) {
    if (group === 'panels') {
      delete item.controlUnitId;
      item = placeNewPanel(item, plan, LIMITS.coordinate);
      if (!item) {
        onMessage('No free detector position found at this elevation. Move a detector or review the exclusions.');
        return false;
      }
    }
    return change(group, [...plan[group], item], item.id);
  }
  function addObject(type, firstPoint) {
    const part = plan.parts[0];
    const center = { x: part?.x ?? 0, y: part?.y ?? 0, z: part?.z ?? 0 };
    let group, obj;
    if (['upper', 'lower'].includes(type)) {
      group = 'panels';
      const prior = plan.panels.find(p => p.role === type);
      const template = prior || plan.panels[0] || {w: 500, d: 500, t: 4, yaw: 0};
      const halfDepth = clearanceEnvelope(template, plan).t / 2;
      const z = center.z + (type === 'upper' ? 1 : -1) * ((part?.h ?? 250) / 2 + 100 + halfDepth);
      obj = { ...template, x: prior?.x ?? center.x, y: prior?.y ?? center.y, z: prior?.z ?? z, role: type,
        name: distinctName(plan.panels, type === 'upper' ? 'Upper detector' : 'Lower detector') };
    } else if (['roi', 'exclusion'].includes(type)) {
      group = 'zones';
      obj = { ...center, w: 200, d: 200, h: 100, kind: type,
        name: distinctName(plan.zones, type === 'roi' ? 'ROI' : 'Exclusion zone') };
    } else if (type === 'parts') {
      group = 'parts';
      obj = { ...center, w: 400, d: 400, h: 200, material: 'Concrete', name: distinctName(plan.parts, 'Structure') };
    } else {
      group = 'measurements';
      const a = firstPoint ?? [center.x, center.y, center.z];
      const dx = a[0] + 100 <= LIMITS.coordinate ? 100 : -100;
      obj = { a, b: [a[0] + dx, a[1], a[2]], axis: 'free', name: distinctName(plan.measurements, 'Dimension') };
    }
    obj.id = makeId(group);
    return appendObject(group, obj);
  }
  function choice(type, label, accessibleName) {
    const item = button(label, () => {
      if (addObject(type)) openPanel('edit');
    }, type, `edi-choice edi-${type}`);
    if (accessibleName) item.setAttribute('aria-label', accessibleName);
    return item;
  }
  function choiceGroup(label, ...items) {
    const group = el('fieldset', 'edi-choices');
    group.append(el('legend', '', label), ...items);
    addMenu.append(group);
    return group;
  }
  choiceGroup('Detectors', choice('upper', 'Upper', 'Upper detector'), choice('lower', 'Lower', 'Lower detector'));
  choiceGroup('Regions', choice('roi', 'ROI', 'Region of interest (ROI)'), choice('exclusion', 'Exclusion', 'Exclusion zone'));
  const structures = choiceGroup('Structures', choice('parts', 'Structure'));
  const pickDimension = button('Pick points', event => startPick('measure', event.currentTarget), 'place', 'edi-choice edi-measurements');
  pickDimension.setAttribute('aria-label', 'Pick points for dimension');
  choiceGroup('Dimensions', choice('measurements', 'Manual', 'Manual dimension'), pickDimension);

  // Reuse the same form and event handlers when the inspector moves below the scene.
  function arrangeInspector() {
    commands.hidden = phone.matches;
    importButton.classList.toggle('edi-choice', phone.matches);
    if (phone.matches) {
      structures.append(importButton);
      bar.before(added);
      strip.append(addMenu, importer, form);
    } else {
      commands.append(importButton);
      library.before(addMenu, importer);
      library.after(added, form);
    }
    setPanel(null);
  }
  arrangeInspector();
  phone.addEventListener('change', arrangeInspector);

  const units = el('select');
  for (const [value, label] of [['mm', 'Millimetres (mm)'], ['cm', 'Centimetres (cm)'], ['m', 'Metres (m)']]) units.append(option(value, label));
  const pickFiles = el('input');
  pickFiles.type = 'file'; pickFiles.multiple = true; pickFiles.accept = '.obj,.stl'; pickFiles.hidden = true;
  const choose = button('Choose mesh files', () => pickFiles.click(), 'import', 'edi-solid');
  importer.append(el('p', 'edi-hint', 'Select STL or OBJ files that share a coordinate origin. Choose the units used in the source model.'),
    labelledField('Source units', units), choose, pickFiles);
  pickFiles.addEventListener('change', async () => {
    if (importPending || !pickFiles.files.length) return;
    const files = Array.from(pickFiles.files);
    const target = plan;
    pickFiles.value = ''; importPending = true; choose.disabled = true;
    try {
      const parts = await importMeshes(files, units.value);
      if (target !== plan) throw new Error('The layout changed during import. Choose the files again to add them to the current layout.');
      if (change('parts', [...plan.parts, ...parts], parts[0].id)) {
        openPanel('edit');
        onMessage(`Imported ${parts.length} structure ${parts.length === 1 ? 'part' : 'parts'}.`);
      }
    } catch (err) { onMessage(err.message); }
    finally { importPending = false; choose.disabled = false; }
  });

  function listObjects() {
    // Keep the same buttons during editing and scene-camera updates so keyboard focus remains stable.
    const signature = JSON.stringify(GROUPS.map(([group]) => plan[group].map(o => [o.id, o.name, typeOf(group, o)[0]])));
    if (signature !== listKey) {
      listKey = signature;
      const scroll = library.scrollTop;
      const fragment = document.createDocumentFragment();
      const openGroups = new Map(Array.from(library.querySelectorAll('details'), node => [node.dataset.group, node.open]));
      objectButtons.clear();
      for (const [group, groupName] of GROUPS) {
        if (!plan[group].length) continue;
        const section = el('details', 'edi-group');
        section.dataset.group = group;
        section.open = openGroups.get(group) ?? group !== 'parts';
        const summary = el('summary', 'edi-kind');
        summary.append(el('span', '', groupName), el('span', 'edi-group-count', String(plan[group].length)));
        section.append(summary);
        for (const obj of plan[group]) {
          const [key, label] = typeOf(group, obj);
          const row = el('button', `edi-object edi-${key}`);
          const name = group === 'zones' ? zoneLabel(plan.zones, obj) : obj.name;
          row.type = 'button'; row.setAttribute('aria-label', `${name}, ${label}`);
          row.append(icon(key), el('span', '', name));
          row.addEventListener('click', () => {
            onSelect(obj.id);
            openPanel(phone.matches ? 'edit' : null);
          });
          objectButtons.set(obj.id, row);
          section.append(row);
        }
        fragment.append(section);
      }
      total.textContent = String(objectButtons.size);
      if (!objectButtons.size) fragment.append(el('p', 'edi-hint', 'Add a detector or import a structure to start your layout.'));
      library.replaceChildren(fragment);
      library.scrollTop = scroll;
    }
    for (const [id, row] of objectButtons) row.setAttribute('aria-pressed', String(id === selection));
    if (selection !== lastListSelection && !host.hidden) {
      const row = objectButtons.get(selection);
      if (row) {
        row.parentElement.open = true;
        const viewport = library.getBoundingClientRect(), item = row.getBoundingClientRect();
        if (item.top < viewport.top) library.scrollTop += item.top - viewport.top;
        else if (item.bottom > viewport.bottom) library.scrollTop += item.bottom - viewport.bottom;
      }
      lastListSelection = selection;
    }
  }

  function sourceFit() {
    const panel = el('div','edi-source');
    const id = el('output');
    id.setAttribute('aria-live','off');
    const revision = el('span');
    const point = el('span');
    const shift = el('span');
    const warning = el('span','edi-replay-warning');
    warning.setAttribute('role','alert');
    const replay = button('Replay source event', () => {
      try {
        onReplay(locate()[1].provenance);
      } catch (error) {
        warning.textContent = error.message;
        warning.scrollIntoView({block:'nearest'});
      }
    });
    panel.append(el('strong','','Source fit'), id, revision, point, shift, replay, warning);
    form.append(panel);
    bindings.push(item => {
      const fit = item.provenance;
      const issue = fit.setupIssue;
      displayEventId(id,fit,fit);
      revision.textContent = 'Setup R' + issue.revision + ' · ' + issue.revisionId.slice(0,8);
      if (issue.id !== plan.issue.id) revision.textContent += ' · Survey ' + issue.id;
      const original = fit.poca.map(roundMm);
      point.textContent = 'Survey PoCA (' + original.map(formatMm).join(', ') + ')\u00a0mm · ' + formatMrad(fit.thetaMrad) + '\u00a0mrad';
      const offset = Math.hypot(...AXES.map((axis,i) => item[axis] - original[i]));
      shift.textContent = 'Centre offset ' + formatMm(offset) + ' mm';
      warning.textContent = '';
    });
  }

  // Put feedback across the full row, even when the field occupies one
  // column of the X/Y/Z or dimension grid.
  function feedbackAfter(field, feedback) {
    (field.closest('.edi-coords') ?? field.closest('.edi-field')).after(feedback);
  }

  const warning = el('div', 'edi-feedback edi-conflict');
  const detail = el('span');
  detail.id = 'edit-conflict-detail';
  detail.setAttribute('role', 'alert');
  detail.tabIndex = -1;
  let conflictField;
  const undoEdit = button('Undo', () => {
    const title = conflictField.getAttribute('aria-label');
    onUndo();
    const field = fields.get(title);
    if (field && !warning.isConnected) focusInView(field);
  });
  const allConflicts = button('All conflicts', () => {
    const list = document.getElementById('conflicts');
    list.scrollTop = 0;
    focusInView(list);
  });
  allConflicts.setAttribute('aria-controls', 'conflicts');
  warning.append(detail, undoEdit, allConflicts);
  function clearConflict() {
    warning.remove();
    if (conflictField?.getAttribute('aria-describedby') === detail.id) conflictField.removeAttribute('aria-describedby');
    conflictField = null;
  }
  function showConflict(field, focus) {
    const conflict = getConflict();
    if (!conflict || !field) return;
    conflictField = field;
    field.setAttribute('aria-describedby', detail.id);
    allConflicts.textContent = 'All conflicts (' + conflict.count + ')';
    feedbackAfter(field, warning);
    detail.textContent = conflict.detail;
    if (focus) detail.focus({preventScroll:true});
    warning.scrollIntoView({block:'nearest'});
  }

  function inspector(group, obj) {
    const [glyph, label] = typeOf(group, obj);
    const heading = el('div', `edi-selection edi-${glyph}`);
    heading.append(icon(glyph), el('h3', '', label));
    form.append(heading);
    function input(label, read, write, opts = {}) {
      const field = el(opts.options ? 'select' : 'input');
      if (opts.options) for (const [k, v] of opts.options) field.append(option(k, v));
      else if (opts.number) {
        field.type = 'number'; field.step = 'any'; field.required = true;
        field.min = opts.positive || opts.nonnegative ? '0' : String(-LIMITS.coordinate);
        field.max = String(LIMITS.coordinate);
        if (opts.angle) { field.removeAttribute('min'); field.removeAttribute('max'); }
      } else { field.type = 'text'; field.maxLength = LIMITS.text; field.required = !opts.optional; }
      if (opts.readOnly) field.readOnly = true;
      const title = opts.fullLabel || label;
      const key = obj.id + ':' + title;
      field.setAttribute('aria-label', title);
      fields.set(title, field);
      const feedback = el('div', 'edi-feedback');
      const error = el('span', 'edi-error');
      error.id = 'edit-error-' + fields.size;
      error.setAttribute('role', 'alert');
      const restore = button('Restore', () => {
        clearDraft();
        sync(locate()[1]);
        onPending();
        focusInView(field);
      });
      restore.setAttribute('aria-label', 'Restore ' + title);
      feedback.append(error, restore);
      function rememberDraft(message) {
        const first = !drafts.size;
        drafts.set(key, {id:obj.id, title, value:field.value, error:message});
        if (first) onPending();
      }
      function clearDraft() {
        drafts.delete(key);
        feedback.remove();
        field.setCustomValidity('');
        field.removeAttribute('aria-invalid');
        if (conflictField === field) field.setAttribute('aria-describedby', detail.id);
        else field.removeAttribute('aria-describedby');
      }
      function showError(message) {
        field.setCustomValidity(message);
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-describedby', error.id);
        if (!feedback.isConnected) feedbackAfter(field, feedback);
        if (error.textContent !== message) error.textContent = message;
      }
      const sync = item => {
        const draft = drafts.get(key);
        const value = draft?.value ?? String(read(item));
        if (field.value !== value) field.value = value;
        if (draft?.error) showError(draft.error);
      };
      bindings.push(sync);
      function commit(focus = false) {
        const [, current] = locate();
        if (current?.id !== obj.id || field.readOnly) return;
        const v = opts.number ? field.valueAsNumber : field.value.trim();
        field.setCustomValidity('');
        if (opts.positive && v <= 0) field.setCustomValidity(label + ' must be greater than 0 mm.');
        if (!opts.number && !opts.optional && !v) field.setCustomValidity('Enter a value for ' + label + '.');
        if (!field.validity.valid) {
          const message = field.validationMessage;
          rememberDraft(message);
          showError(message);
          feedback.scrollIntoView({block:'nearest'});
          return;
        }
        clearDraft();
        const changed = read(current) !== v && patchSelected(write(v, current));
        if (field.isConnected) sync(locate()[1]);
        onPending();
        if (changed && (opts.number || opts.clearance)) showConflict(fields.get(title), focus);
      }
      field.addEventListener('input', () => rememberDraft());
      field.addEventListener('change', () => commit());
      field.addEventListener('blur', () => {
        // Returning to the applied value before blur need not fire change.
        if (drafts.has(key) && !drafts.get(key).error) commit();
      });
      field.addEventListener('keydown', e => {
        if (e.key === 'Enter' && field.tagName === 'INPUT') { e.preventDefault(); commit(true); }
      });
      return labelledField(label, field);
    }
    const prop = (key, title, opts) => input(title, item => item[key], value => ({ [key]: value }), opts);
    const line = (title, nodes) => {
      const group = el('fieldset', 'edi-coords');
      group.append(el('legend', '', title), ...nodes);
      form.append(group);
    };
    form.append(prop('name', 'Name'));
    if (group === 'panels') {
      form.append(prop('role', 'Pairing bank', { clearance:true, options: [['upper', 'Upper'], ['lower', 'Lower']] }),
        input('Control unit ID (optional)', item => item.controlUnitId ?? '', value => ({ controlUnitId: value }), { optional: true }));
    }
    if (group === 'zones') form.append(prop('kind', 'Zone type', { clearance:true, options: [['roi', 'Region of interest (ROI)'], ['exclusion', 'Exclusion zone']] }));
    if (group === 'parts') form.append(prop('material', 'Material label', {clearance:true}));
    if (group === 'measurements') {
      if (obj.panelIds) {
        form.append(el('p','edi-hint','Linked to detector positions. Detach to edit the endpoints independently.'),
          button('Detach dimension', () => patchSelected({panelIds:null}), 'measurements'));
      }
      form.append(prop('axis', 'Measure along', { options: [['free', '3D distance'], ['x', 'X axis'], ['y', 'Y axis'], ['z', 'Z axis']] }));
      for (const key of ['a', 'b']) {
        const point = key.toUpperCase();
        line(`Point ${point} (mm)`, AXES.map((axis, i) => input(axis.toUpperCase(), item => item[key][i],
          (value, cur) => ({ [key]: cur[key].map((old, n) => n === i ? value : old) }), { number: true, readOnly: !!obj.panelIds, fullLabel: `Point ${point}, ${axis.toUpperCase()} (mm)` })));
      }
      const value = el('output', 'edi-distance');
      bindings.push(item => { value.textContent = `Distance  ${lengthOf(item).toLocaleString(undefined, { maximumFractionDigits: 2 })} mm`; });
      form.append(value, button('Pick a new dimension', event => startPick('measure', event.currentTarget), 'measurements'));
    } else {
      line('Survey centre (mm)', AXES.map(axis => prop(axis, axis.toUpperCase(), { number: true, fullLabel: `Centre ${axis.toUpperCase()} (mm)` })));
      if (obj.provenance) sourceFit();
      else if (obj.kind === 'roi') form.append(el('p','edi-hint','No source event recorded.'));
      const thickness = group === 'panels' ? 't' : 'h';
      line(obj.vertices ? 'Mesh bounds (mm)' : group === 'panels' ? 'Panel dimensions (mm)' : 'Dimensions (mm)',
        [['w', 'Width'], ['d', 'Depth'], [thickness, group === 'panels' ? 'Thickness' : 'Height']].map(([key, label]) =>
          prop(key, label, { number: true, positive: true, readOnly: !!obj.vertices, fullLabel: `${label} (mm)` })));
      if (group === 'panels') {
        const envelope = el('output', 'edi-distance');
        bindings.push(item => {
          const box = clearanceEnvelope(item, plan);
          const size = [box.w, box.d, box.t].map(n => +n.toFixed(3));
          envelope.textContent = 'Clearance envelope  ' + size.join(' × ') + ' mm';
        });
        form.append(prop('yaw', 'Rotation about Z (°)', { number: true, angle: true }),
          input('Clearance margin per face (mm)', item => item.margin ?? 0, margin => ({margin}), {number:true, nonnegative:true}),
          envelope, el('p', 'edi-hint', 'Dashed outlines include the stack. Add measured clearance for frames, electronics and cabling.'));
      }
      form.append(button('Place in scene', event => startPick('place', event.currentTarget), 'place'));
    }
    const actions = el('div', 'edi-actions');
    actions.append(button('Duplicate', duplicate, 'copy'), button('Remove', remove, 'remove', 'edi-delete'));
    form.append(actions);
  }
  function duplicate() {
    const [group, obj] = locate();
    if (!obj) return;
    const copy = { ...obj, id: makeId(group), name: distinctName(plan[group], `${obj.name.slice(0, 87)} copy`) };
    if (group === 'measurements') {
      copy.panelIds = null;
      copy.a = obj.a.map((v, i) => i === 0 ? v + 20 : v);
      copy.b = obj.b.map((v, i) => i === 0 ? v + 20 : v);
    } else if (group !== 'panels') copy.x += Math.max(10, Math.round(obj.w * .15));
    if (appendObject(group, copy)) openPanel('edit');
  }
  function remove() {
    const [group, obj] = locate();
    if (!obj) return;
    const remaining = plan[group].filter(item => item.id !== obj.id);
    const linked = plan.measurements.filter(m => m.panelIds?.includes(obj.id));
    const index = plan[group].indexOf(obj);
    const next = remaining[index] ?? remaining[index - 1] ??
      GROUPS.flatMap(([key]) => key === group ? [] : plan[key]).find(item => !linked.includes(item));
    if (!change(group, remaining, next?.id ?? null)) return;
    setPanel(null);
    focusInView(objectButtons.get(selection) ?? (phone.matches ? add : addButton));
    if (linked.length) onMessage('Removed ' + obj.name + ' and linked dimensions (' + linked.length + ').');
  }
  function render(nextPlan, id) {
    if (nextPlan !== plan || id !== selection) {
      clearRegionFeedback();
      clearConflict();
    }
    plan = nextPlan; selection = id;
    for (const [key, draft] of drafts) {
      if (!locate(draft.id)[1]) drafts.delete(key);
    }
    listObjects();
    const [group, selected] = locate();
    edit.disabled = !selected;
    selectedName.textContent = group === 'zones' && selected ? zoneLabel(plan.zones, selected) : selected?.name ?? 'No object selected';
    if (!selected) {
      position.textContent = objectButtons.size ? 'Select in scene or list' : 'Add an object to start';
      if (!form.hidden && phone.matches) setPanel(null);
    } else if (group === 'measurements') {
      position.textContent = `Distance ${+lengthOf(selected).toFixed(2)} mm`;
    } else {
      position.textContent = 'Survey · ' + AXES.map(axis => `${axis.toUpperCase()} ${formatMm(selected[axis])}`).join('   ') + '\u00a0mm';
    }
    const key = selected ? `${group}:${selected.id}:${typeOf(group, selected)[0]}:${!!selected.panelIds}:${!!selected.provenance}` : '';
    if (key !== formKey) {
      formKey = key; bindings = []; fields.clear(); form.replaceChildren();
      if (selected) inspector(group, selected);
      else if (objectButtons.size) form.append(el('p', 'edi-hint', 'Select an object in the scene or list to edit its geometry.'));
    }
    if (selected) bindings.forEach(sync => sync(selected));
  }
  return { render, restorePick, enterCoordinates, confirmRegion, clearRegionFeedback, focusObject,
    pending: () => drafts.size > 0, focusPending, reset,
    openDetectorMenu: role => openPanel('add', addMenu.querySelector('.edi-' + role)),
    focusSelection: () => openPanel('edit') };
}
