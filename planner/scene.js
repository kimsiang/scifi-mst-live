// Orthographic, Z-up survey viewer. Model coordinates are in millimetres.
// The same projection drives rendering, hit testing, placement and dragging.
import { zoneLabel } from './model.js';
import { buildHardwareView } from './hardware-render.js';
import { clearanceEnvelope } from './clearance.js';
import { displayPath } from './instrument-events.js';

const PI = Math.PI, RAD = PI / 180;
const ISO = { az: -57 * RAD, el: 25 * RAD };
const CAMERAS = {
  iso: ISO, orbit: ISO, perspective: ISO, '3d': ISO,
  top: { az: -PI / 2, el: PI / 2 },
  front: { az: -PI / 2, el: 0 },
  side: { az: 0, el: 0 }
};
const FACES = [
  [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
  [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]
];
const PALETTE = {
  upper: ['#325688', '#5391d3', '#a4daff'],
  lower: ['#1b6263', '#389c98', '#8aede2'],
  roi: ['#d99338', '#f5b24f', '#ffd084'],
  exclusion: ['#cb586b', '#dc6c75', '#ffa3a8'],
  part: ['#344e65', '#6f889a', '#a7bac6']
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a, b) => a.map((v, i) => v - b[i]);
const midpoint = (a, b) => a.map((v, i) => (v + b[i]) / 2);
const point = p => [p.x, p.y, p.z];
const EPS = 1e-7;
const mono = 'ui-monospace, SFMono-Regular, Consolas, monospace';
const numberFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const fmt = n => numberFormat.format(n);
const navigationHelp = 'Arrow keys orbit, plus and minus zoom, Home fits the scene.';
const surveyHelp = 'Survey geometry, orbitable three-dimensional view. ' + navigationHelp + ' Use Scene objects for precise placement.';
const pickHelp = 'Survey geometry. Press Tab for numeric entry or Escape to cancel. ' + navigationHelp;
const eventHelp = 'Event tracks over the deployment geometry. Drag anywhere to orbit. ' + navigationHelp;
const validPoint = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

const clamp = (num, low, high) => Math.max(low, Math.min(high, num));

function boxVertices(obj) {
  const angle = (obj.yaw || 0) * RAD;
  const c = Math.cos(angle), s = Math.sin(angle);
  const dz = (obj.t ?? obj.h) / 2;
  return [-dz, dz].flatMap(z => [[-1,-1], [1,-1], [1,1], [-1,1]].map(([ix, iy]) => {
    const dx = ix * obj.w / 2, dy = iy * obj.d / 2;
    return [obj.x + c * dx - s * dy, obj.y + s * dx + c * dy, obj.z + z];
  }));
}

function niceStep(value) {
  const unit = 10 ** Math.floor(Math.log10(Math.max(EPS, value)));
  const scaled = value / unit;
  return (scaled >= 5 ? 5 : scaled >= 2 ? 2 : 1) * unit;
}

function makeFrame(camera, center, corners, width, height, zoom, hardwareView) {
  const ca = Math.cos(camera.az), sa = Math.sin(camera.az);
  const ce = Math.cos(camera.el), se = Math.sin(camera.el);
  const right = [-sa, ca, 0], up = [-se * ca, -se * sa, ce], depth = [ce * ca, ce * sa, se];
  let rx = 1, ry = 1;
  for (const p of corners) {
    const delta = minus(p, center);
    rx = Math.max(rx, Math.abs(dot(delta, right)));
    ry = Math.max(ry, Math.abs(dot(delta, up)));
  }
  const marginX = hardwareView ? Math.min(48, width * .08) : Math.min(78, width * .13);
  const marginY = hardwareView ? Math.min(32, height * .08) : Math.min(56, height * .15);
  const scale = Math.max(.000001, Math.min((width / 2 - marginX) / rx, (height / 2 - marginY) / ry) * zoom);
  const cx = width / 2, cy = height * .49;
  function project(p) {
    const v = minus(p, center);
    return [cx + dot(v, right) * scale, cy - dot(v, up) * scale, dot(v, depth)];
  }
  function plane(x, y, axis, value) {
    const dx = (x - cx) / scale, dy = (cy - y) / scale;
    const origin = center.map((c, i) => c + right[i] * dx + up[i] * dy);
    const along = (value - origin[axis]) / depth[axis];
    return origin.map((v, i) => v + depth[i] * along);
  }
  return { right, up, depth, scale, project, plane };
}

// Barycentric interpolation gives the actual 3-D point under the pointer on
// both yawed detector faces and arbitrary triangulated CAD surfaces.
function hitFace(face, x, y) {
  const pts = face.screen;
  for (let j = 1; j < pts.length - 1; j++) {
    const a = pts[0], b = pts[j], c = pts[j + 1];
    const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(det) < EPS) continue;
    const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det;
    const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det;
    const w = 1 - u - v;
    if (Math.min(u, v, w) >= -EPS) {
      return {
        zScreen: u * a[2] + v * b[2] + w * c[2],
        world: face.world[0].map((n, i) => u * n + v * face.world[j][i] + w * face.world[j + 1][i])
      };
    }
  }
  return null;
}

