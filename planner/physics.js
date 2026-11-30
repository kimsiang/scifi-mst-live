// Planning estimates for horizontal detector midplanes, in a right-handed mm frame (Z up).
// I(theta) = I0 cos²(theta) is intensity perpendicular to the incoming ray. Integrating
// I(theta) cos(theta) over the upper hemisphere gives pi I0 / 2 on a horizontal surface.
const MM2_PER_M2 = 1e6;
const HALF_PI = Math.PI / 2;
const SAMPLE_COUNT = 4096;

function radicalInverse(index, base) {
  let value = 0;
  let step = 1 / base;
  while (index > 0) {
    value += (index % base) * step;
    index = Math.floor(index / base);
    step /= base;
  }
  return value;
}

// A fixed four-dimensional Halton sequence makes redraws and saved plans reproducible.
// Two coordinates choose the anchor point. The other two sample the opposite aperture
// and a second, hemisphere-based proposal. Reusing them does not change either integral.
function makeSamples() {
  const samples = [];
  for (let i = 32; i < 32 + SAMPLE_COUNT; i++) {
    const u = radicalInverse(i, 5);
    const v = radicalInverse(i, 7);
    const slope = Math.sqrt(1 / Math.sqrt(u) - 1); // cos^4(theta) is uniform
    const azimuth = 2 * Math.PI * v;
    samples.push({
      a: radicalInverse(i, 2) - 0.5, b: radicalInverse(i, 3) - 0.5,
      c: u - 0.5, d: v - 0.5,
      slopeX: slope * Math.cos(azimuth), slopeY: slope * Math.sin(azimuth),
    });
  }
  return samples;
}
const samples = makeSamples();

export function panelGeometry(panel) {
  const angle = panel.yaw * Math.PI / 180;
  return { ...panel, c: Math.cos(angle), s: Math.sin(angle), area: panel.w * panel.d };
}

export function insidePanel(panel, x, y) {
  const dx = x - panel.x;
  const dy = y - panel.y;
  return Math.abs(dx * panel.c + dy * panel.s) <= panel.w / 2 &&
         Math.abs(dy * panel.c - dx * panel.s) <= panel.d / 2;
}

// Clip the finite detector-to-detector segment against each box. Preclip the vertical
// interval once per ROI and pair. Material encountered beyond the panel endpoints
// never contributes to the ROI count.
function clipZones(zones, fromZ, toZ) {
  return zones.flatMap((zone, index) => {
    const dz = toZ - fromZ;
    const a = (zone.z - zone.h / 2 - fromZ) / dz;
    const b = (zone.z + zone.h / 2 - fromZ) / dz;
    const first = Math.max(0, Math.min(a, b));
    const last = Math.min(1, Math.max(a, b));
    if (first > last) return [];
    return [{
      index, first, last,
      left: zone.x - zone.w / 2, right: zone.x + zone.w / 2,
      bottom: zone.y - zone.d / 2, top: zone.y + zone.d / 2,
    }];
  });
}

function intersectsZone(zone, x, y, dx, dy) {
  let { first, last } = zone;
  if (dx === 0) {
    if (x < zone.left || x > zone.right) return false;
  } else {
    const a = (zone.left - x) / dx;
    const b = (zone.right - x) / dx;
    first = Math.max(first, Math.min(a, b));
    last = Math.min(last, Math.max(a, b));
    if (first > last) return false;
  }
  if (dy === 0) return y >= zone.bottom && y <= zone.top;
  const a = (zone.bottom - y) / dy;
  const b = (zone.top - y) / dy;
  return Math.max(first, Math.min(a, b)) <= Math.min(last, Math.max(a, b));
}

