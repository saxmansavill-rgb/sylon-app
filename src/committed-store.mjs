import { deepFreeze, produce } from './draft.mjs';

// The store API the app uses ({ snapshot, update }) over a backend's `save(saved, next)`, with copy-on-write state
// (draft.mjs). `snapshot()` costs nothing: readers share the saved, frozen objects, and only the top level is a
// fresh object, so a caller can add its own fields to it. `update(change)` edits a draft, so a change copies only
// what it touches, and `save` gets the previous and next saved states to compare by identity. Changes run one at
// a time; a failed save leaves the state as it was.
export async function committedStore({ loaded, normalize = () => {}, save, ready = () => {} }) {
  let saved = deepFreeze(loaded);
  // Normalizing on load is not saved until the next change, as with the JSON files.
  let state = (await produce(saved, draft => { normalize(draft); })).state;
  let pending = Promise.resolve();
  return {
    snapshot() { ready(); return { ...state }; },
    update(change) {
      const write = pending.then(async () => {
        ready();
        const { state: next, result } = await produce(state, change);
        if (result === false) return { ...state };
        if (next !== saved) { await save(saved, next); saved = next; }
        state = next;
        return { ...state };
      });
      pending = write.catch(() => {});
      return write;
    }
  };
}