export function createScene(host, { onSelect, onMove, onPick, onFirstPaint } = {}) {
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', surveyHelp);
  canvas.setAttribute('role', 'img');
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;cursor:grab';
  host.append(canvas);
  const ctx = canvas.getContext('2d');
  let plan = { parts: [], panels: [], zones: [], measurements: [] }, view = {};
  let visibleTruth = [];
  let camera = { ...ISO }, zoomLevel = 1, width = 1, height = 1, frame;
  let objectGeometry = [], pickFaces = [], guideHits = [], extent, boundsCorners, center;
  // Reuse the CAD layer between events; its projection changes only with the
  // plan, camera, viewport or coverage guides. This matters for imported meshes.
  let sceneCache = null, sceneKey = null, eventBounds, hardware;
  let drag = null, pinch = null, queued = false;
  const pointers = new Map();

  function buildGeometry() {
    objectGeometry = [];
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    const extend = p => p.forEach((n, i) => { low[i] = Math.min(low[i], n); high[i] = Math.max(high[i], n); });
    function add(obj, kind) {
      const mesh = kind === 'part' && obj.vertices?.length && obj.faces?.length;
      const vertices = mesh ? obj.vertices.map(v => [v[0] + obj.x, v[1] + obj.y, v[2] + obj.z]) : boxVertices(obj);
      for (const p of vertices) extend(p);
      objectGeometry.push({ obj, kind, vertices, faces: mesh ? obj.faces : FACES, mesh: !!mesh });
    }
    for (const obj of plan.parts) add(obj, 'part');
    for (const obj of plan.panels) {
      add(obj, obj.role);
      if (view.showClearance) boxVertices(clearanceEnvelope(obj, plan)).forEach(extend);
    }
    for (const obj of plan.zones) add(obj, obj.kind);
    for (const measure of plan.measurements) { extend(measure.a); extend(measure.b); }
    if (!Number.isFinite(low[0])) { low.fill(-250); high.fill(250); }
    sceneKey = null;
    // The effective planner planes lie between physical tracking stations.
    // Leave space for their hits, while excluding arbitrarily distant PoCAs
    // from the view fit. This bound is independent of the current event.
    const pad = Math.max(1, ...minus(high, low)) * .35;
    eventBounds = [low.map(v => v - pad), high.map(v => v + pad)];
    hardware = view.readOnly && view.hardware && plan.panels.length ? buildHardwareView(plan, view.slabMode) : null;
    if (hardware) hardware.bounds.forEach(extend);
    center = midpoint(low, high);
    extent = Math.max(1, ...minus(high, low));
    boundsCorners = boxVertices({ x: center[0], y: center[1], z: center[2],
      w: Math.max(4, high[0] - low[0]), d: Math.max(4, high[1] - low[1]), h: Math.max(4, high[2] - low[2]) });
  }
  function line(a, b, color, weight = 1, dash = []) {
    ctx.strokeStyle = color; ctx.lineWidth = weight; ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
  }
  function poly(points, fill, outline, weight = 1, dash = []) {
    ctx.beginPath(); ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (outline) { ctx.strokeStyle = outline; ctx.lineWidth = weight; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([]); }
  }
  function drawGround() {
    const gridZ = hardware ? hardware.floor : boundsCorners[0][2] - extent * .07;
    const step = niceStep(extent * .21), span = 10 * step;
    const gx = Math.round(center[0] / step) * step, gy = Math.round(center[1] / step) * step;
    const p = frame.project;
    for (let i = -10; i <= 10; i++) {
      const x = gx + i * step, y = gy + i * step;
      const color = hardware ? (i % 5 ? '#47678135' : '#65829b48') : (i % 5 ? '#1c374b' : '#29485e');
      line(p([x, gy - span, gridZ]), p([x, gy + span, gridZ]), color, .7);
      line(p([gx - span, y, gridZ]), p([gx + span, y, gridZ]), color, .7);
    }
    // Ground contacts help resolve depth without obscuring lower trackers.
    if (hardware) {
      const station = plan.panels[0], halfX = station.w / 2 + 82, halfY = station.d / 2 + 82;
      const footprint = [[-1,-1],[1,-1],[1,1],[-1,1]].map(([sx,sy]) =>
        p([station.x + sx*halfX, station.y + sy*halfY, gridZ]));
      ctx.save(); ctx.shadowColor = '#020911aa'; ctx.shadowBlur = 8;
      poly(footprint, '#05121b8c'); ctx.restore();
      return;
    }
    for (const shape of objectGeometry) {
      if (shape.kind !== 'lower') continue;
      poly(shape.vertices.slice(0, 4).map(v => p([v[0], v[1], gridZ])), '#06131d66');
    }
  }
  function drawBodies() {
    const faces = [], detectorLabels = [], byId = new Map();
    function addFace(shape, world, screen, faceIndex) {
      const zone = shape.kind === 'roi' || shape.kind === 'exclusion';
      let winding = 0;
      for (let j = 0; j < screen.length; j++) {
        const a = screen[j], b = screen[(j + 1) % screen.length];
        winding += a[0] * b[1] - b[0] * a[1];
      }
      // Imported triangles may have inconsistent winding; both sides are valid.
      if (!shape.mesh && winding > .01 && !zone) return;
      faces.push({ shape, world, screen, faceIndex, z: screen.reduce((s, p) => s + p[2], 0) / screen.length });
    }
    for (const shape of objectGeometry) {
      const projected = shape.vertices.map(frame.project);
      shape.faces.forEach((indices, i) => {
        const screen = indices.map(j => projected[j]);
        if (screen.length >= 3 && screen.every(Boolean)) addFace(shape, indices.map(j => shape.vertices[j]), screen, i);
      });
      byId.set(shape.obj.id, shape);
      if (shape.kind === 'upper' || shape.kind === 'lower') detectorLabels.push(shape);
    }
    if (view.showCoverage) {
      for (const pair of (view.pairs || [])) {
        const upper = byId.get(pair.upperId), lower = byId.get(pair.lowerId);
        if (!upper || !lower) continue;
        // A light ray bundle traces matched points in the two active apertures.
        // It is a geometric guide. It does not encode a likelihood or rate.
        for (let i = 4; i < 8; i++) {
          line(frame.project(upper.vertices[i]), frame.project(lower.vertices[i]), '#73cec973', 1, [4, 6]);
        }
        line(frame.project(point(upper.obj)), frame.project(point(lower.obj)), '#91e5dc80', 1.35, [2, 5]);
      }
    }
    faces.sort((a, b) => a.z - b.z);
    for (const face of faces) {
      const { shape, screen, faceIndex } = face;
      const selected = !view.readOnly && shape.obj.id === view.selectedId, color = PALETTE[shape.kind] || PALETTE.part;
      const zone = shape.kind === 'roi' || shape.kind === 'exclusion';
      const isPanel = shape.kind === 'upper' || shape.kind === 'lower';
      if (zone) {
        poly(screen, color[0] + '0d', color[2] + (selected ? 'df' : '91'), selected ? 1.7 : 1, [4, 3]);
      } else if (isPanel) {
        poly(screen, faceIndex === 1 ? color[1] : color[0], selected ? '#eef8ff' : color[2], selected ? 2 : 1.15);
        if (faceIndex === 1) {
          // Sparse ruled fill identifies active surfaces at any zoom.
          for (let i = 1; i < 10; i++) {
            const t = i / 10, interp = (a, b) => a.map((v, j) => v + t * (b[j] - v));
            line(interp(screen[0], screen[1]), interp(screen[3], screen[2]), '#d6f3ff5e', .75);
          }
          for (let i = 1; i < 4; i++) {
            const t = i / 4, interp = (a, b) => a.map((v, j) => v + t * (b[j] - v));
            line(interp(screen[0], screen[3]), interp(screen[1], screen[2]), '#0b25394d', .6);
          }
        }
      } else if (!shape.mesh && /^air$/i.test(shape.obj.material || '')) {
        // The transport model assigns this internal cavity to air.
        poly(screen, '#a0e9f414', selected ? '#f4ffff' : '#b3e6ef', selected ? 1.8 : 1, [3,3]);
      } else if (shape.mesh) {
        const a = minus(face.world[1], face.world[0]), b = minus(face.world[2], face.world[0]);
        const n = [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
        const lit = Math.abs(dot(n, [.3, -.4, .866]) / (Math.hypot(...n) || 1));
        const light = Math.round(30 + 28 * lit);
        const isSteel = /steel|iron|rebar/i.test(shape.obj.material || '');
        const hue = isSteel ? '31, 28%, ' : '202, 19%, ';
        poly(screen, 'hsla(' + hue + light + '%, .82)', selected ? '#bedbed63' : null, .6);
      } else {
        poly(screen, color[faceIndex === 1 ? 1 : 0] + (faceIndex === 1 ? '80' : 'bb'),
          selected ? '#f0f6ff' : '#8ba5b7c9', selected ? 1.9 : 1);
      }
    }
    function outline(vertices, color) {
      const v = vertices.map(frame.project);
      for (let i = 0; i < 4; i++) {
        line(v[i], v[(i + 1) % 4], color, 1, [3, 3]);
        line(v[4 + i], v[4 + (i + 1) % 4], color, 1, [3, 3]);
        line(v[i], v[4 + i], color, 1, [3, 3]);
      }
    }
    if (view.showClearance) {
      for (const {obj} of detectorLabels) {
        const box = clearanceEnvelope(obj, plan);
        if (box.t > obj.t || box.w > obj.w) outline(boxVertices(box), PALETTE[obj.role][2] + '99');
      }
    }
    for (const shape of objectGeometry.filter(s => s.kind === 'roi')) {
      const selected = !view.readOnly && shape.obj.id === view.selectedId;
      outline(shape.vertices, selected ? '#ffe6a5' : '#f8bb67');
    }
    pickFaces = faces;
    return detectorLabels;
  }
  function drawAnnotations(detectors) {
    guideHits = [];
    const labels = [], p = frame.project;
    for (const measure of plan.measurements) {
      const a = p(measure.a);
      const component = ['x', 'y', 'z'].indexOf(measure.axis);
      const delta = minus(measure.b, measure.a), length = component < 0 ? Math.hypot(...delta) : Math.abs(delta[component]);
      const tint = measure.id === view.selectedId ? '#ffffff' : '#f5e9ac';
      const end = component < 0 ? measure.b : measure.a.map((n, i) => i === component ? measure.b[i] : n);
      const b = p(end);
      if (component >= 0) line(b, p(measure.b), '#b8c9c6', .8, [2, 4]);
      line(a, b, tint, 1.6, [5, 3]);
      for (const v of [a, b]) { ctx.beginPath(); ctx.arc(v[0], v[1], 3, 0, 2 * PI); ctx.fillStyle = tint; ctx.fill(); }
      labels.push({ anchor: midpoint(a, b), text: fmt(length) + ' mm', color: tint, id: measure.id, dx: 7 });
    }
    const selectedZone = !view.readOnly && plan.zones.find(z => z.id === view.selectedId);
    if (selectedZone) labels.push({ anchor: p(point(selectedZone)), text: zoneLabel(plan.zones, selectedZone), color: PALETTE[selectedZone.kind][2], id: selectedZone.id, dx: -16 });
    // Keep selected equipment labelled even with many imported components.
    const shown = detectors.length <= 6 ? detectors : detectors.filter(d => d.obj.id === view.selectedId);
    for (const det of shown) {
      const rightmost = det.vertices.map(p).reduce((a, b) => a[0] > b[0] ? a : b);
      labels.push({ anchor: rightmost, text: det.obj.name, color: PALETTE[det.kind][2], id: det.obj.id, dx: 12 });
    }
    const placed = [];
    ctx.font = '11px ' + mono;
    for (const item of labels) {
      const label = String(item.text || '').slice(0, 22);
      const w = ctx.measureText(label).width + 12, h = 20;
      const x = clamp(item.anchor[0] + item.dx, 4, width - w - 4);
      let y = clamp(item.anchor[1] - 12, 5, height - h - 4);
      // With little spare horizontal space, keep the label at the edge of
      // the canvas rather than moving it back over the central particle path.
      if (x <= item.anchor[0] && item.dx > 0) y = clamp(y - h, 5, height - h - 4);
      for (let j = 0; j < 10 && placed.some(r => x < r.x + r.w + 3 && x + w > r.x - 3 && y < r.y + h && y + h > r.y); j++) {
        y = y + 22 + h < height - 4 ? y + 22 : 4;
      }
      const hit = { x, y, w, h, id: item.id };
      placed.push(hit); guideHits.push(hit);
      line(item.anchor, [x + (item.anchor[0] > x + w ? w : 0), y + h / 2], item.color, .8);
      ctx.fillStyle = '#0c1f2eef'; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = item.color; ctx.fillRect(x, y, 2, h);
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(label, x + 7, y + h / 2 + .5);
    }
  }
  function drawEvent() {
    const event = view.event;
    if (!event) return;
    const layers = view.layers ?? {}, [lo, hi] = eventBounds;
    const inside = p => validPoint(p) && p.every((n,i) => n >= lo[i] && n <= hi[i]);
    // Clip fitted extrapolations in model coordinates before projection.
    // Very distant or parallel-track solutions never change the camera scale.
    function segment(a, b, color, weight, dash) {
      if (!validPoint(a) || !validPoint(b)) return;
      let start = 0, stop = 1;
      const dir = minus(b, a);
      if (!dir.every(Number.isFinite)) return;
      for (let i = 0; i < 3; i++) {
        if (dir[i] === 0) {
          if (a[i] < lo[i] || a[i] > hi[i]) return;
          continue;
        }
        const t1 = (lo[i] - a[i]) / dir[i], t2 = (hi[i] - a[i]) / dir[i];
        start = Math.max(start, Math.min(t1,t2));
        stop = Math.min(stop, Math.max(t1,t2));
        if (stop < start) return;
      }
      const at = t => frame.project(a.map((n,i) =>
        clamp(t < .5 ? n + t * dir[i] : b[i] - (1 - t) * dir[i], lo[i], hi[i])));
      const from = at(start), to = at(stop);
      line(from, to, '#092232df', weight + 2, dash);
      line(from, to, color, weight, dash);
    }
    if (layers.truth !== false) for (let i = 1; i < visibleTruth.length; i++) {
      segment(visibleTruth[i - 1], visibleTruth[i], '#56e7e1', 3.8, []);
    }
    if (layers.fits !== false) for (const [a,b] of event.fits ?? []) {
      segment(a, b, '#b8a7ff', 2.7, [7,5]);
    }
    if (layers.hits !== false) for (const hit of event.hits ?? []) {
      if (!inside(hit)) continue;
      const [x,y] = frame.project(hit);
      ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 2 * PI);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.strokeStyle = '#163d50'; ctx.lineWidth = 1.6; ctx.stroke();
    }
    if (layers.poca === false || !event.poca) return;
    const pt = inside(event.poca) ? frame.project(event.poca) : null;
    if (pt && pt[0] >= 6 && pt[0] <= width - 6 && pt[1] >= 6 && pt[1] <= height - 6) {
      const [x,y] = pt;
      poly([[x,y-6],[x+6,y],[x,y+6],[x-6,y]], '#ffd16a', '#40341b', 1.8);
    } else {
      const text = pt ? 'PoCA outside view' : 'PoCA outside scene';
      ctx.font = '12px ' + mono; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(text).width + 16, y = height - 24;
      ctx.fillStyle = '#122633f5'; ctx.fillRect((width - w) / 2, y - 11, w, 22);
      ctx.fillStyle = '#ffd16a'; ctx.fillText(text, width / 2, y);
    }
  }
  function drawScaleAndAxes() {
    const value = niceStep(90 / frame.scale), px = value * frame.scale;
    const x = 19, y = height - 17;
    ctx.font = '11px ' + mono; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#cfdeeb'; ctx.fillText(fmt(value) + ' mm', x, y - 5);
    line([x, y], [x + px, y], '#bfd0df', 1.5);
    for (const xx of [x, x + px]) line([xx, y - 3], [xx, y + 2], '#bfd0df', 1.5);
    const origin = [width - 43, height - 34];
    for (const [i, name, color] of [[0, 'X', '#b5ccff'], [1, 'Y', '#75dfcc'], [2, 'Z', '#ffd593']]) {
      const dx = frame.right[i], dy = -frame.up[i];
      if (Math.hypot(dx, dy) < .13) continue;
      line(origin, [origin[0] + dx * 15, origin[1] + dy * 15], color, 1.7);
      ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
      ctx.fillText(name, origin[0] + dx * 23, origin[1] + dy * 23);
    }
    ctx.textAlign = 'left';
  }
  function paint() {
    queued = false;
    if (!boundsCorners) buildGeometry();
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, rect.width); height = Math.max(1, rect.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelsX = Math.round(width * dpr), pixelsY = Math.round(height * dpr);
    if (canvas.width !== pixelsX || canvas.height !== pixelsY) { canvas.width = pixelsX; canvas.height = pixelsY; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.lineJoin = 'round';
    frame = makeFrame(camera, center, boundsCorners, width, height, zoomLevel, hardware);
    const key = view.readOnly ? [width, height, dpr, camera.az, camera.el, zoomLevel,
      view.selectedId, view.showClearance, view.showCoverage && (view.pairs || []).map(p => p.upperId + '/' + p.lowerId).join(',')].join('|') : null;
    if (sceneCache && key !== null && key === sceneKey) {
      ctx.drawImage(sceneCache, 0, 0, width, height);
    } else {
      const bg = ctx.createLinearGradient(0, 0, width, height);
      bg.addColorStop(0, hardware ? '#17374b' : '#19364a'); bg.addColorStop(1, hardware ? '#071725' : '#091b2b');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
      drawGround();
      if (hardware) {
        hardware.draw(ctx, frame, width, height, dpr);
        drawAnnotations(objectGeometry.filter(s => s.kind === 'upper' || s.kind === 'lower'));
      } else {
        drawAnnotations(drawBodies());
      }
      if (key !== null) {
        sceneCache ??= document.createElement('canvas');
        sceneCache.width = pixelsX; sceneCache.height = pixelsY;
        sceneCache.getContext('2d').drawImage(canvas, 0, 0);
      }
      sceneKey = key;
    }
    drawEvent();
    drawScaleAndAxes();
    if (onFirstPaint && rect.width > 0 && rect.height > 0 && !ctx.isContextLost?.()) {
      onFirstPaint();
      onFirstPaint = null;
    }
    if (view.firstPoint) {
      const mark = frame.project(view.firstPoint);
      ctx.beginPath(); ctx.arc(mark[0], mark[1], 5, 0, 2 * PI);
      ctx.strokeStyle = '#fff3b6'; ctx.lineWidth = 2; ctx.stroke();
      line([mark[0] - 8, mark[1]], [mark[0] + 8, mark[1]], '#fff3b6');
      line([mark[0], mark[1] - 8], [mark[0], mark[1] + 8], '#fff3b6');
    }
    canvas.style.cursor = view.pickMode && !view.readOnly ? 'crosshair' : drag ? 'grabbing' : 'grab';
  }
  function requestPaint() { if (!queued) { queued = true; requestAnimationFrame(paint); } }
  function hitAt(x, y, allowLabel) {
    if (allowLabel) {
      const label = guideHits.find(h => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
      if (label) return { id: label.id };
    }
    let best;
    for (const face of pickFaces) {
      if (view.pickMode === 'place' && face.shape.obj.id === view.selectedId) continue;
      const hit = hitFace(face, x, y);
      if (!hit) continue;
      // The envelopes are transparent overlays. Pick solid geometry behind
      // them first, or their surface when there is no other hit.
      const solid = face.shape.kind !== 'roi' && face.shape.kind !== 'exclusion';
      if (!best || (solid && !best.solid) || (solid === best.solid && hit.zScreen > best.zScreen)) {
        best = { ...hit, solid, id: face.shape.obj.id };
      }
    }
    return best;
  }
  function onCanvas(event) {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }
  function workingAxis() {
    // Near a vertical view plane, preserve the hidden horizontal coordinate;
    // all other views translate items in XY at their current elevation.
    if (Math.abs(frame.depth[2]) > .12) return 2;
    return Math.abs(frame.depth[0]) > Math.abs(frame.depth[1]) ? 0 : 1;
  }
  function pickAt(x, y) {
    const hit = hitAt(x, y, false), axis = workingAxis();
    const xyz = hit?.world ?? frame.plane(x, y, axis, 0);
    onPick?.({ x: xyz[0], y: xyz[1], z: xyz[2] });
  }
  function zoom(factor) {
    if (Number.isFinite(factor) && factor > 0) { zoomLevel = clamp(zoomLevel * factor, .3, 9); requestPaint(); }
  }
  function setCamera(mode) {
    camera = { ...(CAMERAS[String(mode).toLowerCase()] || ISO) };
    requestPaint();
  }
  function reset() { camera = { ...ISO }; zoomLevel = 1; requestPaint(); }
  function orbit(dx, dy) {
    camera.az -= dx * .008;
    camera.el = clamp(camera.el + dy * .007, -PI / 2 + .015, PI / 2 - .015);
    requestPaint();
  }
  canvas.addEventListener('pointerdown', event => {
    if (!frame || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const [x, y] = onCanvas(event);
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [x, y]);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); drag = null; return;
    }
    if (pointers.size !== 1) return;
    const hit = view.readOnly ? null : hitAt(x, y, true);
    const movable = hit && hit.id === view.selectedId && objectGeometry.find(s => s.obj.id === hit.id);
    drag = { start: [x,y], last: [x,y], obj: movable?.obj, hit, axis: workingAxis(), moved: false };
    if (drag.obj) drag.anchor = frame.plane(x, y, drag.axis, point(drag.obj)[drag.axis]);
  });
  function newCenter(drag, x, y) {
    const pos = point(drag.obj), now = frame.plane(x, y, drag.axis, pos[drag.axis]);
    return pos.map((n, i) => n + now[i] - drag.anchor[i]);
  }
  canvas.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    const [x, y] = onCanvas(event); pointers.set(event.pointerId, [x,y]);
    if (pinch !== null && pointers.size === 2) {
      const [a,b] = [...pointers.values()], dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch > 1) zoom(dist / pinch); pinch = dist; return;
    }
    if (!drag) return;
    if (Math.hypot(x - drag.start[0], y - drag.start[1]) > 4) { drag.moved = true; }
    if (!drag.moved) return;
    if (!drag.obj || view.pickMode) orbit(x - drag.last[0], y - drag.last[1]);
    else {
      // Preview the translation without modifying the plan until release.
      paint();
      const next = newCenter(drag, x, y), delta = minus(next, point(drag.obj));
      const selected = objectGeometry.find(s => s.obj.id === drag.obj.id);
      const v = boxVertices(drag.obj).map(p => frame.project(p.map((a,i) => a + delta[i])));
      for (const f of FACES) poly(f.map(i => v[i]), '#ffffff04', '#eff8ffae', 1, [3,4]);
      if (selected) line(frame.project(point(selected.obj)), frame.project(next), '#eff8ff', 1.2, [3,4]);
      canvas.style.cursor = 'grabbing';
    }
    drag.last = [x,y];
  });
  function endPointer(event, cancelled) {
    if (!pointers.has(event.pointerId)) return;
    const [x,y] = onCanvas(event); pointers.delete(event.pointerId);
    if (pinch !== null) { if (!pointers.size) pinch = null; drag = null; return; }
    const old = drag; drag = null;
    if (!cancelled && old && !view.readOnly) {
      if (!old.moved) {
        if (view.pickMode) pickAt(x, y);
        else if (old.hit) onSelect?.(old.hit.id);
      } else if (old.obj && !view.pickMode) {
        const [xx,yy,zz] = newCenter(old, x, y); onMove?.(old.obj.id, { x:xx,y:yy,z:zz });
      }
    }
    requestPaint();
  }
  canvas.addEventListener('pointerup', event => endPointer(event, false));
  canvas.addEventListener('pointercancel', event => endPointer(event, true));
  canvas.addEventListener('wheel', event => { event.preventDefault(); zoom(Math.exp(-Math.sign(event.deltaY) * .09)); }, { passive: false });
  canvas.addEventListener('keydown', event => {
    const commands = {
      ArrowLeft: () => orbit(-12, 0), ArrowRight: () => orbit(12, 0),
      ArrowUp: () => orbit(0, 10), ArrowDown: () => orbit(0, -10),
      '+': () => zoom(1.2), '=': () => zoom(1.2), '-': () => zoom(1 / 1.2), Home: reset
    };
    if (commands[event.key]) { event.preventDefault(); commands[event.key](); }
  });
  const observer = new ResizeObserver(requestPaint); observer.observe(host);
  return {
    render(next, options = {}) {
      if (options.pickMode !== view.pickMode || Boolean(options.readOnly) !== Boolean(view.readOnly)) {
        drag = null; pinch = null; pointers.clear();
        canvas.setAttribute('aria-label', options.readOnly ? eventHelp : options.pickMode ? pickHelp : surveyHelp);
        if (options.pickMode) canvas.setAttribute('aria-describedby', 'pick-instruction');
        else canvas.removeAttribute('aria-describedby');
      }
      const rebuild = !options.readOnly || plan !== next || !boundsCorners ||
        options.hardware !== view.hardware || options.readOnly !== view.readOnly || options.slabMode !== view.slabMode ||
        options.showClearance !== view.showClearance;
      if (options.event?.truth !== view.event?.truth) {
        visibleTruth = displayPath(options.event?.truth ?? []);
      }
      plan = next; view = options;
      if (rebuild) buildGeometry();
      requestPaint();
    },
    reset, setCamera, zoom
  };
}
