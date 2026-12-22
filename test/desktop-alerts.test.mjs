import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopAlerts, parseEvents } from '../desktop/alerts.mjs';

const block = (name, data, id) => (id ? 'id: ' + id + '\n' : '') + 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
function streamResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  let close;
  const body = new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); close = () => { try { controller.close(); } catch {} }; } });
  return { status, ok: status >= 200 && status < 300, body, close: () => close() };
}
function fakeTimers() {
  const timers = [];
  const clearTimer = timer => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); };
  return { timers, clearTimer, setTimer(run, delay) { const timer = { delay, run: () => { clearTimer(timer); run(); } }; timers.push(timer); return timer; } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 20));

test('server-sent event blocks are parsed across chunks, ignoring comments', () => {
  const first = parseEvents(': ping\n\n' + block('hello', { quiet: false, until: null }) + 'id: a1\nevent: notifi');
  assert.deepEqual(first.events, [{ name: 'hello', data: '{"quiet":false,"until":null}', id: undefined }]);
  const second = parseEvents(first.rest + 'cation\ndata: {"title":"New lead"}\r\n\r\n');
  assert.deepEqual(second.events, [{ name: 'notification', data: '{"title":"New lead"}', id: 'a1' }]);
  assert.equal(second.rest, '');
});

test('the desktop shows notifications, resumes after the last one and pauses for quiet hours', async () => {
  const shown = [];
  const requests = [];
  const timers = fakeTimers();
  const now = Date.parse('2026-12-11T10:00:00Z');
  const responses = [
    streamResponse([block('hello', { quiet: false, until: '2026-12-11T19:00:00.000Z' }), block('notification', { title: 'New lead: Fictional Buyer', page: 'leads' }, 'n-1')]),
    streamResponse([block('hello', { quiet: true, until: '2026-12-12T05:00:00.000Z' })]),
    streamResponse([], 401)
  ];
  const states = [];
  const alerts = desktopAlerts({ connect: async request => { requests.push(request); return responses.shift(); }, show: row => shown.push(row.title),
    now: () => now, ...timers, onState: state => states.push(state) });
  alerts.start();
  await tick();
  assert.deepEqual(shown, ['New lead: Fictional Buyer']);
  assert.equal(alerts.lastEventId, 'n-1');
  assert.equal(alerts.status, 'connected');
  // Connected outside quiet hours: a timer reconnects when they begin (19:00 UTC is 21:00 in South Africa).
  assert.equal(timers.timers.length, 1);
  assert.equal(timers.timers[0].delay, 9 * 3_600_000 + 1_000);

  timers.timers[0].run();
  await tick();
  assert.equal(requests[1].lastEventId, 'n-1', 'a reconnect asks for what it missed');
  assert.equal(alerts.status, 'quiet');
  assert.equal(timers.timers.at(-1).delay, 19 * 3_600_000 + 5_000, 'stays disconnected until quiet hours end');
  alerts.refresh();
  assert.equal(requests.length, 2, 'a plain refresh leaves quiet hours alone');

  alerts.refresh({ force: true });
  await tick();
  assert.equal(alerts.status, 'signed-out');
  assert.equal(timers.timers.at(-1).delay, 5 * 60_000);
  alerts.stop();
  assert.equal(alerts.status, 'stopped');
  assert.equal(timers.timers.length, 0);
});

test('a failed or ended stream retries with growing delays', async () => {
  const timers = fakeTimers();
  let calls = 0;
  const alerts = desktopAlerts({ connect: async () => { calls++; if (calls === 1) throw new Error('offline'); if (calls === 2) return streamResponse([], 503);
    const response = streamResponse([block('hello', { quiet: false, until: null })]); setTimeout(response.close, 5); return response; },
  show: () => {}, ...timers });
  alerts.start();
  await tick();
  assert.equal(alerts.status, 'retrying');
  assert.equal(timers.timers.at(-1).delay, 2_000);
  timers.timers.at(-1).run();
  await tick();
  assert.equal(timers.timers.at(-1).delay, 5_000);
  timers.timers.at(-1).run();
  await tick();
  await tick();
  assert.equal(alerts.status, 'retrying', 'an ended stream reconnects');
  assert.equal(timers.timers.at(-1).delay, 2_000, 'data from the server resets the backoff');
  alerts.stop();
});
