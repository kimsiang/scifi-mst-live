import { DEF, SIM, corrosionSetup, slabGeometryError } from './instrument-core.js';
import { physicalParameters } from './instrument-parameters.js';

// Field plans use millimetres, world X/Y horizontal and +Z upward. Every
// mesh vertex is relative to the part's bounding-box centre.
export const LIMITS = Object.freeze({
  panels: 12, parts: 128, zones: 24, measurements: 64,
  triangles: 12_000, coordinate: 10_000_000, text: 100, eventTrials: 400,
  fileBytes: 8 * 1024 * 1024, batchBytes: 16 * 1024 * 1024
});

// Marking, displaying and reopening a fitted point use the same millimetre grid.
export const roundMm = value => Math.round(value * 1000) / 1000;
export const formatMm = value => roundMm(value).toFixed(3);
export const formatMrad = value => Number.isFinite(value) ? value.toFixed(2) : '–';

export function corrosionSummary(parameters) {
  const {state, z} = corrosionSetup(parameters);
  if (state === 'suspended') return 'Suspended · bottom mesh off';
  if (state === 'off') return 'Off';
  return 'Bottom mesh · slab-local z = ' + roundMm(z) + ' mm';
}

// Keep names in portable plans intact, including duplicates from older surveys.
// Prefix only ambiguous labels with the position in this revision's zone list.
export function zoneLabel(zones, zone) {
  const duplicate = zones.some(other => other.id !== zone.id && other.name === zone.name);
  return duplicate ? `Z${zones.findIndex(other => other.id === zone.id) + 1} · ${zone.name}` : zone.name;
}

let serial = 0;
export function makeId(prefix = 'item') {
  return prefix + '-' + (globalThis.crypto?.randomUUID?.() ||
    (Date.now().toString(36) + '-' + (++serial).toString(36)));
}

function fail(message) { throw new Error(message); }
function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(label + ' must be an object.');
  return value;
}
function text(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > LIMITS.text ||
      /[\u0000-\u001f\u007f]/.test(value)) fail(label + ' needs 1–100 printable characters.');
  return value.trim();
}
function number(value, label, min, max, open = false) {
  if (!Number.isFinite(value) || (open ? value <= min : value < min) || value > max) {
    fail(label + ' must be a finite number ' + (open ? 'above ' : 'from ') + min + ' and at most ' + max + '.');
  }
  return value;
}
const coord = (v, label) => number(v, label, -LIMITS.coordinate, LIMITS.coordinate);
const size = (v, label, planar = false) => number(v, label, 0, LIMITS.coordinate, !planar);
function point(v, n, label) {
  if (!Array.isArray(v) || v.length !== n) fail(label + ' needs ' + n + ' coordinates.');
  return v.map(x => coord(x, label));
}
function list(v, limit, label) {
  if (!Array.isArray(v) || v.length > limit) fail(label + ' must be a list of up to ' + limit + ' items.');
  return v;
}
function oneOf(v, choices, label) {
  if (!choices.includes(v)) fail(label + ' must be one of ' + choices.join(', ') + '.');
  return v;
}
function angle(v, label) {
  if (!Number.isFinite(v)) fail(label + ' must be a finite angle in degrees.');
  return ((v % 360 + 540) % 360) - 180;
}

function meshBounds(vertices) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const v of vertices) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], v[k]);
    hi[k] = Math.max(hi[k], v[k]);
  }
  return { extent: hi.map((end, k) => end - lo[k]), centre: hi.map((end, k) => (end + lo[k]) / 2) };
}

