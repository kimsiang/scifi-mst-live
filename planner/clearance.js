// The counting plane is at the mean of the superlayer centres. Clear the
// complete stack, including the space between layers. A surveyed allowance
// for frames, electronics and services expands every face by the same amount.
export function clearanceEnvelope(panel, plan) {
  const setup = plan?.instrument?.parameters;
  const linked = panel.id === 'upper-arm' || panel.id === 'lower-arm';
  const span = panel.stackSpan ?? (linked && setup ? (setup.nsl - 1) * setup.lever : 0);
  const padding = 2 * (panel.margin ?? 0);
  return {...panel, w: panel.w + padding, d: panel.d + padding, t: panel.t + span + padding};
}

function footprint(box) {
  const angle = (box.yaw ?? 0) * Math.PI / 180;
  return {...box, t: box.t ?? box.h, cos: Math.cos(angle), sin: Math.sin(angle)};
}

// Separating-axis test for two horizontally oriented rectangular prisms.
// Test each footprint in both local frames. A boundary touch counts as a
// conflict, allowing for rounding of the projected corners.
function separated(a, b, tolerance) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const cos = Math.abs(a.cos * b.cos + a.sin * b.sin);
  const sin = Math.abs(a.cos * b.sin - a.sin * b.cos);
  return 2 * Math.abs(dx * a.cos + dy * a.sin) > a.w + cos * b.w + sin * b.d + tolerance ||
         2 * Math.abs(dy * a.cos - dx * a.sin) > a.d + sin * b.w + cos * b.d + tolerance;
}

function touches(a, b) {
  const tolerance = 32 * Number.EPSILON * Math.max(
    1, Math.abs(a.x), Math.abs(a.y), Math.abs(a.z), Math.abs(b.x), Math.abs(b.y), Math.abs(b.z),
    a.w, a.d, a.t, b.w, b.d, b.t);
  return 2 * Math.abs(a.z - b.z) <= a.t + b.t + tolerance &&
         !separated(a, b, tolerance) && !separated(b, a, tolerance);
}

function obstacles(plan) {
  const panels = plan.panels.map(panel => footprint(clearanceEnvelope(panel, plan)));
  const exclusions = plan.zones.filter(zone => zone.kind === 'exclusion').map(footprint);
  return {panels, exclusions};
}

export function collisions(plan) {
  const {panels, exclusions} = obstacles(plan);
  const conflicts = [];
  for (const [index, panel] of panels.entries()) {
    for (const zone of exclusions) {
      if (touches(panel, zone)) conflicts.push({panelId: panel.id, zoneId: zone.id});
    }
    for (let j = index + 1; j < panels.length; j++) {
      const other = panels[j];
      if (touches(panel, other)) conflicts.push({panelId: panel.id, otherPanelId: other.id});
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
  const {panels, exclusions} = obstacles(plan);
  const occupied = [...panels, ...exclusions];
  const box = footprint(clearanceEnvelope(panel, plan));
  const candidates = [{x: box.x, y: box.y}];
  for (const other of occupied) {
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
    if (!occupied.some(obstacle => touches(candidate, obstacle))) return {...panel, ...point};
  }
  return null;
}
