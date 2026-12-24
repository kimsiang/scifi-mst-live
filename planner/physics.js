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
function makeSamples(shift = [0, 0, 0, 0], signs = [1]) {
  const samples = [];
  for (let i = 32; samples.length < SAMPLE_COUNT; i++) {
    const u = (radicalInverse(i, 5) + shift[2]) % 1;
    const v = (radicalInverse(i, 7) + shift[3]) % 1;
    const slope = Math.sqrt(1 / Math.sqrt(u) - 1); // cos^4(theta) is uniform
    const azimuth = 2 * Math.PI * v;
    const a = (radicalInverse(i, 2) + shift[0]) % 1 - 0.5;
    const b = (radicalInverse(i, 3) + shift[1]) % 1 - 0.5;
    const slopeX = slope * Math.cos(azimuth), slopeY = slope * Math.sin(azimuth);
    // Mirrored endpoint/direction pairs preserve reflection symmetry of the
    // detector pair without assuming that any individual ray has that symmetry.
    for (const sx of signs) for (const sy of signs) {
      samples.push({
        a: sx * a, b: sy * b, c: sx * (u - 0.5), d: sy * (v - 0.5),
        slopeX: sx * slopeX, slopeY: sy * slopeY,
      });
    }
  }
  return samples;
}
const samples = makeSamples();

// Fixed random shifts make the between-replicate spread measurable and replays
// deterministic. Use the same blocks for every ROI, including identical boxes.
function shiftedReplicates() {
  let state = 0x5c1f1;
  function shift() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state + 0.5) / 4294967296;
  }
  return Array.from({length: 8}, () => makeSamples([shift(), shift(), shift(), shift()], [1, -1]));
}
let replicates;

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
function integrateApertures(upper, lower) {
  const [anchor, receiver] = upper.area <= lower.area ? [upper, lower] : [lower, upper];
  const height = Math.abs(upper.z - lower.z);
  const height2 = height * height;
  const ratioAtNormal = receiver.area / (HALF_PI * height2);
  let summed = 0;

  function record(dx, dy) {
    // Each of the two proposals contributes rho/(1+rho) per sequence point.
    const cos2 = height2 / (height2 + dx * dx + dy * dy);
    const rho = ratioAtNormal * cos2 * cos2 * cos2;
    summed += rho / (1 + rho);
  }

  for (const s of samples) {
    const x = anchor.x + anchor.c * anchor.w * s.a - anchor.s * anchor.d * s.b;
    const y = anchor.y + anchor.s * anchor.w * s.a + anchor.c * anchor.d * s.b;

    const hitX = receiver.x + receiver.c * receiver.w * s.c - receiver.s * receiver.d * s.d;
    const hitY = receiver.y + receiver.s * receiver.w * s.c + receiver.c * receiver.d * s.d;
    record(hitX - x, hitY - y);

    const dx = height * (anchor.c * s.slopeX - anchor.s * s.slopeY);
    const dy = height * (anchor.s * s.slopeX + anchor.c * s.slopeY);
    if (insidePanel(receiver, x + dx, y + dy)) record(dx, dy);
  }

  // A finite numerical sample can slightly exceed the full-hemisphere single-panel
  // limit. Clamp to that physical bound.
  return anchor.area / MM2_PER_M2 * HALF_PI * Math.min(1, summed / SAMPLE_COUNT);
}

function bounds(panel) {
  const halfX = (Math.abs(panel.c) * panel.w + Math.abs(panel.s) * panel.d) / 2;
  const halfY = (Math.abs(panel.s) * panel.w + Math.abs(panel.c) * panel.d) / 2;
  return {left: panel.x - halfX, right: panel.x + halfX,
          bottom: panel.y - halfY, top: panel.y + halfY};
}

// If a segment from A to B crosses the ROI at fraction t, then
// A = ROI + t/(1-t) * (ROI - B). Bound this projection over all possible t
// and B. Clip again after drawing A to focus the second endpoint on the ROI.
function projectedBounds(panel, zone, first, last, opposite) {
  if (first === 1) return panel; // A crossing at B imposes no constraint on A.
  const near = first / (1 - first);
  const far = last / (1 - last);
  const low = (edge, limit) => edge + (edge - limit) * (edge < limit ? far : near);
  const high = (edge, limit) => edge + (edge - limit) * (edge > limit ? far : near);
  return {
    left: Math.max(panel.left, low(zone.left, opposite.right)),
    right: Math.min(panel.right, high(zone.right, opposite.left)),
    bottom: Math.max(panel.bottom, low(zone.bottom, opposite.top)),
    top: Math.min(panel.top, high(zone.top, opposite.bottom)),
  };
}