function drawingSettings(raw) {
  const d = record(raw, 'Drawing');
  if (!Array.isArray(d.section) || d.section.length !== 2) fail('Drawing section needs two endpoints.');
  const section = d.section.map(v => point(v, 2, 'Section endpoint'));
  if (section[0].every((v, k) => v === section[1][k])) fail('Section endpoints must be distinct.');
  const out = { section, northDeg: angle(d.northDeg, 'North direction') };
  if ('paper' in d) out.paper = oneOf(d.paper, ['A3', 'A4'], 'Paper');
  for (const key of ['planScale', 'sectionScale']) if (key in d) {
    out[key] = d[key] === 'auto' ? 'auto' : number(d[key], key, 0.01, 1e7);
  }
  if ('ink' in d) {
    if (typeof d.ink !== 'string' || !/^#[\da-f]{6}$/i.test(d.ink)) fail('Drawing ink must be a six-digit hex colour.');
    out.ink = d.ink;
  }
  if ('weight' in d) out.weight = oneOf(d.weight, ['standard', 'bold'], 'Line weight');
  if ('layers' in d) {
    const layers = record(d.layers, 'Drawing layers');
    out.layers = {};
    for (const k of ['parts', 'panels', 'zones', 'dimensions', 'labels']) if (k in layers) {
      if (typeof layers[k] !== 'boolean') fail('Layer visibility must be true or false.');
      out.layers[k] = layers[k];
    }
  }
  return out;
}

// Use the same local corner as the original arm-spacing annotation. The Z
// coordinate is always the effective plane, even when hardware is displayed.
function panelDatum(panel) {
  const angle = panel.yaw * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  return [
    coord(panel.x - c * panel.w / 2 + s * panel.d / 2, 'Panel datum X'),
    coord(panel.y - s * panel.w / 2 - c * panel.d / 2, 'Panel datum Y'),
    panel.z
  ];
}

function isLegacyArmSpacing(m) {
  // Only migrate the original, unedited template. An explicit null means
  // the operator deliberately detached the dimension at these coordinates.
  return !Object.hasOwn(m, 'panelIds') && m.id === 'arm-spacing' &&
    m.name === 'Arm separation' && m.axis === 'z' &&
    m.a[0] === -250 && m.a[1] === -250 && m.a[2] === 377 &&
    m.b[0] === -250 && m.b[1] === -250 && m.b[2] === -377;
}

export function validateIssue(value) {
  const {id, revision, date, datum, state} = record(value, 'Survey issue');
  if (typeof id !== 'string' || !/^[A-F0-9]{12,16}$/.test(id)) {
    fail('Survey ID needs 12–16 uppercase hexadecimal characters.');
  }
  if (!Number.isSafeInteger(revision) || revision < 1) fail('Survey revision must be a positive integer.');
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    fail('Issue date must be a valid calendar date in YYYY-MM-DD format.');
  }
  const label = text(datum, 'Coordinate datum');
  if (label.length > 48) fail('Coordinate datum can have up to 48 characters.');
  const issue = {id, revision, date, datum:label, state:oneOf(state, ['draft', 'reviewed'], 'Issue state')};
  // Surveys exported before v2.7 only have a survey-wide ID and a revision number.
  if (!('revisionId' in value) && !('parentRevisionId' in value)) return issue;
  const {revisionId, parentRevisionId} = value;
  const validKey = key => typeof key === 'string' && /^[A-F0-9]{16}$/.test(key);
  if (!validKey(revisionId)) fail('Revision ID needs 16 uppercase hexadecimal characters.');
  if (parentRevisionId !== null && !validKey(parentRevisionId)) fail('Invalid parent revision ID.');
  if (parentRevisionId === revisionId) fail('A revision cannot be its own parent.');
  if (revision === 1 && parentRevisionId !== null) fail('The first revision cannot have a parent.');
  const result = {...issue, revisionId, parentRevisionId};
  // Keep legacy and unrecognised reviews readable for reissue as drafts.
  const {reviewDigest} = value;
  if (state === 'reviewed' && typeof reviewDigest === 'string' && /^v1:[a-f0-9]{64}$/.test(reviewDigest)) {
    result.reviewDigest = reviewDigest;
  }
  return result;
}

// Only the original instrument arms share its stack by definition. Extra
// panels have their own surveyed spans and can still be used geometrically.
export function linkedStackSpan(panel, plan) {
  if (panel.id !== 'upper-arm' && panel.id !== 'lower-arm') return undefined;
  const setup = plan?.instrument?.parameters ?? (plan?.parts && instrumentCompatibility(plan).parameters);
  return setup ? (setup.nsl - 1) * setup.lever : undefined;
}

function validItemId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(id) &&
    !['__proto__', 'constructor', 'prototype'].includes(id);
}

// A fitted point is historical evidence. Retain it when the operator moves
// the zone, copies the survey, or removes one of the original detectors.
function fitProvenance(value) {
  const fit = record(value, 'ROI source fit');
  const {upperId, lowerId, seed, tries} = fit;
  if (!validItemId(upperId) || !validItemId(lowerId) || upperId === lowerId) fail('Invalid source detector pair.');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) fail('Invalid source event seed.');
  if (!Number.isInteger(tries) || tries < 1 || tries > LIMITS.eventTrials) fail('Invalid source event trial.');
  const setupIssue = validateIssue(fit.setupIssue);
  if (!setupIssue.revisionId) fail('A source fit needs its original revision ID.');
  return {
    source:oneOf(fit.source, ['instrument'], 'Source model'), upperId, lowerId, seed, tries,
    poca:point(fit.poca, 3, 'Original PoCA'), thetaMrad:number(fit.thetaMrad, 'Fitted angle', 0, Math.PI * 1000),
    setupIssue, origin:point(fit.origin, 3, 'Source instrument origin'), parameters:physicalParameters(fit.parameters)
  };
}

