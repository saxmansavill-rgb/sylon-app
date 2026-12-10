import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorReporter, parseDsn, scrub, stackFrames } from '../src/error-reports.mjs';

// A stand-in for Sentry's envelope endpoint that records what it receives.
async function fakeSentry() {
  const envelopes = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => body += chunk);
    request.on('end', () => {
      const [header, ...rest] = body.trim().split('\n').map(line => JSON.parse(line));
      const items = [];
      for (let index = 0; index < rest.length; index += 2) items.push({ type: rest[index].type, payload: rest[index + 1] });
      envelopes.push({ url: request.url, auth: request.headers['x-sentry-auth'], header, items });
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { envelopes, dsn: `http://publickey@127.0.0.1:${server.address().port}/42`, close: () => new Promise(resolve => server.close(resolve)) };
}

async function launch(env) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-ops-'));
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_MODE: 'demo', SYLON_DATA_DIR: directory,
    SYLON_PUBLIC_ORIGIN: '', RENDER_EXTERNAL_URL: '', DATABASE_URL: '', SYLON_REQUIRE_DATABASE: '', SENTRY_DSN: '', SYLON_ENVIRONMENT: '', ...env } });
  let errors = '';
  child.stderr.on('data', chunk => errors += chunk);
  const lines = createInterface({ input: child.stdout });
  const started = new Promise(resolve => lines.on('line', line => { if (line.startsWith('Sylon Systems · http')) resolve(line.split(' · ')[1]); }));
  const exited = once(child, 'exit').then(([code]) => ({ code, errors }));
  return { child, directory, started, exited, async stop() { if (child.exitCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done; } await rm(directory, { recursive: true, force: true }); } };
}

test('scrub removes emails, ids, tokens and phone numbers', () => {
  const text = scrub('Failed for thandi@example.co.za on /api/workspaces/0b9f6c1e-2a7d-4c3b-9e1f-5a6b7c8d9e0f with session_abcdefghijklmnopqrstuvwxyz123456 and +27 82 555 1234');
  assert.equal(text, 'Failed for [email] on /api/workspaces/:id with [token] and [number]');
  assert.equal(scrub('word '.repeat(200)).length, 500);
});

test('parseDsn builds the envelope address and refuses bad values', () => {
  assert.deepEqual(parseDsn('https://abc123@o1.ingest.de.sentry.io/4508'), { dsn: 'https://abc123@o1.ingest.de.sentry.io/4508', key: 'abc123', envelope: 'https://o1.ingest.de.sentry.io/api/4508/envelope/' });
  assert.equal(parseDsn(''), null);
  assert.throws(() => parseDsn('http://abc@sentry.example.com/1'), /valid Sentry DSN/);
  assert.throws(() => parseDsn('https://sentry.example.com/1'), /valid Sentry DSN/);
  assert.throws(() => parseDsn('not a url'), /valid Sentry DSN/);
});

test('stack frames are relative to the app and listed oldest first', () => {
  const error = new Error('boom');
  const frames = stackFrames(error.stack);
  assert.equal(frames.at(-1).filename, 'test/operations.test.mjs');
  assert.ok(frames.at(-1).lineno > 0);
  assert.equal(stackFrames('TypeError: x\n    at render (https://sylon.example/app.js:10:5)\n    at https://sylon.example/inbox.js:3:1')[0].filename, 'inbox.js');
});

test('the reporter sends scrubbed events, skips repeats and caps the rate', async () => {
  const sent = [];
  let time = 1_000_000;
  const reports = errorReporter({ dsn: 'https://key@sentry.example.com/7', environment: 'staging', release: '2.5.0', now: () => time, perMinute: 2,
    fetch: async (url, options) => { sent.push({ url, options }); return { ok: true }; } });
  assert.equal(reports.enabled, true);
  const error = new TypeError('Could not save the listing for agent@example.test');
  assert.ok(reports.capture(error, { tags: { route: 'POST /api/workspaces/0b9f6c1e-2a7d-4c3b-9e1f-5a6b7c8d9e0f/listings' } }));
  assert.equal(reports.capture(error), null, 'the same error is not sent again within ten minutes');
  assert.ok(reports.capture(new Error('second')));
  assert.equal(reports.capture(new Error('third')), null, 'over the per-minute cap');
  time += 61_000;
  assert.ok(reports.capture(new Error('third')));
  await reports.flush();
  assert.equal(sent.length, 3);
  assert.equal(sent[0].url, 'https://sentry.example.com/api/7/envelope/');
  assert.match(sent[0].options.headers['X-Sentry-Auth'], /sentry_key=key/);
  const [header, item, event] = sent[0].options.body.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(header.event_id, event.event_id);
  assert.equal(item.type, 'event');
  assert.equal(event.environment, 'staging');
  assert.equal(event.release, 'sylon@2.5.0');
  assert.equal(event.exception.values[0].type, 'TypeError');
  assert.equal(event.exception.values[0].value, 'Could not save the listing for [email]');
  assert.equal(event.tags.route, 'POST /api/workspaces/:id/listings');
  assert.equal(event.exception.values[0].stacktrace.frames.at(-1).filename, 'test/operations.test.mjs');
  assert.doesNotMatch(sent[0].options.body, /agent@example/);
});

