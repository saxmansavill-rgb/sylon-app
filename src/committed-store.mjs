import { deepFreeze, produce } from './draft.mjs';

// The store API the app uses ({ snapshot, update }) over a backend's `save(saved, next)`, with copy-on-write state
// (draft.mjs). `snapshot()` costs nothing: readers share the saved, frozen objects, and only the top level is a
// fresh object, so a caller can add its own fields to it. `update(change)` edits a draft, so a change copies only
// what it touches, and `save` gets the previous and next saved states to compare by identity. Changes run one at
// a time; a failed save leaves the state as it was. `observe(listener)` hears each saved change as
// (previous, next) after the save, never a change that failed to save.
export async function committedStore({ loaded, normalize = () => {}, save, ready = () => {} }) {
  let saved = deepFreeze(loaded);
  // Normalizing on load is not saved until the next change, as with the JSON files.
  let state = (await produce(saved, draft => { normalize(draft); })).state;
  let pending = Promise.resolve();
  const listeners = new Set();
  const announce = (previous, next) => setImmediate(() => {
    for (const listener of listeners) {
      try { listener(previous, next); } catch (error) { console.error('A saved change could not be announced.', error.code ?? error.name); }
    }
  });
  return {
    observe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    snapshot() { ready(); return { ...state }; },
    update(change) {
      const write = pending.then(async () => {
        ready();
        const { state: next, result } = await produce(state, change);
        if (result === false) return { ...state };
        if (next !== saved) {
          const previous = saved;
          await save(saved, next);
          saved = next;
          if (listeners.size) announce(previous, next);
        }
        state = next;
        return { ...state };
      });
      pending = write.catch(() => {});
      return write;
    }
  };
}