// This returns the geometric rate coefficient (m² sr). For midplanes separated by H,
// the integral at unit intensity is ∫∫ H⁴ / |r|⁶ dA1 dA2. Direct endpoint quadrature is
// stable at long range but has a narrow peak at short range. Conversely, sampling
// directions from cos³(theta) dΩ is efficient at short range and rarely hits a
// distant receiver. Combine both proposals with equal-proportion balance weights.
// Their density ratio at the receiver is q_direction / q_aperture
// = (2/pi) A_receiver H⁴ / |r|⁶. All length ratios below use mm consistently.
function integratePair(upper, lower, zones) {
  const [anchor, receiver] = upper.area <= lower.area ? [upper, lower] : [lower, upper];
  const height = Math.abs(upper.z - lower.z);
  const height2 = height * height;
  const ratioAtNormal = receiver.area / (HALF_PI * height2);
  const relevantZones = clipZones(zones, anchor.z, receiver.z);
  const perZone = new Float64Array(zones.length);
  let summed = 0;
  let throughUnion = 0;

  function record(x, y, dx, dy) {
    // Each of the two proposals contributes rho/(1+rho) per sequence point.
    const cos2 = height2 / (height2 + dx * dx + dy * dy);
    const rho = ratioAtNormal * cos2 * cos2 * cos2;
    const weight = rho / (1 + rho);
    summed += weight;
    let hit = false;
    for (const zone of relevantZones) {
      if (intersectsZone(zone, x, y, dx, dy)) {
        perZone[zone.index] += weight;
        hit = true;
      }
    }
    if (hit) throughUnion += weight;
  }

  for (const s of samples) {
    const x = anchor.x + anchor.c * anchor.w * s.a - anchor.s * anchor.d * s.b;
    const y = anchor.y + anchor.s * anchor.w * s.a + anchor.c * anchor.d * s.b;

    const hitX = receiver.x + receiver.c * receiver.w * s.c - receiver.s * receiver.d * s.d;
    const hitY = receiver.y + receiver.s * receiver.w * s.c + receiver.c * receiver.d * s.d;
    record(x, y, hitX - x, hitY - y);

    const dx = height * (anchor.c * s.slopeX - anchor.s * s.slopeY);
    const dy = height * (anchor.s * s.slopeX + anchor.c * s.slopeY);
    if (insidePanel(receiver, x + dx, y + dy)) record(x, y, dx, dy);
  }

  // A finite numerical sample can slightly exceed the full-hemisphere single-panel
  // limit. Rescale all outputs together if it does, preserving ROI fractions.
  const scale = anchor.area / MM2_PER_M2 * HALF_PI / Math.max(SAMPLE_COUNT, summed);
  return { total: summed * scale, union: throughUnion * scale, byZone: perZone.map(x => x * scale) };
}

// UI edits to names, exposure, flux, efficiencies or visibility reuse the same geometric
// integral. Retain only entries from the latest plan evaluation (at most 36 for 12 panels).
let previousGeometry = new Map();

function geometryKey(panel) {
  return [panel.x, panel.y, panel.z, panel.w, panel.d, panel.yaw];
}

export function estimate(plan) {
  const panels = plan.panels.map(panelGeometry);
  const zones = plan.zones.filter(zone => zone.kind === 'roi');
  const zoneKey = zones.map(zone => [zone.x, zone.y, zone.z, zone.w, zone.d, zone.h]);
  const { intensity, efficiency, transmission = 1 } = plan.settings;
  const factor = intensity * transmission * efficiency ** 2;
  const nextGeometry = new Map();
  const pairs = [];
  let summedHz = 0;
  let summedRoiHz = 0;
  for (const upper of panels.filter(panel => panel.role === 'upper')) {
    for (const lower of panels.filter(panel => panel.role === 'lower' && panel.z < upper.z)) {
      const key = JSON.stringify([geometryKey(upper), geometryKey(lower), zoneKey]);
      const coefficient = previousGeometry.get(key) || nextGeometry.get(key) || integratePair(upper, lower, zones);
      nextGeometry.set(key, coefficient);
      const hz = factor * coefficient.total;
      const roiHz = factor * coefficient.union;
      const roiRates = Object.fromEntries(zones.map((zone, i) => [zone.id, factor * coefficient.byZone[i]]));
      pairs.push({ upperId: upper.id, lowerId: lower.id, hz, roiHz, roiRates });
      summedHz += hz;
      summedRoiHz += roiHz;
    }
  }
  previousGeometry = nextGeometry;
  return { pairs, summedHz, summedRoiHz };
}

// Separating axes of a rectangle with yaw and an axis-aligned site box. Include panel
// thickness and treat boundary contact as an encroachment; exclusion zones are advisory.
export function collisions(plan) {
  const conflicts = [];
  const exclusions = plan.zones.filter(zone => zone.kind === 'exclusion');
  for (const panel of plan.panels.map(panelGeometry)) {
    const pc = Math.abs(panel.c);
    const ps = Math.abs(panel.s);
    for (const zone of exclusions) {
      if (Math.abs(panel.z - zone.z) > (panel.t + zone.h) / 2) continue;
      const dx = zone.x - panel.x;
      const dy = zone.y - panel.y;
      if (2 * Math.abs(dx) > zone.w + pc * panel.w + ps * panel.d) continue;
      if (2 * Math.abs(dy) > zone.d + ps * panel.w + pc * panel.d) continue;
      if (2 * Math.abs(dx * panel.c + dy * panel.s) > panel.w + pc * zone.w + ps * zone.d) continue;
      if (2 * Math.abs(dy * panel.c - dx * panel.s) > panel.d + ps * zone.w + pc * zone.d) continue;
      conflicts.push({ panelId: panel.id, zoneId: zone.id });
    }
  }
  return conflicts;
}