export function validatePlan(raw) {
  record(raw, 'Plan');
  if (raw.version !== 1) fail('Unsupported plan version. Open a version 1 SciFi field plan.');
  const ids = new Set();
  function identity(item) {
    record(item, 'Plan item');
    const id = item.id;
    if (!validItemId(id) || ids.has(id)) fail('Plan items need unique, valid IDs.');
    ids.add(id);
    return { id, name: text(item.name, 'Item name') };
  }
  function box(item, height = 'h', allowFlat = false) {
    const out = identity(item);
    for (const k of ['x', 'y', 'z']) out[k] = coord(item[k], out.name + ' ' + k);
    for (const k of ['w', 'd', height]) out[k] = size(item[k], out.name + ' ' + k, allowFlat);
    return out;
  }
  let nTriangles = 0;
  const panels = list(raw.panels, LIMITS.panels, 'Detectors').map(p => {
    const panel = { ...box(p, 't'), role: oneOf(p.role, ['upper', 'lower'], 'Detector arm'), yaw: angle(p.yaw, 'Detector yaw') };
    if ('controlUnitId' in p && p.controlUnitId !== '') panel.controlUnitId = text(p.controlUnitId, 'Control unit ID');
    if ('margin' in p) panel.margin = size(p.margin, 'Detector clearance margin', true);
    if ('stackSpan' in p) panel.stackSpan = size(p.stackSpan, 'Superlayer centre span', true);
    return panel;
  });
  const parts = list(raw.parts, LIMITS.parts, 'Structural parts').map(p => {
    record(p, 'Structural part');
    const mesh = 'vertices' in p || 'faces' in p;
    const part = { ...box(p, 'h', mesh), material: text(p.material, 'Material') };
    if (!mesh) return part;
    part.faces = list(p.faces, LIMITS.triangles - nTriangles, 'Mesh triangles');
    if (!part.faces.length) fail('A mesh needs at least one triangle.');
    nTriangles += part.faces.length;
    part.vertices = list(p.vertices, 3 * part.faces.length, 'Mesh vertices').map(v => point(v, 3, 'Mesh vertex'));
    part.faces = part.faces.map(face => {
      if (!Array.isArray(face) || face.length !== 3 || new Set(face).size !== 3 ||
          face.some(i => !Number.isInteger(i) || i < 0 || i >= part.vertices.length)) fail('Invalid triangle indices in ' + part.name + '.');
      return [...face];
    });
    const bounds = meshBounds(part.vertices);
    for (const [k, dim] of ['w', 'd', 'h'].entries()) {
      const eps = Math.max(1e-7, part[dim] * 1e-9);
      if (Math.abs(bounds.centre[k]) > eps || Math.abs(bounds.extent[k] - part[dim]) > eps) {
        fail('Mesh dimensions must match its centred vertices in ' + part.name + '.');
      }
    }
    return part;
  });
  const zones = list(raw.zones, LIMITS.zones, 'Zones').map(z => ({
    ...box(z), kind: oneOf(z.kind, ['roi', 'exclusion'], 'Zone type'),
    ...('provenance' in z ? {provenance:fitProvenance(z.provenance)} : {})
  }));
  const measurements = [];
  for (const m of list(raw.measurements, LIMITS.measurements, 'Measurements')) {
    const dimension = {
      ...identity(m), a: point(m.a, 3, 'First point'), b: point(m.b, 3, 'Second point'),
      axis: oneOf(m.axis, ['free', 'x', 'y', 'z'], 'Measurement axis')
    };
    const links = isLegacyArmSpacing(m) ? ['upper-arm', 'lower-arm'] : m.panelIds;
    if (links === null) {
      dimension.panelIds = null;
    } else if (links !== undefined) {
      if (!Array.isArray(links) || links.length !== 2 || links[0] === links[1] ||
          links.some(id => typeof id !== 'string' || !id)) {
        fail('A linked dimension needs two distinct detector IDs.');
      }
      const [a, b] = links.map(id => panels.find(panel => panel.id === id));
      // Removing a detector also removes dimensions that depend on it.
      if (!a || !b) continue;
      dimension.panelIds = [...links];
      dimension.a = panelDatum(a);
      dimension.b = panelDatum(b);
    }
    measurements.push(dimension);
  }
  const s = record(raw.settings, 'Exposure settings');
  let instrument;
  if ('instrument' in raw) {
    const saved = record(raw.instrument, 'Instrument');
    // Let older surveys reopen for geometric inspection even if their mats
    // do not fit. resolveInstrument applies strict validation before transport.
    instrument = { parameters: physicalParameters(saved.parameters, {allowLegacySlab:true}) };
    // Recompute the annotation from the controls. Preserve the original field
    // set for older reviewed files, whose digest predates this annotation.
    if ('corrosion' in saved && !slabGeometryError(instrument.parameters)) {
      instrument.corrosion = corrosionSetup(instrument.parameters);
    }
  }
  const plan = {
    ...(instrument ? { instrument } : {}),
    ...('issue' in raw ? {issue:validateIssue(raw.issue)} : {}),
    version: 1, name: text(raw.name, 'Plan name'), panels, parts, zones, measurements,
    settings: { intensity: number(s.intensity, 'Vertical intensity', 0, 100000),
      efficiency: number(s.efficiency, 'Efficiency', 0, 1),
      transmission: 'transmission' in s ? number(s.transmission, 'Site transmission', 0, 1) : 1,
      days: number(s.days, 'Exposure days', 0, 36525, true) },
    drawing: drawingSettings(raw.drawing)
  };
  // Fill missing legacy spans. Preserve any explicit mismatch for operator
  // correction while the clearance check uses the instrument's actual span.
  for (const panel of panels) {
    if (panel.stackSpan !== undefined) continue;
    const span = linkedStackSpan(panel, plan);
    if (span !== undefined) panel.stackSpan = span;
  }
  return plan;
}

