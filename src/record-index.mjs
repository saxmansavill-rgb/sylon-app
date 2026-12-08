// Lookups by id or by a field across a collection. A saved collection is frozen and keeps its identity until it
// changes (see draft.mjs), so its index is built once and reused by every request until then. Arrays that are not
// frozen (drafts inside an update, lists built on the fly) get a fresh index each time.
const cache = new WeakMap();
function cached(rows, key, build) {
  if (!Object.isFrozen(rows)) return build();
  let entry = cache.get(rows);
  if (!entry) cache.set(rows, entry = new Map());
  if (!entry.has(key)) entry.set(key, build());
  return entry.get(key);
}

// Records grouped by a value, skipping empty ones.
export function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const value = key(row);
    if (!value) continue;
    const group = groups.get(value);
    if (group) group.push(row); else groups.set(value, [row]);
  }
  return groups;
}

// Map id -> record (the first, as Array.find would return).
export const byId = (rows = []) => cached(rows, 'id', () => {
  const index = new Map();
  for (const row of rows) if (!index.has(row.id)) index.set(row.id, row);
  return index;
});

// Map value -> records with that value in `field`, in collection order.
export const byField = (rows = [], field) => cached(rows, 'field:' + field, () => groupBy(rows, row => row[field]));
