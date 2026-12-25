import { validateIssue, validatePlan } from './model.js';

const legacyKey = 'scifi.planner.draft.v1';
const activeKey = 'scifi.planner.active.v2';
const prefix = 'scifi.planner.survey.v2.';

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function issueFor(previousIssue = null, patch = {}) {
  const previous = previousIssue && validateIssue(previousIssue);
  return validateIssue({
    id:previous?.id ?? randomId(),
    revision:(previous?.revision ?? 0) + 1,
    revisionId:randomId(),
    parentRevisionId:previous?.revisionId ?? null,
    date:new Date().toISOString().slice(0, 10),
    datum:patch.datum ?? previous?.datum ?? 'Local XYZ · mm',
    state:patch.state ?? 'draft'
  });
}

// The checksum detects edits to the issued contents. validatePlan orders the
// fields deterministically and drops display preferences such as selectedPair.
async function reviewDigest(plan) {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Open the planner over HTTPS or on localhost to verify and issue a reviewed plan.');
  }
  const normalized = validatePlan(plan);
  delete normalized.issue.reviewDigest;
  for (const measurement of normalized.measurements) {
    // Linked endpoints are derived from the panels. Trigonometric rounding
    // can vary between browsers even for identical survey coordinates.
    if (measurement.panelIds) {
      delete measurement.a;
      delete measurement.b;
    }
  }
  const bytes = new TextEncoder().encode(JSON.stringify(normalized));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return 'v1:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function reviewedIssue(plan) {
  const issue = issueFor(plan.issue, {state:'reviewed'});
  return {...issue, reviewDigest:await reviewDigest({...plan, issue})};
}

export async function reviewMatches(plan) {
  if (plan?.issue?.state !== 'reviewed' || !plan.issue.reviewDigest) return false;
  try {
    return plan.issue.reviewDigest === await reviewDigest(plan);
  } catch {
    // Allow a draft to open even if the current browser cannot check the file.
    return false;
  }
}

function conflict() {
  const error = new Error('Another revision of this survey is saved. Open it or save your work as a separate copy.');
  error.code = 'conflict';
  throw error;
}

// The revision and unique suffix make each write independent. Two tabs racing
// on the same revision can expose a conflict, but cannot replace each other's bytes.
function snapshots(storage, id) {
  const records = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const parts = /^([A-F0-9]{12,16})\.([1-9]\d*)\.(\d+)\.([A-F0-9]{16})$/.exec(key.slice(prefix.length));
    if (!parts) continue;
    const [, survey, revision, time] = parts;
    if (id !== undefined && survey !== id) continue;
    records.push({key, revision:Number(revision), time:Number(time)});
  }
  return records.sort((a,b) => b.revision - a.revision || b.time - a.time);
}

function latest(records) {
  if (records.length > 1 && records[0].revision === records[1].revision) conflict();
  return records[0]?.key;
}

function decode(key, json) {
  const plan = validatePlan(JSON.parse(json));
  if (!plan.issue || !key.startsWith(prefix + plan.issue.id + '.' + plan.issue.revision + '.')) {
    throw new Error('The saved survey ID or revision does not match the record.');
  }
  // Existing v2.6 snapshot keys already include a unique, random 16-digit suffix.
  // Reuse it so two tabs reopening a legacy survey agree on the same parent.
  if (!plan.issue.revisionId) {
    plan.issue = validateIssue({...plan.issue, revisionId:key.split('.').at(-1), parentRevisionId:null});
  }
  return plan;
}

export function createStore(backend) {
  // Access to localStorage itself can fail in a restricted browsing context.
  const getStorage = () => backend ?? window.localStorage;
  let observedKey = null;

  function read(key) {
    if (typeof key !== 'string' || !key.startsWith(prefix)) throw new Error('Choose a saved survey.');
    const json = getStorage().getItem(key);
    if (json === null) throw new Error('This survey revision is no longer available.');
    return decode(key, json);
  }

  function identify(plan) {
    if (!plan.issue || plan.issue.revisionId) return plan;
    // A legacy file can be a copy of a local snapshot or an independent edit.
    // Only reuse a local ID if the entire validated survey matches.
    const {id, revision} = plan.issue;
    try {
      const record = snapshots(getStorage(), id).find(item => item.revision === revision);
      if (record) {
        const local = read(record.key);
        const {revisionId, parentRevisionId} = local.issue;
        const candidate = {...plan, issue:{...plan.issue, revisionId, parentRevisionId}};
        if (JSON.stringify(candidate) === JSON.stringify(local)) return local;
      }
    } catch {
      // Keep file import available without storage. The subsequent write reports errors.
    }
    return {...plan, issue:{...plan.issue, revisionId:randomId(), parentRevisionId:null}};
  }

  function load() {
    const storage = getStorage();
    const id = storage.getItem(activeKey);
    if (id !== null) {
      const key = latest(snapshots(storage,id));
      const plan = read(key);
      observedKey = key;
      return plan;
    }
    observedKey = null;
    const legacy = storage.getItem(legacyKey);
    return legacy === null ? null : identify(validatePlan(JSON.parse(legacy)));
  }

  function isCurrent(issue) {
    const [head, previous] = snapshots(getStorage(), issue.id);
    return Boolean(head) && head.key === observedKey && head.revision === issue.revision &&
      head.revision !== previous?.revision && read(head.key).issue.revisionId === issue.revisionId;
  }

  function list() {
    const storage = getStorage();
    const ordered = snapshots(storage).sort((a,b) => b.time - a.time);
    const entries = [];
    for (const {key} of ordered) {
      const json = storage.getItem(key);
      if (json === null) continue;
      try {
        const {name,issue} = decode(key, json);
        entries.push({key,name,issue});
      } catch {
        // Keep other revisions recoverable if a single record is damaged.
      }
    }
    return entries;
  }

  function write(plan, previousIssue = null) {
    const storage = getStorage();
    const checked = identify(validatePlan(plan));
    if (!checked.issue) throw new Error('Assign a survey ID before saving.');
    const {id,revision,parentRevisionId} = checked.issue;
    const json = JSON.stringify(checked);
    const history = snapshots(storage,id);
    const head = latest(history);
    const current = head && read(head);
    if (current && current.issue.revision === revision && JSON.stringify(current) === json) {
      storage.setItem(activeKey,id);
      observedKey = head;
      return;
    }
    if (previousIssue) {
      if (!current || observedKey !== head || previousIssue.id !== id ||
          previousIssue.revision !== current.issue.revision || revision !== previousIssue.revision + 1 ||
          previousIssue.revisionId !== current.issue.revisionId || parentRevisionId !== current.issue.revisionId) conflict();
    } else if (head) {
      // An imported file can have the same issue fields as a local edit.
      // Further edits of that file must never inherit the local write base.
      observedKey = null;
      conflict();
    }

    const key = prefix + id + '.' + revision + '.' + Date.now() + '.' + randomId();
    storage.setItem(key, json);
    try {
      if (latest(snapshots(storage,id)) !== key) conflict();
      storage.setItem(activeKey,id);
      observedKey = key;
    } catch (error) {
      // A failed switch must keep the prior active survey and all its snapshots.
      storage.removeItem(key);
      throw error;
    }
    // Only prune this survey's older snapshots after the new one is durable.
    // Never remove keys created by another tab during this write.
    for (const older of history.slice(1)) storage.removeItem(older.key);
  }
  return {load,list,read,write,isCurrent,identify};
}
