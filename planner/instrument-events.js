import { DEF, SIM } from './instrument-core.js';
import { physicalParameters } from './instrument-parameters.js';
import { instrumentCompatibility, linkedStackSpan, LIMITS } from './model.js';

const MAX_ATTEMPTS = LIMITS.eventTrials;
const near = (a, b) => Math.abs(a - b) <= 1e-7;
const hitLabel = '1D fibre clusters';
const hitDescription = 'Markers show the measured cluster centroid and the simulated position along the fibre.';

function unsupported(reason) {
  return { supported: false, reason, geometry: null, origin: null, parameters: null };
}

// The deployed rectangular panel represents the mean superlayer midplane of one
// arm. The native simulator uses a common central axis, equal active apertures
// and the same detector-to-slab gap on each side.
export function inspectInstrument(plan, upperId, lowerId) {
  const upper = plan.panels.find(p => p.id === upperId && p.role === 'upper');
  const lower = plan.panels.find(p => p.id === lowerId && p.role === 'lower');
  if (!upper || !lower || upper.z <= lower.z) return unsupported('Select an upper panel above a lower panel.');
  const compatibility = instrumentCompatibility(plan);
  if (!compatibility.ok) return unsupported(compatibility.reason);
  const { origin, parameters } = compatibility;
  if (![upper, lower].every(p => near(p.x, origin[0]) && near(p.y, origin[1]) && near(p.yaw, 0))) {
    return unsupported('The fibre model needs both panels centred on the slab and aligned to its X and Y axes.');
  }
  if (!near(upper.w, lower.w) || !near(upper.d, lower.d)) {
    return unsupported('The fibre model needs equal upper and lower active apertures.');
  }
  const halfSpan = upper.z - origin[2];
  if (!near(halfSpan, origin[2] - lower.z)) {
    return unsupported('The fibre model needs equal detector-to-slab gaps above and below the target.');
  }
  const thickness = parameters.lpsl * parameters.fibD;
  if (!near(upper.t, thickness) || !near(lower.t, thickness)) {
    return unsupported('Panel thickness differs from the superlayer thickness in the saved fibre setup.');
  }
  const span = (parameters.nsl - 1) * parameters.lever;
  for (const panel of [upper, lower]) {
    if (!near(panel.stackSpan ?? linkedStackSpan(panel, plan), span)) {
      return unsupported(`${panel.name} needs a verified ${span} mm stack span for the saved fibre setup.`);
    }
  }
  const gap = halfSpan - (parameters.objZ + thickness + span) / 2;
  try {
    const mapped = physicalParameters({ ...parameters, detX: upper.w, detY: upper.d, gap });
    const complete = { ...DEF, ...mapped };
    return { supported: true, reason: compatibility.reason, origin, parameters: complete, geometry: SIM.build(complete) };
  } catch (error) {
    return unsupported(error.message);
  }
}

function emptyEvent(seed, status, tries = 0) {
  return { seed, tries, truth: [], fits: [], hits: [], poca: null, thetaMrad: null, momentumGeV: null,
    reconstructed: false, status, hitLabel, hitDescription };
}

// Reduce GPU and canvas work only after projecting a full event. Collapse at
// most six steps when the chord keeps each intermediate sample within 0.05 mm.
// Keep endpoints and bends, including the detector / slab transitions.
export function displayPath(points) {
  const stride = 6;
  if (points.length <= stride) return points;
  const result = [points[0]];
  let i = 0;
  while (i + stride < points.length) {
    const a = points[i], b = points[i + stride];
    let advance = stride;
    for (let j = 1; j < stride; j++) {
      const p = points[i + j];
      const t = j / stride;
      const x = p[0] - a[0] - t * (b[0] - a[0]);
      const y = p[1] - a[1] - t * (b[1] - a[1]);
      const z = p[2] - a[2] - t * (b[2] - a[2]);
      if (x*x + y*y + z*z > 0.05 ** 2) {
        advance = 1;
        break;
      }
    }
    i += advance;
    result.push(points[i]);
  }
  return result.concat(points.slice(i + 1));
}