test('check-ins carry the monitor schedule', async () => {
  const sent = [];
  const reports = errorReporter({ dsn: 'https://key@sentry.example.com/7', environment: 'production', fetch: async (url, options) => { sent.push(options.body); return { ok: true }; } });
  const id = await reports.checkIn({ slug: 'nightly-backup', status: 'in_progress', schedule: '0 0 * * *', maxRuntime: 90, margin: 60 });
  await reports.checkIn({ slug: 'nightly-backup', status: 'ok', id, duration: 12.5 });
  const first = sent[0].trim().split('\n').map(line => JSON.parse(line));
  assert.equal(first[1].type, 'check_in');
  assert.equal(first[2].check_in_id, id);
  assert.deepEqual(first[2].monitor_config.schedule, { type: 'crontab', value: '0 0 * * *' });
  assert.equal(first[2].monitor_config.max_runtime, 90);
  assert.equal(first[2].monitor_config.checkin_margin, 60);
  const second = JSON.parse(sent[1].trim().split('\n')[2]);
  assert.equal(second.status, 'ok');
  assert.equal(second.duration, 12.5);
  assert.equal(second.environment, 'production');
});

test('without SENTRY_DSN nothing is sent', async () => {
  let calls = 0;
  const reports = errorReporter({ dsn: '', fetch: async () => { calls++; return { ok: true }; } });
  assert.equal(reports.enabled, false);
  assert.equal(reports.capture(new Error('x')), null);
  await reports.checkIn({ slug: 'nightly-backup', status: 'ok' });
  assert.equal(calls, 0);
});

test('/health answers and browser errors reach monitoring through the server', { timeout: 20000 }, async () => {
  const sentry = await fakeSentry();
  const server = await launch({ SENTRY_DSN: sentry.dsn, SYLON_ENVIRONMENT: 'staging' });
  try {
    const address = await Promise.race([server.started, server.exited.then(({ code, errors }) => { throw new Error(`exited ${code}: ${errors}`); })]);
    const health = await fetch(address + '/health');
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.environment, 'staging');
    assert.match(body.version, /^\d+\.\d+\.\d+$/);
    const page = await (await fetch(address + '/', { headers: { Accept: 'text/html' } })).text();
    assert.match(page, /<script src="\/error-reports.js"><\/script>/);
    assert.equal((await fetch(address + '/error-reports.js')).status, 200);
    const reported = await fetch(address + '/api/client-errors', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'error', type: 'TypeError', message: 'listing.price is undefined for 0821234567', stack: 'TypeError: x\n    at render (' + address + '/app.js:10:5)', page: '/#listings' }) });
    assert.equal(reported.status, 204);
    for (let wait = 0; wait < 50 && !sentry.envelopes.length; wait++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(sentry.envelopes.length, 1);
    const [{ url, items }] = sentry.envelopes;
    assert.equal(url, '/api/42/envelope/');
    assert.equal(items[0].payload.tags.source, 'app');
    assert.equal(items[0].payload.tags.page, '/#listings');
    assert.equal(items[0].payload.exception.values[0].value, 'listing.price is undefined for [number]');
    assert.equal(items[0].payload.exception.values[0].stacktrace.frames[0].filename, 'app.js');
  } finally {
    await server.stop();
    await sentry.close();
  }
});

test('a failed start is reported before the process exits', { timeout: 20000 }, async () => {
  const sentry = await fakeSentry();
  const server = await launch({ SENTRY_DSN: sentry.dsn, SYLON_REQUIRE_DATABASE: '1', SYLON_MODE: 'pilot' });
  try {
    const { code } = await server.exited;
    assert.equal(code, 1);
    assert.equal(sentry.envelopes.length, 1);
    const event = sentry.envelopes[0].items[0].payload;
    assert.equal(event.level, 'fatal');
    assert.match(event.exception.values[0].value, /Configure pilot mode and DATABASE_URL/);
  } finally {
    await server.stop();
    await sentry.close();
  }
});
