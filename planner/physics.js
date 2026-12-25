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
function makeSamples(shift) {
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
    for (const sx of [1, -1]) for (const sy of [1, -1]) {
      samples.push({
        a: sx * a, b: sy * b, c: sx * (u - 0.5), d: sy * (v - 0.5),
        slopeX: sx * slopeX, slopeY: sy * slopeY,
      });
    }
  }
  return samples;
}

// Fixed random shifts make the between-replicate spread measurable and replays
// deterministic. Use the same blocks for every ROI, including identical boxes.
function shiftedReplicates() {
  let state = 0x5c1f1;
  function shift() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state + 0.5) / 4294967296;
  }
  return Array.from({length: 8}, () => makeSamples([shift(), shift(), shift(), shift()]));
}
let replicates;

export function panelGeometry(panel) {
  const angle = panel.yaw * Math.PI / 180;
  return { ...panel, c: Math.cos(angle), s: Math.sin(angle), area: panel.w * panel.d };
}

// Eligibility depends on the applied geometry, even while the rate worker is busy.
export function detectorPairs(panels) {
  const lowers = panels.filter(panel => panel.role === 'lower');
  const pairs = [];
  for (const upper of panels.filter(panel => panel.role === 'upper')) {
    for (const lower of lowers) {
      if (lower.z < upper.z) pairs.push({upper, lower});
    }
  }
  return pairs;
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

// Gauss–Legendre quadrature on [-1, 1]. Keep reflected nodes together to give
// mirrored deployments the same integration rule.
const gauss8 = [
  [0.1834346424956498, 0.3626837833783620], [0.5255324099163290, 0.3137066458778873],
  [0.7966664774136267, 0.2223810344533745], [0.9602898564975363, 0.1012285362903763],
];
const gauss4 = [[0.3399810435848563, 0.6521451548625461], [0.8611363115940526, 0.3478548451374539]];

function edges({x, y, w, d, c, s}) {
  const result = [];
  for (const sign of [-1, 1]) {
    result.push({x:x + sign*c*w/2, y:y + sign*s*w/2, nx:sign*c, ny:sign*s, length:d});
    result.push({x:x - sign*s*d/2, y:y + sign*c*d/2, nx:-sign*s, ny:sign*c, length:w});
  }
  return result;
}

// For XY distance r and separation H, the kernel H⁴/(H²+r²)³ is the 2D
// Laplacian of F = [log(1+r²/H²) + r²/(H²+r²)] / 8. Applying the divergence
// theorem on both panels gives -∮∮ (n₁·n₂) F ds₁ ds₂. Integrate one edge
// analytically, leaving a smooth 1D integral even at small separations.
function edgeIntegral(top, bottom, height2, segments) {
  let sum = 0, magnitude = 0;
  for (const a of top) for (const b of bottom) {
    const cosine = a.nx*b.nx + a.ny*b.ny;
    if (cosine === 0) continue;
    const sine = a.nx*b.ny - a.ny*b.nx;
    const dx = a.x - b.x, dy = a.y - b.y;
    const along = dy*b.nx - dx*b.ny;
    const normal = dx*b.nx + dy*b.ny;
    function integrateBottom(position) {
      const offset = normal + position*sine;
      const centre = along + position*cosine;
      const radius = Math.sqrt(height2 + offset*offset);
      function primitive(t) {
        return t * (Math.log1p((offset*offset + t*t) / height2) - 1)
          + (2*radius - height2/radius) * Math.atan(t/radius);
      }
      return primitive(centre + b.length/2) - primitive(centre - b.length/2);
    }
    const half = a.length / (2*segments);
    let integral = 0;
    for (let i = 1 - segments; i < segments; i += 2) {
      for (const [node, weight] of gauss8) {
        integral += weight * (integrateBottom(half*(i-node)) + integrateBottom(half*(i+node)));
      }
    }
    const term = -cosine * half * integral / 8;
    sum += term;
    magnitude += Math.abs(term);
  }
  return {sum, magnitude};
}

// At long range, edge terms nearly cancel. Direct aperture quadrature has
// positive weights and the kernel varies slowly over both rectangles.
function directIntegral(upper, lower, height2, rule) {
  const nodes = rule.flatMap(([x, weight]) => [[-x, weight], [x, weight]]);
  function aperture(panel) {
    return nodes.flatMap(([u, wu]) => nodes.map(([v, wv]) => ({
      x:panel.x + (u*panel.w*panel.c - v*panel.d*panel.s)/2,
      y:panel.y + (u*panel.w*panel.s + v*panel.d*panel.c)/2,
      weight:wu*wv,
    })));
  }
  const top = aperture(upper), bottom = aperture(lower);
  let sum = 0;
  for (const a of top) for (const b of bottom) {
    const r2 = height2 + (a.x-b.x)**2 + (a.y-b.y)**2;
    sum += a.weight * b.weight * height2**2 / r2**3;
  }
  return sum * upper.area * lower.area / 16;
}

function integrateApertures(upper, lower) {
  const height = upper.z - lower.z;
  const distance = Math.hypot(upper.x-lower.x, upper.y-lower.y, height);
  const limit = HALF_PI * Math.min(upper.area, lower.area);
  let total, error;
  if (distance > Math.hypot(upper.w, upper.d) + Math.hypot(lower.w, lower.d)) {
    const coarse = directIntegral(upper, lower, height*height, gauss4);
    total = directIntegral(upper, lower, height*height, gauss8);
    error = Math.max(2 * Math.abs(total-coarse), 64 * Number.EPSILON * total);
  } else {
    const top = edges(upper), bottom = edges(lower);
    let previous = 0;
    for (let segments = 1; segments <= 32; segments *= 2) {
      const {sum, magnitude} = edgeIntegral(top, bottom, height*height, segments);
      total = sum;
      // A difference between refinements can miss loss of significance
      // when large opposing edges cancel. Also estimate that roundoff.
      error = Math.max(2 * Math.abs(sum-previous), 64 * Number.EPSILON * magnitude);
      if (error <= 0.0001 * total) break;
      previous = sum;
    }
  }
  if (!Number.isFinite(total) || total <= 0 || total > limit + error || error > 0.01 * total) {
    return {total:null, error:null};
  }
  return {total:Math.min(total, limit) / MM2_PER_M2, error:error / MM2_PER_M2};
}

export function projectedHalfWidth(panel, nx, ny) {
  return 0.5 * (panel.w * Math.abs(nx * panel.c + ny * panel.s)
    + panel.d * Math.abs(-nx * panel.s + ny * panel.c));
}

function bounds(panel) {
  const halfX = projectedHalfWidth(panel, 1, 0);
  const halfY = projectedHalfWidth(panel, 0, 1);
  return {left: panel.x - halfX, right: panel.x + halfX,
          bottom: panel.y - halfY, top: panel.y + halfY};
}

// At fraction t along the gap, the ray bundle is (1-t) upper + t lower.
// Its polygon inherits the edge normals of the apertures. Along each of
// these axes and both ROI axes, the projected endpoints vary linearly in t.
// All projections must overlap the ROI at the same height.
function reachesZone(upper, lower, zone) {
  let {first, last} = zone;
  const axes = [[1, 0], [0, 1], [upper.c, upper.s], [-upper.s, upper.c],
                [lower.c, lower.s], [-lower.s, lower.c]];
  const x = (zone.left + zone.right) / 2, y = (zone.bottom + zone.top) / 2;
  const tolerance = 64 * Number.EPSILON * Math.max(1, Math.abs(x), Math.abs(y),
    Math.abs(upper.x), Math.abs(upper.y), upper.w, upper.d,
    Math.abs(lower.x), Math.abs(lower.y), lower.w, lower.d);
  for (const [nx, ny] of axes) {
    const radius = (Math.abs(nx) * (zone.right - zone.left) + Math.abs(ny) * (zone.top - zone.bottom)) / 2;
    const top = (upper.x - x) * nx + (upper.y - y) * ny;
    const bottom = (lower.x - x) * nx + (lower.y - y) * ny;
    const topLimit = radius + projectedHalfWidth(upper, nx, ny) + tolerance;
    const bottomLimit = radius + projectedHalfWidth(lower, nx, ny) + tolerance;
    for (const sign of [-1, 1]) {
      const a = sign * top - topLimit;
      const b = sign * bottom - bottomLimit;
      if (a > 0 && b > 0) return false;
      if (a > 0) first = Math.max(first, a / (a - b));
      if (b > 0) last = Math.min(last, a / (a - b));
      if (first > last) return false;
    }
  }
  return true;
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

function integrateZone(upper, lower, zone, active, total, pairError) {
  const top = bounds(upper), bottom = bounds(lower);
  const start = projectedBounds(top, zone, zone.first, zone.last, bottom);
  const width = start.right - start.left, depth = start.top - start.bottom;
  if (width <= 0 || depth <= 0) return {rate: 0, error: 0, share: 0};
  if (total === null) return {rate: null, error: null, share: 0};
  // A whole cross-section of the ray bundle fits inside the ROI.
  const t = (zone.first + zone.last) / 2;
  const at = edge => (1 - t) * top[edge] + t * bottom[edge];
  if (at('left') >= zone.left && at('right') <= zone.right &&
      at('bottom') >= zone.bottom && at('top') <= zone.top) {
    return {rate: total, error: pairError, share: total};
  }

  replicates ??= shiftedReplicates();
  const sums = new Float64Array(replicates.length);
  const height = upper.z - lower.z, height2 = height * height;
  const scale = width * depth * HALF_PI / MM2_PER_M2;
  let union = 0, squares = 0;

  // Balance a uniform aperture proposal against a cos³(theta) directional
  // proposal using the area of the conditional receiver box. Split each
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
  const {total, error} = integrateApertures(upper, lower);
  const unique = new Map();
  for (const {index, ...zone} of clipZones(zones, upper.z, lower.z)) {
    const key = JSON.stringify(zone);
    if (!unique.has(key)) unique.set(key, {...zone, indices: []});
    unique.get(key).indices.push(index);
  }
  const active = [...unique.values()].filter(zone => reachesZone(upper, lower, zone));
  const byZone = Array(zones.length).fill(0);
  const errors = Array(zones.length).fill(0);
  let union = 0;
  for (const zone of active) {
    const result = integrateZone(upper, lower, zone, active, total, error);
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
  if (byZone.includes(null) && (total === null || largest < total)) union = null;
  return { total, error, union, byZone, errors };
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
  const rate = coefficient => coefficient === null ? (factor > 0 ? null : 0) : factor * coefficient;
  const nextGeometry = new Map();
  const pairs = [];
  let summedHz = 0;
  let summedRoiHz = 0;
  for (const {upper, lower} of detectorPairs(panels)) {
    const key = JSON.stringify([geometryKey(upper), geometryKey(lower), zoneKey]);
    const coefficient = previousGeometry.get(key) || nextGeometry.get(key) || integratePair(upper, lower, zones);
    nextGeometry.set(key, coefficient);
    const hz = rate(coefficient.total);
    const errorHz = rate(coefficient.error);
    const roiHz = rate(coefficient.union);
    const roiRates = Object.fromEntries(zones.map((zone, i) => [zone.id, rate(coefficient.byZone[i])]));
    const roiErrorsHz = Object.fromEntries(zones.map((zone, i) => [zone.id, rate(coefficient.errors[i])]));
    pairs.push({ upperId: upper.id, lowerId: lower.id, hz, errorHz, roiHz, roiRates, roiErrorsHz });
    if (hz === null) summedHz = null;
    else if (summedHz !== null) summedHz += hz;
    if (roiHz === null) summedRoiHz = null;
    else if (summedRoiHz !== null) summedRoiHz += roiHz;
  }
  previousGeometry = nextGeometry;
  return { pairs, summedHz, summedRoiHz };
}

export { collisions } from './clearance.js';
