// Live updates (F3): a signed-in hosted workspace keeps one event stream open (GET /api/events) and refreshes
// alerts, the inbox and leads as soon as they change. Polling stays as a slow fallback: once a minute while the
// stream is connected, at its usual pace when it is not.
export function setupLiveUpdates() {
  let source;
  let connected = false;
  const listeners = new Set();
  const lastPoll = new Map();

  function start(session) {
    if (session?.mode !== 'pilot' || typeof EventSource !== 'function' || source) return;
    source = new EventSource('/api/events');
    source.addEventListener('open', () => { connected = true; });
    // EventSource reconnects by itself; a signed-out or failed stream closes and polling carries on.
    source.addEventListener('error', () => { connected = source.readyState === EventSource.OPEN; });
    source.addEventListener('change', event => {
      let topics;
      try { topics = new Set(JSON.parse(event.data).topics); } catch { return; }
      for (const listener of listeners) {
        try { listener(topics); } catch {}
      }
    });
  }

  return {
    start,
    onChange(listener) { listeners.add(listener); },
    // Whether a poller named `name` should run now.
    pollDue(name) {
      if (!connected) return true;
      const now = Date.now();
      if (now - (lastPoll.get(name) ?? 0) < 60_000) return false;
      lastPoll.set(name, now);
      return true;
    }
  };
}
