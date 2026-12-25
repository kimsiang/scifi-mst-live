import { linkedStackSpan } from './model.js';

// The counting plane is at the mean of the superlayer centres. Clear the
// complete stack, including the space between layers. A surveyed allowance
// for frames, electronics and services expands every face by the same amount.
export function clearanceEnvelope(panel, plan) {
  const span = linkedStackSpan(panel, plan) ?? panel.stackSpan ?? 0;
  const padding = 2 * (panel.margin ?? 0);
  return {...panel, w: panel.w + padding, d: panel.d + padding, t: panel.t + span + padding};
}

function footprint(box) {
  const angle = (box.yaw ?? 0) * Math.PI / 180;
  return {...box, t: box.t ?? box.h, cos: Math.cos(angle), sin: Math.sin(angle)};
}

// Minimum translation to clear the other prism along either local axis.
// A negative value means the footprints are already separated.
function planarDepth(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const cos = Math.abs(a.cos * b.cos + a.sin * b.sin);
  const sin = Math.abs(a.cos * b.sin - a.sin * b.cos);
  return Math.min(
    (a.w + cos * b.w + sin * b.d) / 2 - Math.abs(dx * a.cos + dy * a.sin),
    (a.d + sin * b.w + cos * b.d) / 2 - Math.abs(dy * a.cos - dx * a.sin)
  );
}

function depth(a, b) {
  const tolerance = 32 * Number.EPSILON * Math.max(
    1, Math.abs(a.x), Math.abs(a.y), Math.abs(a.z), Math.abs(b.x), Math.abs(b.y), Math.abs(b.z),
    a.w, a.d, a.t, b.w, b.d, b.t);
  const distance = Math.min((a.t + b.t) / 2 - Math.abs(a.z - b.z), planarDepth(a, b), planarDepth(b, a));
  return Math.abs(distance) <= tolerance ? 0 : distance;
}

// A modelled air box removes concrete only. Steel and other independent
// solids retain their own clearance, including inside the cavity.
const axes = [['x', 'w'], ['y', 'd'], ['z', 't']];
function contains(box, cavity) {
  return axes.every(([axis, size]) => 2 * Math.abs(box[axis] - cavity[axis]) + cavity[size] <= box[size]);
}

function solidDepth(panel, part) {
  let intrusion = depth(panel, part);
  if (intrusion <= 0) return 0;
  for (const cavity of part.cavities) {
    if (depth(panel, cavity) <= 0) continue;
    // The six walls span all concrete outside this cavity. Test each against
    // the yawed hardware rather than just testing the detector centre.
    let wallDepth = 0;
    for (const [axis, size] of axes) {
      for (const side of [-1, 1]) {
        const outer = part[axis] + side * part[size] / 2;
        const inner = cavity[axis] + side * cavity[size] / 2;
        const width = side * (outer - inner);
        if (width <= 0) continue;
        const wall = {...part, [axis]: (outer + inner) / 2, [size]: width};
        wallDepth = Math.max(wallDepth, depth(panel, wall));
      }
    }
    intrusion = Math.min(intrusion, wallDepth);
  }
  return intrusion;
}

function obstacles(plan) {
  const panels = plan.panels.map(panel => footprint(clearanceEnvelope(panel, plan)));
  const exclusions = plan.zones.filter(zone => zone.kind === 'exclusion').map(footprint);
  const parts = (plan.parts ?? []).map(footprint);
  const isAir = p => !p.faces && /^air$/i.test(p.material);
  const air = parts.filter(isAir);
  const solids = parts.filter(p => !isAir(p));
  for (const part of solids) {
    part.cavities = !part.faces && /^concrete$/i.test(part.material)
      ? air.filter(cavity => contains(part, cavity)) : [];
  }
  return {panels, exclusions, solids};
}

export function collisions(plan) {
  const {panels, exclusions, solids} = obstacles(plan);
  const conflicts = [];
  for (const [index, panel] of panels.entries()) {
    const expectedSpan = linkedStackSpan(panel, plan);
    if (expectedSpan !== undefined && panel.stackSpan !== undefined &&
        Math.abs(panel.stackSpan - expectedSpan) > 1e-7) {
      conflicts.push({panelId: panel.id, stackSpan: panel.stackSpan, expectedSpan});
    }
    // Flush mounting is valid on a structure. Other hardware and exclusion
    // boundaries remain strict keep-clear volumes, even for grazing contact.
    for (const part of solids) {
      const penetrationMm = solidDepth(panel, part);
      if (penetrationMm <= 0) continue;
      const detail = part.faces ? {unchecked: true} : {penetrationMm};
      conflicts.push({panelId: panel.id, partId: part.id, ...detail});
    }
    for (const zone of exclusions) {
      if (depth(panel, zone) >= 0) conflicts.push({panelId: panel.id, zoneId: zone.id});
    }
    for (let j = index + 1; j < panels.length; j++) {
      const other = panels[j];
      if (depth(panel, other) >= 0) conflicts.push({panelId: panel.id, otherPanelId: other.id});
    }
  }
  return conflicts;
}

function horizontalReach(box, axis) {
  const c = Math.abs(box.cos), s = Math.abs(box.sin);
  return axis === 'x' ? (c * box.w + s * box.d) / 2 : (s * box.w + c * box.d) / 2;
}

// Start beside the source panel and try the nearest free slot at the same
// elevation. The existing 20 mm placement gap is outside the padded envelope.
export function placeNewPanel(panel, plan, coordinateLimit) {
  const {panels, exclusions, solids} = obstacles(plan);
  const occupied = [...panels, ...exclusions];
  const box = footprint(clearanceEnvelope(panel, plan));
  const candidates = [{x: box.x, y: box.y}];
  for (const other of [...occupied, ...solids]) {
    for (const axis of ['x', 'y']) {
      const distance = horizontalReach(box, axis) + horizontalReach(other, axis) + 20;
      for (const side of [1, -1]) {
        const value = other[axis] + side * distance;
        if (Math.abs(value) <= coordinateLimit) {
          candidates.push({x: box.x, y: box.y, [axis]: value});
        }
      }
    }
  }
  const distance = point => Math.hypot(point.x - panel.x, point.y - panel.y);
  candidates.sort((a, b) => distance(a) - distance(b));
  for (const point of candidates) {
    const candidate = {...box, ...point};
    if (occupied.some(obstacle => depth(candidate, obstacle) >= 0)) continue;
    if (!solids.some(part => solidDepth(candidate, part) > 0)) return {...panel, ...point};
  }
  return null;
}