function centredMesh(name, material, vertices, faces) {
  const { extent: [w,d,h], centre: [x,y,z] } = meshBounds(vertices);
  for (const dim of [w,d,h]) size(dim, 'Imported span in mm', true);
  return { id: makeId('part'), name: text(name, 'Part name'), material: text(material, 'Material'),
    x, y, z, w, d, h, vertices: vertices.map(v => [v[0]-x, v[1]-y, v[2]-z]), faces };
}

// The live simulator defines bars by axis, transverse offset and height.
// Group each mat into one mesh. Changes in bar radius form explicit shoulders.
function rebarMats(bars, g) {
  const mats = new Map();
  for (const bar of list(bars, 500, 'Reinforcement bars')) {
    const axis = oneOf(bar.ax, [0,1], 'Bar axis');
    const mat = oneOf(bar.mesh, [-1,1], 'Bar mat');
    const r = size(bar.r, 'Bar radius');
    const offset = coord(bar.a, 'Bar offset'), z = coord(bar.z, 'Bar elevation');
    const transverseSpan = axis === 0 ? g.objY : g.objX;
    if (Math.abs(z) + r > g.objZ / 2 || Math.abs(offset) + r > transverseSpan / 2) {
      fail('Reinforcement extends outside the concrete slab. Check the bar positions and diameter.');
    }
    if (!mats.has(mat)) mats.set(mat, {vertices: [], faces: []});
    const {vertices,faces} = mats.get(mat);
    const span = (axis === 0 ? g.objX : g.objY) / 2;
    let spans = [[-span, span, r]];
    if (bar.corr) {
      const c = coord(bar.corr.c, 'Local steel loss centre'), h = size(bar.corr.h, 'Local steel loss half-length');
      const reduced = number(bar.corr.r, 'Reduced radius', 0, r);
      spans = [[-span,c-h,r], [c-h,c+h,reduced], [c+h,span,r]];
    }
    for (const [lo, hi, rad] of spans) {
      if (hi <= lo || rad === 0) continue;
      const base = vertices.length, sides = 8;
      for (const end of [lo,hi]) for (let i=0; i<sides; i++) {
        const theta = 2*Math.PI*i/sides, tr = offset + rad*Math.cos(theta), elev = z + rad*Math.sin(theta);
        vertices.push(axis === 0 ? [end,tr,elev] : [tr,end,elev]);
      }
      for (let i=0; i<sides; i++) {
        const j=(i+1)%sides;
        faces.push([base+i,base+j,base+sides+j], [base+i,base+sides+j,base+sides+i]);
      }
      for (let i=1;i<sides-1;i++) {
        faces.push([base,base+i+1,base+i], [base+sides,base+sides+i,base+sides+i+1]);
      }
    }
  }
  return [...mats].filter(([,m]) => m.faces.length).map(([sign,m]) => {
    const which = sign === 1 ? 'Upper' : 'Lower';
    const part = centredMesh(which + ' reinforcement mat', 'Steel', m.vertices, m.faces);
    part.id = which.toLowerCase() + '-mat';
    return part;
  });
}

function canonicalSetup(parameters) {
  const G = SIM.build(parameters);
  function meanElevation(side) {
    const stations = G.sls.filter(s => s.trk === side);
    return stations.reduce((sum, s) => sum + s.mid, 0) / stations.length;
  }
  return {detX:parameters.detX, detY:parameters.detY,
    objX:parameters.objX, objY:parameters.objY, objZ:parameters.objZ,
    upperZ:meanElevation(0), lowerZ:meanElevation(1), panelThickness:G.slT,
    bars:G.bars, void:G.void, parameters};
}

