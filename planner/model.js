// Field plans use millimetres, world X/Y horizontal and +Z upward. Every
// mesh vertex is relative to the part's bounding-box centre.
export const LIMITS = Object.freeze({
  panels: 12, parts: 128, zones: 24, measurements: 64,
  triangles: 12_000, coordinate: 10_000_000, text: 100,
  fileBytes: 8 * 1024 * 1024, batchBytes: 16 * 1024 * 1024
});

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

export function validatePlan(raw) {
  record(raw, 'Plan');
  if (raw.version !== 1) fail('Unsupported plan version. Open a version 1 SciFi field plan.');
  const ids = new Set();
  function identity(item) {
    record(item, 'Plan item');
    const id = item.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(id) ||
        ['__proto__', 'constructor', 'prototype'].includes(id) || ids.has(id)) fail('Plan items need unique, valid IDs.');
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
    ...box(z), kind: oneOf(z.kind, ['roi', 'exclusion'], 'Zone type')
  }));
  const measurements = list(raw.measurements, LIMITS.measurements, 'Measurements').map(m => ({
    ...identity(m), a: point(m.a, 3, 'First point'), b: point(m.b, 3, 'Second point'),
    axis: oneOf(m.axis, ['free', 'x', 'y', 'z'], 'Measurement axis')
  }));
  const s = record(raw.settings, 'Exposure settings');
  return {
    version: 1, name: text(raw.name, 'Plan name'), panels, parts, zones, measurements,
    settings: { intensity: number(s.intensity, 'Vertical intensity', 0, 100000),
      efficiency: number(s.efficiency, 'Efficiency', 0, 1),
      transmission: 'transmission' in s ? number(s.transmission, 'Site transmission', 0, 1) : 1,
      days: number(s.days, 'Exposure days', 0, 36525, true) },
    drawing: drawingSettings(raw.drawing)
  };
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
  return [...mats].filter(([,m]) => m.faces.length).map(([sign,m]) =>
    centredMesh((sign === 1 ? 'Upper' : 'Lower') + ' reinforcement mat', 'Steel', m.vertices, m.faces));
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
  const slab = {id:'slab',name:'Concrete slab',material:'Concrete',x:0,y:0,z:0,w:g.objX,d:g.objY,h:g.objZ};
  const roi = {id:'scan-volume',name:'Inspection volume',kind:'roi',x:0,y:0,z:0,
    w:Math.min(g.objX,g.detX)*0.4,d:Math.min(g.objY,g.detY)*0.4,h:g.objZ*0.5};
  const plan = {
    version:1,name:'SciFi slab survey',panels:planes,parts:[slab, ...rebarMats(g.bars ?? [],g)],zones:[roi],measurements:[],
    settings:{intensity:70,efficiency:1,transmission:1,days:1},
    drawing:{section:[[-g.objX/2,0],[g.objX/2,0]],northDeg:0}
  };
  return validatePlan(plan);
}

export function defaultPlan() {
  // Proposal baseline from SIM.build(DEF) on the live event page. The reduced
  // segment is illustrative ground truth. The pair uses one mean plane per arm.
  const bars = [];
  for (const mesh of [-1,1]) for (const ax of [0,1]) {
    const count = ax === 0 ? 4 : 6; // floor(2 × (half-width − 35 mm cover − 8 mm radius) / 150 mm)
    for (let i=0;i<=count;i++) bars.push({mesh,ax,a:(i-count/2)*150,z:mesh*(ax === 0 ? 82 : 66),r:8});
  }
  bars.find(b => b.mesh === -1 && b.ax === 0 && b.a === -150).corr = {c:110,h:80,r:8*Math.sqrt(0.4)};
  const p = fromLiveGeometry({detX:500,detY:500,objX:1000,objY:800,objZ:250,
    upperZ:377,lowerZ:-377,panelThickness:4,bars});
  Object.assign(p.zones[0],{name:'Rebar inspection volume',x:110,y:-150,z:-82,w:200,d:80,h:70});
  p.zones.push({id:'keep-clear',name:'Bench access strip',kind:'exclusion',x:0,y:365,z:180,w:1000,d:70,h:400});
  p.measurements.push({id:'arm-spacing',name:'Arm separation',a:[-250,-250,377],b:[-250,-250,-377],axis:'z'});
  p.drawing.section = [[-500,-150],[500,-150]];
  return p;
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