function integrateZone(upper, lower, zone, active, total) {
  const top = bounds(upper), bottom = bounds(lower);
  const start = projectedBounds(top, zone, zone.first, zone.last, bottom);
  const width = start.right - start.left, depth = start.top - start.bottom;
  if (width <= 0 || depth <= 0) return {rate: 0, error: 0, share: 0};
  // A whole cross-section of the ray bundle fits inside the ROI.
  const t = (zone.first + zone.last) / 2;
  const at = edge => (1 - t) * top[edge] + t * bottom[edge];
  if (at('left') >= zone.left && at('right') <= zone.right &&
      at('bottom') >= zone.bottom && at('top') <= zone.top) {
    return {rate: total, error: 0, share: total};
  }

  replicates ??= shiftedReplicates();
  const sums = new Float64Array(replicates.length);
  const height = upper.z - lower.z, height2 = height * height;
  const scale = width * depth * HALF_PI / MM2_PER_M2;
  let union = 0, squares = 0;

  // Both proposals share the same endpoint-density balance rule as the pair
  // integral, but use the area of the conditional receiver box. Split each
  // coincidence among the ROIs it crosses so their shares sum to the union.
  function contribution(x, y, dx, dy, ratioAtNormal) {
    if (!insidePanel(lower, x + dx, y + dy) || !intersectsZone(zone, x, y, dx, dy)) return 0;
    const cos2 = height2 / (height2 + dx * dx + dy * dy);
    const rho = ratioAtNormal * cos2 ** 3;
    const weight = ratioAtNormal > 1 ? rho / (1 + rho) : rho;
    let crossings = 1;
    for (const other of active) {
      if (other !== zone && intersectsZone(other, x, y, dx, dy)) crossings++;
    }
    union += weight / crossings;
    squares += weight * weight;
    return weight;
  }

  let previous = 0;
  for (let count = 128; count <= SAMPLE_COUNT; count *= 2) {
    for (let batch = 0; batch < replicates.length; batch++) {
      for (let i = previous; i < count; i++) {
        const s = replicates[batch][i];
        const x = start.left + width * (s.a + 0.5);
        const y = start.bottom + depth * (s.b + 0.5);
        if (!insidePanel(upper, x, y)) continue;
        const end = projectedBounds(bottom, zone, 1-zone.last, 1-zone.first,
          {left:x, right:x, bottom:y, top:y});
        const w = end.right - end.left, d = end.top - end.bottom;
        if (w <= 0 || d <= 0) continue;
        const dx = end.left + w * (s.c + 0.5) - x;
        const dy = end.bottom + d * (s.d + 0.5) - y;
        // At long range the focused aperture proposal alone has bounded
        // weights and avoids the noise of rare directional hits.
        const ratioAtNormal = w * d / (HALF_PI * height2);
        sums[batch] += contribution(x, y, dx, dy, ratioAtNormal);
        if (ratioAtNormal > 1) {
          sums[batch] += contribution(x, y, s.slopeX * height, s.slopeY * height, ratioAtNormal);
        }
      }
    }
    previous = count;
    const sum = sums.reduce((a, b) => a + b, 0);
    // Reject sparse or highly concentrated weights even if the batches agree.
    if (sum === 0 || sum * sum < 128 * squares) continue;
    const mean = sum / sums.length;
    const variance = sums.reduce((v, x) => v + (x - mean) ** 2, 0) / (sums.length - 1);
    const spread = 2 * Math.sqrt(variance / sums.length);
    const tolerance = count === SAMPLE_COUNT ? 0.05 : 0.01;
    if (spread <= tolerance * mean) {
      return {rate: Math.min(total, mean * scale / count), error: spread * scale / count,
              share: union * scale / (count * sums.length)};
    }
  }
  // No hit in a finite sample is not evidence of zero acceptance.
  return {rate: null, error: null, share: 0};
}

function integratePair(upper, lower, zones) {
  const total = integrateApertures(upper, lower);
  const unique = new Map();
  for (const {index, ...zone} of clipZones(zones, upper.z, lower.z)) {
    const key = JSON.stringify(zone);
    if (!unique.has(key)) unique.set(key, {...zone, indices: []});
    unique.get(key).indices.push(index);
  }
  const active = [...unique.values()];
  const byZone = Array(zones.length).fill(0);
  const errors = Array(zones.length).fill(0);
  let union = 0;
  for (const zone of active) {
    const result = integrateZone(upper, lower, zone, active, total);
    for (const index of zone.indices) {
      byZone[index] = result.rate;
      errors[index] = result.error;
    }
    union += result.share;
  }
  // Independent estimates of overlapping volumes may differ slightly. Enforce
  // the exact subset bounds and preserve full coverage and duplicate ROIs.
  const largest = Math.max(0, ...byZone);
  union = active.length < 2 ? largest : Math.min(total, Math.max(largest, union));
  if (byZone.includes(null) && largest < total) union = null;
  return { total, union, byZone, errors };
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
  const rate = coefficient => coefficient === null && factor > 0 ? null : factor * coefficient;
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
      const roiHz = rate(coefficient.union);
      const roiRates = Object.fromEntries(zones.map((zone, i) => [zone.id, rate(coefficient.byZone[i])]));
      const roiErrorsHz = Object.fromEntries(zones.map((zone, i) => [zone.id, rate(coefficient.errors[i])]));
      pairs.push({ upperId: upper.id, lowerId: lower.id, hz, roiHz, roiRates, roiErrorsHz });
      summedHz += hz;
      if (roiHz === null) summedRoiHz = null;
      else if (summedRoiHz !== null) summedRoiHz += roiHz;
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