function structuralParts(g) {
  const parts = [{id:'slab', name:'Concrete slab', material:'Concrete',
    x:0, y:0, z:0, w:g.objX, d:g.objY, h:g.objZ}, ...rebarMats(g.bars ?? [],g)];
  if (g.void) {
    // The transport engine treats this subvolume as air wherever it is clear of steel.
    const v = record(g.void, 'Simulated air cavity');
    const edge = 2 * size(v.h, 'Cavity half-size');
    parts.push({id:'air-cavity', name:'Simulated air cavity', material:'Air',
      x:coord(v.cx,'Cavity X'), y:coord(v.cy,'Cavity Y'), z:coord(v.cz,'Cavity Z'),
      w:edge, d:edge, h:edge});
  }
  return parts;
}

export function fromLiveGeometry(g) {
  record(g, 'Live geometry');
  for (const key of ['detX','detY','objX','objY','objZ','panelThickness']) size(g[key], key);
  coord(g.upperZ, 'Upper plane elevation'); coord(g.lowerZ, 'Lower plane elevation');
  if (g.upperZ <= g.lowerZ) fail('The upper effective plane must be above the lower plane.');
  const planes = ['upper', 'lower'].map(role => ({
    id: role + '-arm', name: (role === 'upper' ? 'Upper' : 'Lower') + ' SciFi arm', role,
    x:0, y:0, z:role === 'upper' ? g.upperZ : g.lowerZ, w:g.detX, d:g.detY, t:g.panelThickness, yaw:0
  }));
  const parameters = 'parameters' in g ? physicalParameters(g.parameters, {live:true}) : null;
  if (parameters && ['objX','objY','objZ'].some(key => !near(g[key], parameters[key]))) {
    fail('Slab dimensions differ from the instrument setup.');
  }
  // The compact URL handoff omits bulky bar meshes. Rebuild those from the
  // exact transferred parameters. Older payloads without metadata remain geometric.
  if (parameters && (g.bars === undefined || g.void === undefined)) {
    const canonical = canonicalSetup(parameters);
    g = {...g, bars:g.bars ?? canonical.bars, void:g.void === undefined ? canonical.void : g.void};
  }
  const roi = {id:'scan-volume',name:'Inspection ROI',kind:'roi',x:0,y:0,z:0,
    w:Math.min(g.objX,g.detX)*0.4,d:Math.min(g.objY,g.detY)*0.4,h:g.objZ*0.5};
  const plan = {
    version:1,name:'SciFi slab survey',panels:planes,parts:structuralParts(g),zones:[roi],measurements:[],
    ...(parameters ? {instrument:{parameters, corrosion:corrosionSetup(parameters)}} : {}),
    settings:{intensity:70,efficiency:1,transmission:1,days:1},
    drawing:{section:[[-g.objX/2,0],[g.objX/2,0]],northDeg:0}
  };
  return validatePlan(plan);
}

export function defaultPlan() {
  const p = fromLiveGeometry(canonicalSetup(DEF));
  Object.assign(p.zones[0],{name:'Rebar ROI',x:110,y:-150,z:-82,w:200,d:80,h:70});
  p.zones.push({id:'keep-clear',name:'Bench access strip',kind:'exclusion',x:0,y:365,z:180,w:1000,d:70,h:400});
  p.measurements.push({id:'arm-spacing',name:'Arm separation',
    panelIds:p.panels.map(panel => panel.id),
    a:panelDatum(p.panels[0]), b:panelDatum(p.panels[1]), axis:'z'});
  p.drawing.section = [[-500,-150],[500,-150]];
  return p;
}

const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
  Math.abs(a-b) <= Math.max(1e-7, Math.abs(b)*1e-10);

function sameRows(a, b, compare) {
  if (!a || !b) return !a && !b;
  return a.length === b.length && a.every((row, i) =>
    row.length === b[i].length && row.every((v,j) => compare(v, b[i][j])));
}

function samePart(actual, expected, origin) {
  return actual.material.trim().toLowerCase() === expected.material.toLowerCase() &&
    ['x','y','z'].every((k,i) => near(actual[k]-origin[i], expected[k])) &&
    ['w','d','h'].every(k => near(actual[k], expected[k])) &&
    sameRows(actual.faces, expected.faces, (a,b) => a === b) &&
    sameRows(actual.vertices, expected.vertices, near);
}

// A full comparison includes topology and local vertices. Matching labels, IDs
// or bounding boxes alone cannot establish that a material model is still valid.
// Cache the canonical template, never a mutable input plan or a compatibility result.
let previousKey, previousParts;
function canonicalParts(parameters) {
  const key = JSON.stringify(parameters);
  if (key !== previousKey) {
    previousParts = structuralParts(canonicalSetup(parameters));
    previousKey = key;
  }
  return previousParts;
}

