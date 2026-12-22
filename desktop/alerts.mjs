// The online desktop app's notification stream (F3). The main process keeps GET /api/events open, also while
// the window is closed to the tray, and hands each notification to `show`. It disconnects during the
// member's quiet hours, so a free server can sleep overnight, and reconnects with backoff after errors.
// Everything outside (fetch, timers, clock) is passed in so tests can drive it.

const retryDelays = [2_000, 5_000, 15_000, 30_000, 60_000];
const signedOutDelay = 5 * 60_000;
const unsupportedDelay = 30 * 60_000;
const longest = 24 * 3_600_000;

export function parseEvents(buffer) {
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = blocks.pop();
  const events = [];
  for (const block of blocks) {
    const event = { name: 'message', data: '', id: undefined };
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const split = line.indexOf(':');
      const field = split < 0 ? line : line.slice(0, split);
      const value = split < 0 ? '' : line.slice(split + 1).replace(/^ /, '');
      if (field === 'event') event.name = value;
      else if (field === 'data') event.data += (event.data ? '\n' : '') + value;
      else if (field === 'id') event.id = value;
    }
    if (event.data) events.push(event);
  }
  return { events, rest };
}

export function desktopAlerts({ connect, show, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, onState = () => {} }) {
  let controller;
  let timer;
  let failures = 0;
  let lastEventId;
  let stopped = true;
  let generation = 0;
  let status = 'stopped';
  const setStatus = value => { status = value; onState(value); };

  const schedule = (delay, reason) => {
    clearTimer(timer);
    setStatus(reason);
    timer = setTimer(() => { timer = undefined; void run(); }, Math.max(1_000, Math.min(delay, longest)));
  };
  const disconnect = () => { controller?.abort(); controller = undefined; };
  // A quiet window from the server: pause until it ends, or stay connected and pause when it begins.
  const quiet = (data, current) => {
    const until = data.until ? Date.parse(data.until) : NaN;
    if (data.quiet && Number.isFinite(until)) { disconnect(); generation = current + 1; schedule(until - now() + 5_000, 'quiet'); return true; }
    if (Number.isFinite(until)) { clearTimer(timer); timer = setTimer(() => { timer = undefined; disconnect(); void run(); }, Math.max(1_000, Math.min(until - now() + 1_000, longest))); }
    else { clearTimer(timer); timer = undefined; }
    return false;
  };

  async function run() {
    if (stopped) return;
    disconnect();
    const current = ++generation;
    controller = new AbortController();
    setStatus('connecting');
    let response;
    try { response = await connect({ lastEventId, signal: controller.signal }); }
    catch { if (current === generation && !stopped) retry(); return; }
    if (current !== generation || stopped) { response.body?.cancel?.().catch(() => {}); return; }
    if (response.status === 401 || response.status === 403) return schedule(signedOutDelay, 'signed-out');
    if (response.status === 404) return schedule(unsupportedDelay, 'unsupported');
    if (!response.ok || !response.body) return retry();
    setStatus('connected');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done || current !== generation) break;
        failures = 0;
        const parsed = parseEvents(buffer + decoder.decode(value, { stream: true }));
        buffer = parsed.rest;
        for (const event of parsed.events) {
          let data;
          try { data = JSON.parse(event.data); } catch { continue; }
          if (event.name === 'hello' || event.name === 'settings') { if (quiet(data, current)) return; }
          else if (event.name === 'notification') {
            if (event.id) lastEventId = event.id;
            try { show(data); } catch {}
          }
        }
      }
    } catch {}
    if (current === generation && !stopped) retry();
  }

  function retry() {
    const delay = retryDelays[Math.min(failures, retryDelays.length - 1)];
    failures++;
    schedule(delay, 'retrying');
  }

  return {
    start() { if (!stopped) return; stopped = false; void run(); },
    stop() { stopped = true; generation++; clearTimer(timer); timer = undefined; disconnect(); setStatus('stopped'); },
    // Reconnect now: after sign-in, waking from sleep or a settings change. A paused quiet window stays paused.
    refresh({ force = false } = {}) {
      if (stopped || (!force && (status === 'connected' || status === 'connecting' || status === 'quiet'))) return;
      failures = 0;
      clearTimer(timer); timer = undefined;
      void run();
    },
    get status() { return status; },
    get lastEventId() { return lastEventId; }
  };
}