export function projectEvent(raw, geometry, origin, seed, tries) {
  const world = (x, y, z) => [x + origin[0], y + origin[1], z + origin[2]];
  const event = emptyEvent(seed, raw.why, tries);
  event.truth = (raw.path || []).map(([x,y,z]) => world(x,y,z));
  if (Number.isFinite(raw.pObj)) event.momentumGeV = raw.pObj / 1000;
  for (const layer of geometry.layers) {
    const cross = raw.cross?.[layer.id];
    if (!cross) continue;
    for (const cluster of raw.clu?.[layer.id] || []) {
      // A single fibre layer measures u only. The along-fibre v comes from MC,
      // matching the existing event page, including positions of noise clusters.
      event.hits.push(layer.proj === 0 ? world(cluster.u, cross.v, layer.z) : world(cross.v, cluster.u, layer.z));
    }
  }
  if (event.truth.length < 2) {
    event.status = 'The simulator returned no displayable path.';
    return event;
  }
  if (!raw.ok) return event;

  function fitted(arm, z) {
    const [fx, fy] = raw.fit[arm];
    return world(fx.a + fx.b * z, fy.a + fy.b * z, z);
  }
  const {zGen, zBot} = geometry;
  const join = raw.poca && Math.max(zBot, Math.min(zGen, raw.poca.z));
  event.fits = [[fitted(0, zGen), fitted(0, join ?? zBot)], [fitted(1, join ?? zGen), fitted(1, zBot)]];
  if (raw.poca) event.poca = world(raw.poca.x, raw.poca.y, raw.poca.z);
  event.thetaMrad = raw.th;
  event.reconstructed = true;
  event.status = raw.poca ? 'Reconstructed SciFi track' : 'Parallel tracks · No unique PoCA';
  return event;
}

export function captureFit(event, pair, inspection, setupIssue) {
  if (!event.poca) throw Error('Select a track with a unique PoCA to mark a region.');
  return {
    source:event.source, upperId:pair.upperId, lowerId:pair.lowerId, seed:event.seed, tries:event.tries,
    poca:event.poca, thetaMrad:event.thetaMrad, setupIssue, origin:inspection.origin,
    parameters:physicalParameters(inspection.parameters, {live:true})
  };
}

export function matchesFitSetup(inspection, fit) {
  return inspection?.supported && fit.origin.every((value,i) => near(value,inspection.origin[i])) &&
    Object.entries(fit.parameters).every(([key,value]) => inspection.parameters[key] === value);
}

// Replay against the applied instrument, without replacing survey geometry.
// A later revision can still match after an ROI move or an exposure edit.
export function replayFit(inspection, fit) {
  if (!inspection.supported) throw Error(inspection.reason);
  if (!matchesFitSetup(inspection,fit)) {
    throw Error('The instrument setup has changed. Open the source revision to replay this fit.');
  }
  const event = SIM.withSeed(fit.seed, () => nextInstrumentEvent(inspection,fit.seed));
  if (event.reconstructed && !event.poca) {
    throw Error('This saved fit is parallel. Its depth cannot be reproduced. Review the region manually.');
  }
  if (!event.reconstructed || event.tries !== fit.tries || !near(event.thetaMrad,fit.thetaMrad) ||
      !event.poca.every((value,i) => near(value,fit.poca[i]))) {
    throw Error('This simulation could not reproduce the saved trial, angle and PoCA.');
  }
  return event;
}

/** Seed and attempt ordering match the event display's reconstructed-event mode. */
export function nextInstrumentEvent(inspection, seed) {
  const eventSeed = seed >>> 0;
  if (!inspection?.supported) return emptyEvent(eventSeed, inspection?.reason || 'Choose a supported instrument pair.');
  SIM.seed(eventSeed);
  let last;
  const misses = new Map();
  for (let tries = 1; tries <= MAX_ATTEMPTS; tries++) {
    last = SIM.simulate(inspection.geometry, true);
    if (last.ok) return projectEvent(last, inspection.geometry, inspection.origin, eventSeed, tries);
    const reason = last.why || 'no track fit';
    misses.set(reason, (misses.get(reason) || 0) + 1);
  }
  const event = projectEvent(last, inspection.geometry, inspection.origin, eventSeed, MAX_ATTEMPTS);
  const reasons = [...misses].map(([reason, count]) => count + ' ' + reason).join(', ');
  event.status = 'No reconstruction in ' + MAX_ATTEMPTS + ' trials (' + reasons + '). '
    + (event.truth.length > 1 ? 'Showing the final simulated muon.' : 'No displayable path.');
  return event;
}