function matchStructure(plan, physical) {
  const slabs = plan.parts.filter(p => !p.vertices && p.material.trim().toLowerCase() === 'concrete');
  if (slabs.length !== 1) return null;
  const origin = [slabs[0].x, slabs[0].y, slabs[0].z];
  const expected = canonicalParts(physical);
  if (plan.parts.length !== expected.length) return null;
  const byRole = new Map(), unused = new Set(plan.parts);
  for (const ref of expected) {
    const found = [...unused].find(part => samePart(part, ref, origin));
    if (!found) return null;
    unused.delete(found);
    byRole.set(ref.id, found);
  }
  return {origin, byRole};
}

// This checks target provenance only. The event adapter separately checks
// whether the selected two panels are representable by the SciFi instrument.
function resolveInstrument(plan) {
  const legacy = !Object.hasOwn(plan, 'instrument');
  const containsAir = plan.parts.some(p => p.material.trim().toLowerCase() === 'air');
  // Old field plans did not record fibre settings or show the native cavity.
  // Only known baseline geometry can be inferred. If no air part is visible,
  // run the older layout with the cavity switched off.
  const parameters = legacy
    ? physicalParameters({...DEF, voidOn:containsAir ? DEF.voidOn : 0}, {live:true})
    : physicalParameters(plan.instrument.parameters);
  const structure = matchStructure(plan, parameters);
  if (!structure) {
    const reason = legacy
      ? 'This plan has no saved instrument setup and its structure differs from the SciFi baseline.'
      : 'The slab, steel, or air geometry differs from the saved SciFi material model.';
    return {ok:false, reason};
  }
  const reason = legacy
    ? 'Legacy plan. Baseline SciFi response is assumed; the displayed air geometry sets the cavity model.'
    : 'Structure matches the saved SciFi instrument setup.';
  return {ok:true, reason, legacy, parameters, ...structure};
}

export function instrumentCompatibility(plan) {
  try {
    const info = resolveInstrument(plan);
    if (!info.ok) return info;
    const {byRole, ...publicInfo} = info;
    return publicInfo;
  } catch (err) {
    return {ok:false, reason:err.message};
  }
}

// Apply edits made in the instrument inspector back into the same field plan.
// New geometry is expressed in simulator-local coordinates. The field origin
// restores all original survey coordinates, including translated instruments.
export function overlayInstrumentSetup(plan, upperId, lowerId, setup, origin) {
  const old = validatePlan(plan);
  const before = resolveInstrument(old);
  if (!before.ok) fail(before.reason);
  const base = origin === undefined ? before.origin : point(origin,3,'Instrument origin');
  if (!base.every((v,i) => near(v, before.origin[i]))) fail('The instrument origin changed since it was opened.');
  const roles = new Map([[upperId,'upper'], [lowerId,'lower']]);
  for (const [id,role] of roles) {
    if (!old.panels.some(p => p.id === id && p.role === role)) fail('The selected instrument pair changed.');
  }
  if (upperId === lowerId) fail('Select two distinct instrument panels.');
  const incoming = fromLiveGeometry(setup);
  if (!incoming.instrument) fail('The returning instrument setup has no saved parameters.');
  const after = resolveInstrument(incoming);
  if (!after.ok) fail(after.reason);
  const source = canonicalSetup(incoming.instrument.parameters);
  if (incoming.panels.some(p => !near(p.w, source.detX) || !near(p.d, source.detY) ||
      !near(p.t, source.panelThickness) || !near(p.z, p.role === 'upper' ? source.upperZ : source.lowerZ))) {
    fail('Returning detector planes differ from the instrument readout settings.');
  }
  const used = new Set([...old.panels,...old.zones,...old.measurements,...before.byRole.values()].map(o => o.id));
  function inWorld(p) {
    return {...p, x:p.x+base[0], y:p.y+base[1], z:p.z+base[2]};
  }
  old.parts = incoming.parts.map(p => {
    const previous = before.byRole.get(p.id);
    let id = previous?.id ?? p.id;
    if (!previous && used.has(id)) id = makeId('part');
    used.add(id);
    return {...inWorld(p), id, name:previous?.name ?? p.name};
  });
  old.panels = old.panels.map(p => {
    const selectedRole = roles.get(p.id);
    if (!selectedRole) return p;
    const update = inWorld(incoming.panels.find(q => q.role === selectedRole));
    return {...p, x:update.x, y:update.y, z:update.z, w:update.w, d:update.d, t:update.t,
      yaw:update.yaw, stackSpan:update.stackSpan};
  });
  old.instrument = incoming.instrument;
  return validatePlan(old);
}

