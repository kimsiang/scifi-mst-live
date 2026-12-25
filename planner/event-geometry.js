// World coordinates in mm; both panel midplanes are horizontal and +Z is up.
import { insidePanel, panelGeometry } from './physics.js';

const MAX_TRIALS = 4096;

function generator(seed) {
  // Same Mulberry32 sequence family as the event display, with independent local state.
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
}

function pointOnPanel(panel, random) {
  const u = (random() - 0.5) * panel.w;
  const v = (random() - 0.5) * panel.d;
  return [panel.x + u * panel.c - v * panel.s, panel.y + u * panel.s + v * panel.c, panel.z];
}

function projectedHalfWidth(panel, nx, ny) {
  return 0.5 * (panel.w * Math.abs(nx * panel.c + ny * panel.s)
    + panel.d * Math.abs(-nx * panel.s + ny * panel.c));
}

// Any projected gap bounds the horizontal distance from below. Four rectangle axes
// plus the centre direction tighten the rejection envelope for disjoint detectors.
function lowerDistance(a, b, height) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const centreDistance = Math.hypot(dx, dy);
  const axes = [[a.c, a.s], [-a.s, a.c], [b.c, b.s], [-b.s, b.c]];
  if (centreDistance) axes.push([dx / centreDistance, dy / centreDistance]);
  let gap = 0;
  for (const [nx, ny] of axes) {
    const separation = Math.abs(dx * nx + dy * ny) - projectedHalfWidth(a, nx, ny) - projectedHalfWidth(b, nx, ny);
    gap = Math.max(gap, separation);
  }
  return Math.hypot(height, gap);
}

/**
 * One geometrical coincidence, conditional on detection. The density on the two
 * rectangles is proportional to H^4/r^6 dA1 dA2 for I(theta) = I0 cos²(theta).
 * Constant site transmission and panel efficiencies cancel in that distribution.
 * Null means a missing/invalid pair, zero normalization or no acceptance in the
 * bounded rejection budget. Every accepted event is an unweighted sample.
 */
export function sampleGeometricEvent(plan, upperId, lowerId, seed) {
  const top = plan.panels.find(p => p.id === upperId && p.role === 'upper');
  const bottom = plan.panels.find(p => p.id === lowerId && p.role === 'lower');
  const settings = plan.settings || {};
  if (!top || !bottom || !(top.z > bottom.z) || settings.intensity === 0 ||
      settings.efficiency === 0 || settings.transmission === 0) return null;

  const upper = panelGeometry(top), lower = panelGeometry(bottom);
  const [anchor, receiver] = upper.area <= lower.area ? [upper, lower] : [lower, upper];
  const height = top.z - bottom.z;
  const minDistance = lowerDistance(anchor, receiver, height);
  // Select the proposal with the smaller envelope integral. The common anchor
  // area cancels. Logs keep the decision finite for very distant offset pairs.
  const logEndpointEnvelope = Math.log(receiver.w) + Math.log(receiver.d)
    + 4 * Math.log(height / minDistance) - 2 * Math.log(minDistance);
  const sampleEndpoints = logEndpointEnvelope < Math.log(Math.PI / 2);
  const random = generator(seed);
  for (let trial = 0; trial < MAX_TRIALS; trial++) {
    const a = pointOnPanel(anchor, random);
    let b;
    if (sampleEndpoints) {
      b = pointOnPanel(receiver, random);
      const distance = Math.hypot(b[0] - a[0], b[1] - a[1], height);
      if (random() > (minDistance / distance) ** 6) continue;
    } else {
      // Flux on a horizontal aperture is proportional to cos³(theta) dOmega.
      // cos^4(theta) is then uniform; azimuth is uniform on [0, 2pi).
      const slope = Math.sqrt(1 / Math.sqrt(random()) - 1);
      const phi = random() * 2 * Math.PI;
      const x = a[0] + height * slope * Math.cos(phi);
      const y = a[1] + height * slope * Math.sin(phi);
      if (!insidePanel(receiver, x, y)) continue;
      b = [x, y, receiver.z];
    }
    const truth = anchor === upper ? [a, b] : [b, a];
    return { seed: seed >>> 0, tries: trial + 1, truth, fits: [], hits: truth.map(point => [...point]), poca: null,
      thetaMrad: null, momentumGeV: null, reconstructed: false, status: 'Geometric panel crossings' };
  }
  return null;
}

// Slab intersection for a closed segment. Coplanar tracks on box faces count.
function crossesBox(a, b, lo, hi) {
  let start = 0, end = 1;
  for (let k = 0; k < 3; k++) {
    const delta = b[k] - a[k];
    if (delta === 0) {
      if (a[k] < lo[k] || a[k] > hi[k]) return false;
    } else {
      const t0 = (lo[k] - a[k]) / delta, t1 = (hi[k] - a[k]) / delta;
      start = Math.max(start, Math.min(t0, t1));
      end = Math.min(end, Math.max(t0, t1));
      if (end < start) return false;
    }
  }
  return true;
}

/**
 * IDs of target boxes touched by this polyline, each returned once in plan order.
 * Pass both panel IDs to clip the path to their vertical interval; omit both to
 * classify the entire path. A missing point starts a new disconnected subpath.
 */
export function crossedRegions(plan, path, upperId, lowerId) {
  if (!Array.isArray(path) || path.length < 2) return [];
  let lowZ = -Infinity, highZ = Infinity;
  if (upperId !== undefined || lowerId !== undefined) {
    const upper = plan.panels.find(p => p.id === upperId && p.role === 'upper');
    const lower = plan.panels.find(p => p.id === lowerId && p.role === 'lower');
    if (!upper || !lower || !(upper.z > lower.z)) return [];
    lowZ = lower.z;
    highZ = upper.z;
  }
  const validPoint = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
  const segments = [];
  for (let i = 1; i < path.length; i++) {
    if (validPoint(path[i - 1]) && validPoint(path[i])) segments.push([path[i - 1], path[i]]);
  }
  const ids = [];
  for (const z of plan.zones) {
    if (z.kind !== 'roi') continue;
    const lo = [z.x - z.w / 2, z.y - z.d / 2, Math.max(lowZ, z.z - z.h / 2)];
    const hi = [z.x + z.w / 2, z.y + z.d / 2, Math.min(highZ, z.z + z.h / 2)];
    if (lo[2] <= hi[2] && segments.some(([a, b]) => crossesBox(a, b, lo, hi))) ids.push(z.id);
  }
  return ids;
}
