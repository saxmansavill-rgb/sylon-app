import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Error monitoring through Sentry's envelope API, without the Sentry SDK. Enabled only when SENTRY_DSN is set
// (hosted pilot). Reports carry the error type, a scrubbed message and stack frames, never request bodies, headers,
// cookies, records or chat text. Browser errors reach Sentry through this server (POST /api/client-errors), so the
// page's content security policy needs no new origin and the DSN never reaches the browser.

const appRoot = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/');
const replacements = [
  [/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi, '[email]'],
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id'],
  [/[A-Za-z0-9_-]{32,}/g, '[token]'],
  [/\+?\d[\d\s()-]{6,}\d/g, '[number]']
];
export function scrub(value, max = 500) {
  let text = String(value ?? '');
  for (const [pattern, replacement] of replacements) text = text.replace(pattern, replacement);
  return text.slice(0, max);
}

export function parseDsn(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { throw new Error('SENTRY_DSN is not a valid Sentry DSN.'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const project = url.pathname.match(/^(.*)\/(\d+)$/);
  if (!url.username || !project || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
    throw new Error('SENTRY_DSN is not a valid Sentry DSN.');
  }
  return { dsn: value, key: url.username, envelope: `${url.origin}${project[1]}/api/${project[2]}/envelope/` };
}

const frameLine = [/^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/, /^\s*(.*?)@(.+?):(\d+):(\d+)$/];
function relativeFile(file) {
  let name = file;
  // Stack frames from ES modules are file URLs, so a folder such as "Sylon Systems" arrives as Sylon%20Systems.
  if (/^file:\/\//.test(name)) { name = name.slice(7); try { name = decodeURIComponent(name); } catch {} }
  name = name.replaceAll('\\', '/');
  if (/^https?:\/\//.test(name)) { try { name = new URL(name).pathname.slice(1); } catch { name = '[page]'; } }
  const root = name.indexOf(appRoot.replace(/^\/?([A-Za-z]:)/, '$1'));
  if (root >= 0) name = name.slice(root + appRoot.length);
  return scrub(name.replace(/^\/?[A-Za-z]:\//, '/'), 200);
}
export function stackFrames(stack) {
  const frames = [];
  for (const line of String(stack ?? '').split('\n').slice(0, 60)) {
    const match = frameLine.map(pattern => line.match(pattern)).find(Boolean);
    if (!match) continue;
    const filename = relativeFile(match[2]);
    frames.push({ function: scrub(match[1] || '?', 120), filename, lineno: Number(match[3]), colno: Number(match[4]),
      in_app: !filename.includes('node_modules') && !filename.startsWith('node:') });
  }
  return frames.slice(0, 50).reverse();
}

export function errorReporter({ dsn = process.env.SENTRY_DSN, environment = process.env.SYLON_ENVIRONMENT, release,
  fetch: send = globalThis.fetch, now = Date.now, perMinute = 30 } = {}) {
  const target = parseDsn(dsn?.trim());
  const pending = new Set();
  const recent = new Map();
  let window = 0, sentInWindow = 0, warned = false;
  const base = () => ({ environment: environment || 'production', ...(release ? { release: 'sylon@' + release } : {}) });

  function post(items, eventId) {
    if (!target) return Promise.resolve(false);
    const header = { ...(eventId ? { event_id: eventId } : {}), sent_at: new Date(now()).toISOString(), dsn: target.dsn };
    const body = [JSON.stringify(header), ...items.flatMap(item => [JSON.stringify({ type: item.type }), JSON.stringify(item.payload)])].join('\n') + '\n';
    const request = send(target.envelope, { method: 'POST', body, signal: AbortSignal.timeout(5000), headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${target.key}, sentry_client=sylon/${release ?? '0'}` } })
      .then(response => { if (!response.ok) throw new Error('status ' + response.status); return true; })
      .catch(() => { if (!warned) { warned = true; console.error('An error report could not be sent to monitoring.'); } return false; })
      .finally(() => pending.delete(request));
    pending.add(request);
    return request;
  }

  function allowed(key) {
    const time = now();
    if (time - window >= 60_000) { window = time; sentInWindow = 0; }
    if ((recent.get(key) ?? -Infinity) > time - 600_000 || sentInWindow >= perMinute) return false;
    if (recent.size >= 500) recent.delete(recent.keys().next().value);
    recent.set(key, time); sentInWindow++;
    return true;
  }

  return {
    enabled: Boolean(target),
    // error: an Error, or {type, message, stack} from the browser. source: 'server' | 'app' | 'backup'.
    capture(error, { source = 'server', level = 'error', tags = {} } = {}) {
      if (!target || !error) return null;
      const type = scrub(error.name || error.type || 'Error', 100);
      const message = scrub(error.message ?? error, 500);
      const frames = stackFrames(error.stack);
      if (!allowed([source, type, message, frames.at(-1)?.filename, frames.at(-1)?.lineno].join('|'))) return null;
      const id = randomUUID().replaceAll('-', '');
      const cleanTags = Object.fromEntries(Object.entries(tags).filter(([, value]) => value).map(([name, value]) => [name, scrub(value, 200)]));
      post([{ type: 'event', payload: { event_id: id, timestamp: now() / 1000, platform: source === 'app' ? 'javascript' : 'node',
        level, logger: 'sylon.' + source, ...base(), tags: { source, ...cleanTags },
        contexts: source === 'app' ? {} : { runtime: { name: 'node', version: process.versions.node } },
        exception: { values: [{ type, value: message, ...(frames.length ? { stacktrace: { frames } } : {}) }] } } }], id);
      return id;
    },
    // Sentry Crons: a missed or failed nightly job raises an alert. The monitor is created by the first check-in.
    checkIn({ slug, status, id = randomUUID().replaceAll('-', ''), duration, schedule, maxRuntime = 60, margin = 30 }) {
      if (!target) return Promise.resolve(id);
      return post([{ type: 'check_in', payload: { check_in_id: id, monitor_slug: slug, status, ...base(),
        ...(duration === undefined ? {} : { duration }),
        ...(schedule ? { monitor_config: { schedule: { type: 'crontab', value: schedule }, checkin_margin: margin,
          max_runtime: maxRuntime, timezone: 'UTC', failure_issue_threshold: 1, recovery_threshold: 1 } } : {}) } }]).then(() => id);
    },
    async flush(timeout = 2000) {
      let timer;
      await Promise.race([Promise.allSettled([...pending]), new Promise(resolve => { timer = setTimeout(resolve, timeout); })]);
      clearTimeout(timer);
    }
  };
}

// Reports a crash (including a failed start) before the process exits as it would have without monitoring.
export function reportCrashes(reports) {
  if (!reports.enabled) return;
  process.on('uncaughtException', error => {
    console.error(error);
    reports.capture(error, { source: 'server', level: 'fatal' });
    void reports.flush(2000).finally(() => process.exit(1));
  });
}