const UNIT_SCALE = {mm:1, cm:10, m:1000};
function scalar(token) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) fail('Invalid mesh coordinate: ' + token);
  const v = Number(token);
  if (!Number.isFinite(v)) fail('Mesh coordinates must be finite.');
  return v;
}
function position(tokens, scale) {
  if (tokens.length !== 3) fail('A vertex needs three XYZ coordinates.');
  return tokens.map(t => coord(scalar(t)*scale, 'Mesh coordinate in mm'));
}

// Share vertices within a part without welding distinct parts. Count triangles
// during parsing so oversized inputs never create an unbounded display model.
function meshBuilder(name, material, budget) {
  const vertices = [], faces = [], indices = new Map();
  function index(v) {
    const key = v.join(',');
    if (!indices.has(key)) { indices.set(key,vertices.length); vertices.push(v); }
    return indices.get(key);
  }
  return {
    add(a,b,c) {
      if (++budget.triangles > LIMITS.triangles) fail('Import exceeds the 12,000-triangle budget. Simplify the mesh before importing.');
      const ab = b.map((v,k) => v-a[k]), ac = c.map((v,k) => v-a[k]);
      const cross = [ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]];
      if (cross.every(v => v === 0)) fail('The mesh contains a degenerate triangle.');
      faces.push([index(a),index(b),index(c)]);
    },
    finish() {
      if (!faces.length) fail('A mesh part contains no triangle faces.');
      if (++budget.parts > LIMITS.parts) fail('Import exceeds 128 structural parts.');
      return centredMesh(name,material,vertices,faces);
    }
  };
}

// Ear clipping respects concave OBJ face boundaries. The largest normal
// component chooses a stable 2-D projection for a planar polygon.
function triangulate(poly, emit) {
  if (poly.length === 3) { emit(...poly); return; }
  if (poly.length > 256) fail('Triangulate OBJ faces with more than 256 corners before import.');
  const normal = [0,0,0];
  for (let i=0; i<poly.length; i++) {
    const a=poly[i], b=poly[(i+1)%poly.length];
    for (let k=0; k<3; k++) normal[k] += (a[(k+1)%3]-b[(k+1)%3])*(a[(k+2)%3]+b[(k+2)%3]);
  }
  const mag = Math.hypot(...normal);
  if (!mag) fail('Degenerate or self-intersecting OBJ polygon.');
  const span = Math.max(...meshBounds(poly).extent);
  const distanceTolerance = Math.max(1e-9, span*1e-7);
  const origin = poly[0];
  if (poly.some(v => Math.abs(v.reduce((s,q,k) => s+(q-origin[k])*normal[k],0))/mag > distanceTolerance)) {
    fail('Triangulate nonplanar OBJ polygons before import.');
  }
  const abs=normal.map(Math.abs), drop=abs.indexOf(Math.max(...abs));
  const u=(drop+1)%3, v=(drop+2)%3, direction=Math.sign(normal[drop]);
  const turn=(a,b,c) => direction*((b[u]-a[u])*(c[v]-a[v])-(b[v]-a[v])*(c[u]-a[u]));
  const boundary = [...poly], eps=span*span*1e-12;
  while (boundary.length > 3) {
    let found = false;
    for (let i=0; i<boundary.length; i++) {
      const a=boundary[(i+boundary.length-1)%boundary.length], b=boundary[i], c=boundary[(i+1)%boundary.length];
      if (turn(a,b,c) <= eps) continue;
      const interior=boundary.some(p => p !== a && p !== b && p !== c &&
        turn(a,b,p) >= -eps && turn(b,c,p) >= -eps && turn(c,a,p) >= -eps);
      if (interior) continue;
      emit(a,b,c); boundary.splice(i,1); found=true; break;
    }
    if (!found) fail('Cannot triangulate OBJ polygon. Export a triangulated mesh.');
  }
  emit(...boundary);
}

