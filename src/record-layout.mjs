// Splits a store's state into one small settings value plus one row per record, and works out which rows a
// change touched. Any top-level array whose items are all objects with a unique string id is stored as rows
// (leads, contacts, listings, deals, tasks, WhatsApp threads, activity, accounts…); everything else stays in
// the settings value. Rows keep their array order through a numeric position: inserts, removals and single
// moves only write the rows involved, never the whole collection.

const step = 1024;
const minimumGap = 1e-6;

const isRecordArray = value => Array.isArray(value) && value.every(item =>
  item && typeof item === 'object' && !Array.isArray(item) && typeof item.id === 'string' && item.id.length > 0) &&
  new Set(value.map(item => item.id)).size === value.length;

// The parts of a state object: `keys` keeps top-level key order, `collections` lists the keys held as rows.
export function splitState(state) {
  const keys = Object.keys(state).filter(key => state[key] !== undefined); // as JSON.stringify leaves them out
  const collections = keys.filter(key => isRecordArray(state[key]));
  const inline = {};
  for (const key of keys) if (!collections.includes(key)) inline[key] = state[key];
  return { meta: { format: 1, keys, collections, inline }, rows: new Map(collections.map(key => [key, state[key]])) };
}

// Rebuilds the state from stored parts. `rows` maps collection -> items already in position order.
export function joinState(meta, rows) {
  if (!meta || meta.format !== 1 || !Array.isArray(meta.keys) || !Array.isArray(meta.collections)) {
    throw new Error('Stored records use an unknown layout.');
  }
  const state = {};
  for (const key of meta.keys) {
    if (meta.collections.includes(key)) state[key] = rows.get(key) ?? [];
    else if (meta.inline && Object.hasOwn(meta.inline, key)) state[key] = meta.inline[key];
  }
  return state;
}

export const initialPositions = items => new Map(items.map((item, index) => [item.id, index * step]));

// Longest strictly increasing run of old positions, as a set of indexes into `values` (undefined = new item).
function keptIndexes(values) {
  const tails = []; const tailIndex = []; const previous = new Array(values.length).fill(-1);
  values.forEach((value, index) => {
    if (value === undefined) return;
    let low = 0, high = tails.length;
    while (low < high) { const middle = (low + high) >> 1; if (tails[middle] < value) low = middle + 1; else high = middle; }
    tails[low] = value; tailIndex[low] = index; previous[index] = low > 0 ? tailIndex[low - 1] : -1;
  });
  const kept = new Set();
  for (let index = tailIndex[tails.length - 1] ?? -1; index >= 0; index = previous[index]) kept.add(index);
  return kept;
}

// New positions for `items` given the positions stored for the previous order. Items that kept their relative
// order keep their positions; new or moved items get positions between their neighbours.
export function placeItems(items, stored) {
  const old = items.map(item => stored.get(item.id));
  const kept = keptIndexes(old);
  const next = new Map();
  let index = 0;
  while (index < items.length) {
    if (kept.has(index)) { next.set(items[index].id, old[index]); index++; continue; }
    const start = index;
    while (index < items.length && !kept.has(index)) index++;
    const count = index - start;
    const low = start > 0 ? next.get(items[start - 1].id) : undefined;
    const high = index < items.length ? old[index] : undefined;
    let first, gap;
    if (low === undefined && high === undefined) { first = 0; gap = step; }
    else if (low === undefined) { gap = step; first = high - count * step; }
    else if (high === undefined) { gap = step; first = low + step; }
    else { gap = (high - low) / (count + 1); first = low + gap; }
    if (gap < minimumGap) return initialPositions(items); // too crowded: renumber this collection once
    for (let offset = 0; offset < count; offset++) next.set(items[start + offset].id, first + offset * gap);
  }
  return next;
}

// Bookkeeping for the last saved state, which must be frozen (see draft.mjs): which keys are rows, their
// positions (Map collection -> Map id -> position) and the settings text.
export function trackSaved(state, positions) {
  const { meta } = splitState(state);
  return { state, keys: meta.keys, collections: new Set(meta.collections), positions, metaText: JSON.stringify(meta) };
}

const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

// What to write to go from the saved state to `next`. Unchanged records are the same objects in both (copy-on-
// write keeps them shared), so only collections whose array changed are compared, record by record, by identity.
// `commit()` updates the bookkeeping once the write succeeded.
export function planChanges(saved, next) {
  const keys = Object.keys(next).filter(key => next[key] !== undefined);
  const collections = new Set(); const positions = new Map(saved.positions);
  const upserts = []; const deletes = []; const dropped = [];
  let inlineChanged = false;
  for (const key of keys) {
    const value = next[key]; const before = saved.state[key]; const wasRows = saved.collections.has(key);
    if (value === before) { if (wasRows) collections.add(key); continue; }
    if (!isRecordArray(value)) { inlineChanged = true; continue; }
    collections.add(key);
    const previous = wasRows ? new Map(before.map(item => [item.id, item])) : new Map();
    const stored = wasRows ? saved.positions.get(key) ?? new Map() : new Map();
    const place = placeItems(value, stored);
    for (const item of value) {
      const position = place.get(item.id);
      if (previous.get(item.id) !== item || stored.get(item.id) !== position) upserts.push({ collection: key, id: item.id, position, text: JSON.stringify(item) });
    }
    for (const id of stored.keys()) if (!place.has(id)) deletes.push({ collection: key, id });
    positions.set(key, place);
  }
  for (const key of saved.collections) if (!collections.has(key)) { dropped.push(key); positions.delete(key); }
  let meta = null; let metaText = saved.metaText;
  if (inlineChanged || dropped.length || !sameList(keys, saved.keys) || collections.size !== saved.collections.size) {
    meta = { format: 1, keys, collections: keys.filter(key => collections.has(key)), inline: Object.fromEntries(keys.filter(key => !collections.has(key)).map(key => [key, next[key]])) };
    metaText = JSON.stringify(meta);
  }
  const metaChanged = metaText !== saved.metaText;
  const changed = metaChanged || upserts.length > 0 || deletes.length > 0 || dropped.length > 0;
  return { changed, metaText, metaChanged, upserts, deletes, dropped,
    commit() { Object.assign(saved, { state: next, keys, collections, positions, metaText }); } };
}

// Rows grouped into batches of roughly `limit` bytes of JSON, for multi-row statements.
export function batches(rows, limit = 1_000_000) {
  const groups = []; let group = []; let size = 0;
  for (const row of rows) {
    const length = (row.text?.length ?? 0) + 64;
    if (group.length && size + length > limit) { groups.push(group); group = []; size = 0; }
    group.push(row); size += length;
  }
  if (group.length) groups.push(group);
  return groups;
}

// Row counts per collection, used to check a conversion wrote everything.
export function rowCounts(state) {
  const { rows } = splitState(state);
  return Object.fromEntries([...rows].map(([collection, items]) => [collection, items.length]));
}
