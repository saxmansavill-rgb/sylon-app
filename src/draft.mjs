// Copy-on-write editing of a store's state. Saved state is deeply frozen and shared by every reader, so reading
// a workspace never copies it. A change edits a draft (a proxy over the frozen state): an object is copied only
// when the change touches it or something inside it, everything else stays shared with the previous state, and
// the result is frozen again. Frozen means saved: an object that is not frozen was made by the change.

const DRAFT = Symbol('sylon.draft');
const isObject = value => value !== null && typeof value === 'object';

export function deepFreeze(value) {
  if (!isObject(value) || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

const latest = state => state.copy ?? state.base;
function prepareCopy(state) {
  if (!state.copy) state.copy = Array.isArray(state.base) ? state.base.slice() : { ...state.base };
}
function markChanged(state) {
  for (let current = state; current && !current.modified; current = current.parent) { current.modified = true; prepareCopy(current); }
}
function readOnly(state) {
  if (state.done) throw new TypeError('This record is saved already. Change it inside the store update that read it.');
}

const handler = {
  get(target, prop) {
    const state = target[0];
    if (prop === DRAFT) return state;
    const source = latest(state);
    const value = source[prop];
    if (state.done || !isObject(value) || !Object.hasOwn(source, prop) || !Object.isFrozen(value)) return value;
    // A saved object read through a draft becomes a draft too, kept in this object's copy so it moves with it
    // (sorting, splicing) and is found again on the next read.
    prepareCopy(state);
    return (state.copy[prop] = createDraft(value, state, state.scope).proxy);
  },
  set(target, prop, value) {
    const state = target[0];
    readOnly(state);
    const source = latest(state);
    if (Object.is(source[prop], value) && Object.hasOwn(source, prop)) return true;
    markChanged(state);
    state.copy[prop] = value;
    return true;
  },
  deleteProperty(target, prop) {
    const state = target[0];
    readOnly(state);
    if (!Object.hasOwn(latest(state), prop)) return true;
    markChanged(state);
    delete state.copy[prop];
    return true;
  },
  has: (target, prop) => prop === DRAFT || prop in latest(target[0]),
  ownKeys: target => Reflect.ownKeys(latest(target[0])),
  getOwnPropertyDescriptor(target, prop) {
    const state = target[0];
    const source = latest(state);
    const own = Reflect.getOwnPropertyDescriptor(source, prop);
    if (!own) return undefined;
    // An array's length is the only property the proxy's own target has; report it as the target does.
    const length = Array.isArray(source) && prop === 'length';
    return { value: handler.get(target, prop), writable: true, enumerable: own.enumerable, configurable: !length };
  },
  defineProperty(target, prop, descriptor) {
    if (!('value' in descriptor)) throw new TypeError('Records hold plain values only.');
    return handler.set(target, prop, descriptor.value);
  },
  getPrototypeOf: target => Reflect.getPrototypeOf(target[0].base),
  setPrototypeOf() { throw new TypeError('Records hold plain values only.'); },
  preventExtensions() { throw new TypeError('Records are frozen when they are saved.'); }
};
// The proxy's target only carries the draft's state; arrays need an array target so Array.isArray works.
const arrayHandler = { ...handler, getOwnPropertyDescriptor(target, prop) {
  if (prop === 'length') return { value: latest(target[0]).length, writable: true, enumerable: false, configurable: false };
  return handler.getOwnPropertyDescriptor(target, prop);
} };

function createDraft(base, parent, scope) {
  const state = { base, copy: null, parent, scope, modified: false, done: false, result: undefined, proxy: undefined };
  const target = Array.isArray(base) ? [state] : { 0: state };
  state.proxy = new Proxy(target, Array.isArray(base) ? arrayHandler : handler);
  scope.push(state);
  return state;
}

function finish(value) {
  if (!isObject(value)) return value;
  const state = value[DRAFT];
  if (state) {
    if (state.result !== undefined) return state.result;
    if (!state.modified) return (state.result = state.base);
    const copy = state.copy;
    state.result = copy; // set first: a draft can be reached twice, or through itself
    for (const key of Object.keys(copy)) copy[key] = finish(copy[key]);
    return Object.freeze(copy);
  }
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) value[key] = finish(value[key]);
  return Object.freeze(value);
}

// Runs `change` on a draft of the frozen `base`. Resolves to { state, result }: the new frozen state (`base`
// itself when nothing changed) and what `change` returned. Drafts kept after this can still be read; editing
// one throws.
export async function produce(base, change) {
  const scope = [];
  const root = createDraft(base, null, scope);
  try {
    const result = await change(root.proxy);
    const state = finish(root.proxy);
    return { state, result };
  } finally {
    for (const state of scope) { state.done = true; if (state.result === undefined) state.result = state.copy ?? state.base; }
  }
}