function decode(bytes) {
  try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { fail('Expected UTF-8 geometry text or a complete binary STL.'); }
}
function parseObj(bytes, filename, scale, budget) {
  const vertices=[], groups=new Map();
  let object='', group='', material='Unspecified';
  for (const line of decode(bytes).replace(/\\\r?\n/g,' ').split(/\r?\n/)) {
    const tokens=line.split('#')[0].trim().split(/\s+/);
    const [command,...args]=tokens;
    if (command === 'v') {
      if (args.length !== 3 && args.length !== 4) fail('Use XYZ vertices, optionally with a homogeneous weight.');
      const w = args.length === 4 ? scalar(args[3]) : 1;
      if (!w) fail('An OBJ vertex has zero homogeneous weight.');
      vertices.push(position(args.slice(0,3),scale/w));
      if (vertices.length > LIMITS.triangles*8) fail('Too many OBJ vertices. Export a simplified triangulated surface.');
    } else if (command === 'o') {
      object = args.join(' '); group = '';
    } else if (command === 'g') {
      group = args.join(' ');
    } else if (command === 'usemtl') {
      material=text(args.join(' '),'OBJ material');
    } else if (command === 'f') {
      if (args.length < 3 || args.length > 256) fail('OBJ faces must have 3 to 256 corners.');
      const polygon = args.map(ref => {
        if (!/^[+-]?\d+(?:\/[+-]?\d+|\/(?:[+-]?\d+)?\/[+-]?\d+)?$/.test(ref)) fail('Invalid OBJ face reference.');
        const n=Number(ref.split('/')[0]), index=n>0 ? n-1 : vertices.length+n;
        if (!n || !Number.isSafeInteger(index) || !vertices[index]) fail('OBJ face refers to an unknown vertex.');
        return vertices[index];
      });
      const name = [object, group && group !== object ? group : ''].filter(Boolean).join(' / ') || filename;
      const key = JSON.stringify([name,material]);
      if (!groups.has(key)) {
        if (groups.size >= LIMITS.parts-budget.parts) fail('Import exceeds 128 structural parts.');
        groups.set(key,meshBuilder(name,material,budget));
      }
      triangulate(polygon,groups.get(key).add);
    } else if (['p','l','curv','curv2','surf'].includes(command)) {
      fail('Only polygonal OBJ surfaces are supported. Tessellate curves or lines before import.');
    }
  }
  if (!groups.size) fail('No polygon faces found in OBJ.');
  return [...groups.values()].map(g => g.finish());
}
function parseStl(buffer, filename, scale, budget) {
  const view=new DataView(buffer), n=buffer.byteLength >= 84 ? view.getUint32(80,true) : 0;
  if (buffer.byteLength === 84 + n*50) {
    if (!n || n > LIMITS.triangles-budget.triangles) fail('Binary STL must fit the remaining triangle budget.');
    const builder=meshBuilder(filename,'Unspecified',budget);
    for (let i=0;i<n;i++) {
      const start=84+i*50+12, vertices=[];
      for (let j=0;j<3;j++) vertices.push([0,1,2].map(k => coord(view.getFloat32(start+12*j+4*k,true)*scale,'Binary STL coordinate')));
      builder.add(...vertices);
    }
    return [builder.finish()];
  }
  const lines=decode(buffer).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const parts=[];
  let i=0;
  function next(pattern, expected) {
    const m=pattern.exec(lines[i++] || '');
    if (!m) fail('Malformed ASCII STL. Expected ' + expected + '.');
    return m;
  }
  while (i<lines.length) {
    const name=next(/^solid(?:\s+(.*))?$/i,'solid')[1] || filename;
    const builder=meshBuilder(name,'Unspecified',budget);
    while (i<lines.length && !/^endsolid\b/i.test(lines[i])) {
      const normal=next(/^facet\s+normal\s+(.+)$/i,'facet normal')[1].split(/\s+/);
      if (normal.length !== 3) fail('A facet normal needs three coordinates.');
      normal.forEach(scalar);
      next(/^outer\s+loop$/i,'outer loop');
      const vertices=[];
      for (let k=0;k<3;k++) vertices.push(position(next(/^vertex\s+(.+)$/i,'vertex')[1].split(/\s+/),scale));
      next(/^endloop$/i,'endloop');
      next(/^endfacet$/i,'endfacet');
      builder.add(...vertices);
    }
    next(/^endsolid(?:\s+.*)?$/i,'endsolid');
    parts.push(builder.finish());
  }
  if (!parts.length) fail('No solids found in STL.');
  return parts;
}

export async function importMeshes(files, unit) {
  oneOf(unit,['mm','cm','m'],'CAD length unit');
  const batch=Array.from(files ?? []);
  if (!batch.length || batch.length > LIMITS.parts) fail('Choose 1–128 OBJ or STL files.');
  let bytes=0;
  for (const file of batch) {
    if (!/\.(?:obj|stl)$/i.test(file.name)) fail('Supported geometry files are OBJ and STL.');
    number(file.size,'File size in bytes',0,LIMITS.fileBytes,true);
    bytes+=file.size;
  }
  if (bytes > LIMITS.batchBytes) fail('The CAD batch exceeds 16 MiB.');
  const parts=[], budget={triangles:0,parts:0};
  for (const file of batch) {
    try {
      const buffer=await file.arrayBuffer(), name=file.name.replace(/\.[^.]+$/,'') || 'CAD part';
      const parse=/\.obj$/i.test(file.name) ? parseObj : parseStl;
      parts.push(...parse(buffer,name,UNIT_SCALE[unit],budget));
    } catch (err) { fail(file.name + ' — ' + err.message); }
  }
  return parts;
}
