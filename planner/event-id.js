export const DEFAULT_PAIR = {upperId:'upper-arm', lowerId:'lower-arm'};
export const FIRST_SEED = 20261001;
export const SEED_STEP = 0x9e3779b1;

function pairLabel({upperId, lowerId}) {
  if (upperId === DEFAULT_PAIR.upperId && lowerId === DEFAULT_PAIR.lowerId) return 'U/L';
  const ids = upperId + '/' + lowerId;
  if (ids.length <= 10 && ids !== 'U/L') return ids;
  // Keep generated UUIDs out of the playback controls. The full IDs remain
  // in the accessible label, and selection always uses the original pair.
  let code = 0x811c9dc5;
  for (let i = 0; i < ids.length; i++) code = Math.imul(code ^ ids.charCodeAt(i), 0x01000193);
  return 'P' + (code >>> 0).toString(36).toUpperCase();
}

export function displayEventId(element, pair, event) {
  const geometric = event?.source === 'geometry';
  const source = geometric ? 'Geometric' : 'Fibre';
  const id = event ? pairLabel(pair) + ' · ' + (geometric ? 'G' : 'S') + event.seed + ' · T' + event.tries : '';
  element.textContent = id || '—';
  element.dataset.eventId = id;
  element.title = event ? source + ' event, upper ' + pair.upperId + ', lower ' + pair.lowerId +
    ', seed ' + event.seed + ', trial ' + event.tries : 'No event selected';
  element.setAttribute('aria-label',element.title);
}
