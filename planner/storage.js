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
    date:new Date().toISOString().slice(0, 10),
    datum:patch.datum ?? previous?.datum ?? 'Local XYZ · mm',
    state:patch.state ?? 'draft'
  });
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
    return legacy === null ? null : validatePlan(JSON.parse(legacy));
  }

  function isCurrent(issue) {
    const [head, previous] = snapshots(getStorage(), issue.id);
    return Boolean(head) && head.key === observedKey && head.revision === issue.revision &&
      head.revision !== previous?.revision;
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
    const checked = validatePlan(plan);
    if (!checked.issue) throw new Error('Assign a survey ID before saving.');
    const {id,revision} = checked.issue;
    const json = JSON.stringify(checked);
    const history = snapshots(storage,id);
    const head = latest(history);
    if (head && storage.getItem(head) === json) {
      storage.setItem(activeKey,id);
      observedKey = head;
      return;
    }
    if (previousIssue) {
      if (!head || observedKey !== head || previousIssue.id !== id || previousIssue.revision !== history[0].revision ||
          revision !== previousIssue.revision + 1) conflict();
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
  return {load,list,read,write,isCurrent};
}
