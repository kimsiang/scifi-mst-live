// These bounds match the live instrument controls. The shared engine supplies
// the defaults. Display styling, image cuts and exposure estimates are separate
// from the generator, tracking response, target transport and reconstruction.
import { DEF, slabGeometryError } from './instrument-core.js';

const ranges = {
  detX:[200,1200], detY:[200,1200], fibD:[0.25,2], pitch:[0.25,4],
  lever:[50,800], gap:[10,600], support:[0,5], ly:[2,40], thr:[0.5,8],
  att:[500,5000], noise:[0,3], objX:[300,2000], objY:[300,2000], objZ:[80,800],
  barD:[6,40], barS:[50,400], cover:[10,100], voidS:[10,300],
  voidX:[-600,600], voidY:[-600,600], voidZ:[-300,300],
  corrLoss:[5,100], corrLen:[20,600], corrX:[-600,600], corrY:[-600,600], step:[0.5,5]
};
const choices = {
  shape:['round','square'], lpsl:[2,4], nsl:[2,3], gang:[1,2,3,4], mux:[1,2,3,4,8],
  meshTop:[0,1], meshBot:[0,1], voidOn:[0,1], corrOn:[0,1]
};

export function physicalParameters(raw, { live = false, allowLegacySlab = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Instrument parameters must be an object from a SciFi setup.');
  }
  for (const key of Object.keys(raw)) {
    if (Object.hasOwn(ranges, key) || Object.hasOwn(choices, key)) continue;
    if (live && Object.hasOwn(DEF, key)) continue;
    throw new Error('Unknown instrument parameter: ' + key);
  }
  const result = {};
  for (const [key, [lo,hi]] of Object.entries(ranges)) {
    const value = raw[key];
    if (!Number.isFinite(value) || value < lo || value > hi) {
      throw new Error('Instrument ' + key + ' must be a number between ' + lo + ' and ' + hi + '.');
    }
    result[key] = value;
  }
  for (const [key, allowed] of Object.entries(choices)) {
    if (!allowed.includes(raw[key])) throw new Error('Invalid instrument ' + key + '.');
    result[key] = raw[key];
  }
  if (result.pitch < result.fibD) throw new Error('Fibre pitch must be at least the fibre diameter.');
  const slabError = slabGeometryError(result);
  if (slabError && !allowLegacySlab) throw new RangeError(slabError);
  return result;
}
