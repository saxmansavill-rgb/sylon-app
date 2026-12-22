import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { openStore } from '../src/store.mjs';
import { changeEvents, createNotifier, dueEvents, notificationSettings, quietState, saveNotificationSettings } from '../src/notifications.mjs';

const roster = {
  members: [{ id: 'owner', name: 'Olivia Owner', role: 'owner' }, { id: 'amara', name: 'Amara', role: 'agent' }, { id: 'noah', name: 'Noah', role: 'agent' }],
  teams: [{ id: 'sales', memberIds: ['amara', 'noah'] }]
};
// 12:00 in South Africa, outside the default quiet hours (21:00–07:00).
const noon = new Date('2026-12-11T10:00:00Z');
const lead = (fields = {}) => ({ id: 'lead-1', kind: 'enquiry', status: 'open', name: 'Fictional Buyer', type: 'Buyer', source: 'Website form',
  ownerId: '', pool: null, receivedAt: '2026-12-11T09:50:00Z', responseDueAt: '2026-12-11T10:08:00Z', history: [{ action: 'received', actorId: null }], ...fields });
const thread = (fields = {}) => ({ id: 'thread-1', contact: 'Fictional Seller', messages: [], inbox: {}, ...fields });
const kinds = events => events.map(row => row.type + ':' + row.memberId);

test('saved changes notify assigned agents, team pools, escalations and WhatsApp handoffs', () => {
  const before = { leads: [lead()], whatsappThreads: [thread()] };
  const assigned = changeEvents(before, { ...before, leads: [lead({ ownerId: 'amara' })] }, roster);
  assert.deepEqual(kinds(assigned), ['leadAssigned:amara']);
  assert.equal(assigned[0].title, 'New lead: Fictional Buyer');
  assert.equal(assigned[0].page, 'leads');
  assert.equal(assigned[0].recordId, 'lead-1');

  const claimed = lead({ ownerId: 'amara', history: [{ action: 'claimed', actorId: 'amara' }] });
  assert.deepEqual(changeEvents(before, { ...before, leads: [claimed] }, roster), [], 'claiming your own lead is not news');
  const removed = lead({ ownerId: 'someone-who-left' });
  assert.deepEqual(changeEvents(before, { ...before, leads: [removed] }, roster), []);
  const worked = lead({ ownerId: 'amara', status: 'worked' });
  assert.deepEqual(changeEvents(before, { ...before, leads: [worked] }, roster), []);

  const pooled = lead({ pool: { teamId: 'sales', claimUntil: '2026-12-11T10:10:00Z', minutes: 10 } });
  assert.deepEqual(kinds(changeEvents(before, { ...before, leads: [pooled] }, roster)), ['leadAssigned:amara', 'leadAssigned:noah']);

  const owned = { ...before, leads: [lead({ ownerId: 'amara' })] };
  const escalated = changeEvents(owned, { ...owned, leads: [lead({ ownerId: 'amara', escalatedAt: '2026-12-11T10:20:00Z' })] }, roster);
  assert.deepEqual(kinds(escalated), ['leadEscalated:amara', 'leadEscalated:owner']);
  assert.equal(escalated[0].urgent, true);
  assert.match(escalated[1].body, /Assigned to Amara/);

  const handoff = { status: 'waiting', messageId: 'message-1', title: 'Review document or signature request', urgent: true };
  const unassigned = changeEvents(before, { ...before, whatsappThreads: [thread({ handoff })] }, roster);
  assert.deepEqual(kinds(unassigned), ['whatsappHandoff:owner'], 'an unassigned conversation goes to managers');
  assert.equal(unassigned[0].title, 'Urgent WhatsApp: Fictional Seller');
  assert.equal(unassigned[0].page, 'inbox');
  const mine = changeEvents(before, { ...before, whatsappThreads: [thread({ handoff, inbox: { ownerId: 'noah', teamId: 'sales' } })] }, roster);
  assert.deepEqual(kinds(mine), ['whatsappHandoff:noah']);
  const team = changeEvents(before, { ...before, whatsappThreads: [thread({ handoff, inbox: { teamId: 'sales' } })] }, roster);
  assert.deepEqual(kinds(team), ['whatsappHandoff:amara', 'whatsappHandoff:noah']);
  const waiting = { ...before, whatsappThreads: [thread({ handoff })] };
  assert.deepEqual(changeEvents(waiting, { ...waiting, whatsappThreads: [thread({ handoff: { ...handoff } })] }, roster), [], 'the same handoff only once');
  assert.deepEqual(changeEvents(before, { ...before, whatsappThreads: [thread({ handoff: { ...handoff, manual: true } })] }, roster), []);
});

test('reminders come due for lead deadlines, appointments in 30 minutes and tasks due today', () => {
  const state = {
    leads: [lead({ ownerId: 'amara' }), lead({ id: 'lead-2', ownerId: 'amara', responseDueAt: '2026-12-11T11:00:00Z' })],
    calendar: [
      { id: 'viewing-1', title: 'Fictional viewing', kind: 'Viewing', status: 'Scheduled', date: '2026-12-11', time: '12:25', ownerId: 'noah' },
      { id: 'viewing-2', title: 'Later viewing', kind: 'Viewing', status: 'Scheduled', date: '2026-12-11', time: '13:00', ownerId: 'noah' },
      { id: 'viewing-3', title: 'Cancelled viewing', kind: 'Viewing', status: 'Cancelled', date: '2026-12-11', time: '12:20', ownerId: 'noah' },
      { id: 'viewing-4', title: 'Shared viewing', kind: 'Follow-up', status: 'Scheduled', date: '2026-12-11', time: '12:10', ownerId: '' }
    ],
    tasks: [
      { id: 'task-1', title: 'Call the fictional seller', due: '2026-12-11', ownerId: 'amara', priority: 'Urgent' },
      { id: 'task-2', title: 'Done already', due: '2026-12-11', ownerId: 'amara', completedAt: '2026-12-11T08:00:00Z' },
      { id: 'task-3', title: 'Tomorrow', due: '2026-12-12', ownerId: 'amara' }
    ]
  };
  const events = dueEvents(state, roster, noon);
  assert.deepEqual(kinds(events), ['leadDeadline:amara', 'appointmentSoon:noah', 'appointmentSoon:owner', 'taskDue:amara']);
  assert.equal(events[0].recordId, 'lead-1');
  assert.match(events[0].body, /due at 12:08/);
  assert.equal(events[1].title, 'Viewing at 12:25: Fictional viewing');
  assert.equal(events[1].body, 'Starts in 25 minutes.');
  assert.equal(events[3].urgent, true);
  assert.equal(events[3].page, 'tasks');
  // Before 08:00 in South Africa, tasks wait; an escalated lead no longer gets a deadline reminder.
  const early = new Date('2026-12-11T05:30:00Z');
  assert.deepEqual(kinds(dueEvents({ ...state, calendar: [] }, roster, early)), []);
  assert.deepEqual(kinds(dueEvents({ leads: [lead({ ownerId: 'amara', escalatedAt: '2026-12-11T10:00:00Z' })] }, roster, noon)), []);
});

test('notification settings validate events and quiet hours in South Africa time', () => {
  const state = { notificationSettings: {} };
  const defaults = notificationSettings(state, 'amara');
  assert.equal(Object.values(defaults.events).every(Boolean), true);
  assert.deepEqual(defaults.quiet, { enabled: true, start: '21:00', end: '07:00' });
  assert.equal(defaults.timeZone, 'Africa/Johannesburg');
  assert.deepEqual(quietState(defaults, noon), { quiet: false, until: '2026-12-11T19:00:00.000Z' });
  assert.deepEqual(quietState(defaults, new Date('2026-12-11T20:00:00Z')), { quiet: true, until: '2026-12-12T05:00:00.000Z' });
  assert.deepEqual(quietState(defaults, new Date('2026-12-11T03:00:00Z')), { quiet: true, until: '2026-12-11T05:00:00.000Z' });
  const daytime = { ...defaults, quiet: { enabled: true, start: '12:00', end: '14:00' } };
  assert.equal(quietState(daytime, noon).quiet, true);
  assert.deepEqual(quietState({ ...defaults, quiet: { ...defaults.quiet, enabled: false } }, noon), { quiet: false, until: null });

  const saved = saveNotificationSettings(state, 'amara', { events: { taskDue: false }, quiet: { enabled: false, start: '22:00', end: '06:00' } });
  assert.equal(saved.events.taskDue, false);
  assert.equal(saved.events.leadAssigned, true);
  assert.deepEqual(saved.quiet, { enabled: false, start: '22:00', end: '06:00' });
  for (const data of [null, { events: { unknown: true } }, { events: { taskDue: 'no' } }, { quiet: { enabled: true, start: '25:00', end: '06:00' } },
    { quiet: { enabled: true, start: '06:00', end: '06:00' } }]) {
    assert.throws(() => saveNotificationSettings(state, 'amara', data), { status: 400 });
  }
  assert.throws(() => saveNotificationSettings(state, '', {}), { status: 403 });
});

function fakeResponse() {
  const listeners = {};
  return { text: '', status: 0, writableEnded: false,
    writeHead(status) { this.status = status; }, write(chunk) { this.text += chunk; }, end() { this.writableEnded = true; listeners.close?.(); },
    on(name, listener) { listeners[name] = listener; },
    events(name) { return this.text.split('\n\n').filter(block => block.includes('event: ' + name)).map(block => JSON.parse(block.split('data: ')[1])); } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 300));

test('notify keeps one row per event, honours settings and quiet hours, and replays missed events', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-notify-'));
  let clock = noon;
  try {
    const store = await openStore(directory, { demo: false });
    const notifier = createNotifier({ roster: () => roster, now: () => clock });
    notifier.attach('workspace-1', store);
    const amara = fakeResponse();
    const owner = fakeResponse();
    notifier.open({ workspaceId: 'workspace-1', memberId: 'amara', response: amara, client: 'desktop' });
    notifier.open({ workspaceId: 'workspace-1', memberId: 'owner', response: owner });
    assert.equal(amara.status, 200);
    assert.deepEqual(amara.events('hello'), [{ quiet: false, until: '2026-12-11T19:00:00.000Z' }]);
    assert.equal(notifier.desktopApps('workspace-1', 'amara'), 1);
    assert.equal(notifier.desktopApps('workspace-1', 'owner'), 0);

    await store.update(state => { state.leads = [lead({ ownerId: 'amara' })]; });
    await settle();
    assert.deepEqual(amara.events('notification').map(row => row.title), ['New lead: Fictional Buyer']);
    assert.deepEqual(owner.events('notification'), [], 'only the assigned agent hears about the lead');
    assert.equal(amara.events('notification')[0].memberId, undefined, 'stream rows carry no member or dedupe key');
    assert.equal(owner.events('change').length > 0, true, 'open pages hear that leads changed');
    assert.equal(['alerts', 'leads'].every(topic => owner.events('change')[0].topics.includes(topic)), true);

    // The reminder scan repeats; each reminder is sent once.
    await notifier.scan();
    await notifier.scan();
    assert.deepEqual(amara.events('notification').map(row => row.type), ['leadAssigned', 'leadDeadline']);
    assert.equal(store.snapshot().notifications.length, 2);

    // An event type the agent turned off is not sent; quiet hours keep it out of the stream and the replay.
    await store.update(state => { saveNotificationSettings(state, 'amara', { events: { taskDue: false } }); });
    await store.update(state => { state.tasks = [{ id: 'task-1', title: 'Fictional call', due: '2026-12-11', ownerId: 'amara' }]; });
    await notifier.scan();
    assert.equal(amara.events('notification').length, 2);
    await settle();
    assert.equal(amara.events('settings').length, 1, 'the desktop hears when its quiet hours change');
    await store.update(state => { saveNotificationSettings(state, 'amara', { quiet: { enabled: true, start: '11:00', end: '13:00' } }); });
    await store.update(state => { state.leads = [...state.leads, lead({ id: 'lead-2', name: 'Quiet Buyer', ownerId: 'amara' })]; });
    await settle();
    assert.equal(amara.events('notification').length, 2);
    assert.equal(store.snapshot().notifications.at(-1).quiet, true);

    // A test notification ignores settings and quiet hours.
    const [sample] = await notifier.notify('workspace-1', [{ memberId: 'amara', type: 'test', key: 'test:1', title: 'Test', body: 'Hello', page: 'settings' }]);
    assert.equal(sample.title, 'Test');
    assert.equal(amara.events('notification').at(-1).title, 'Test');

    // A reconnecting app gets what it missed in the last 15 minutes, never quiet rows or other members' rows.
    const firstId = amara.text.match(/id: ([\w-]+)\nevent: notification/)[1];
    const again = fakeResponse();
    notifier.open({ workspaceId: 'workspace-1', memberId: 'amara', response: again, lastEventId: firstId });
    assert.deepEqual(again.events('notification').map(row => row.type), ['leadDeadline', 'test']);
    clock = new Date(noon.valueOf() + 16 * 60_000);
    const late = fakeResponse();
    notifier.open({ workspaceId: 'workspace-1', memberId: 'amara', response: late, lastEventId: firstId });
    assert.deepEqual(late.events('notification'), []);
    const fresh = fakeResponse();
    notifier.open({ workspaceId: 'workspace-1', memberId: 'amara', response: fresh });
    assert.deepEqual(fresh.events('notification'), [], 'a new connection starts without old notifications');

    notifier.closeAll();
    assert.equal(amara.writableEnded, true);
    assert.equal(notifier.streamCount(), 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function launch(directory, env) {
  const server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const output = createInterface({ input: server.stdout });
  const address = await Promise.race([
    once(output, 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  return { address, async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; } };
}

async function nextEvent(reader, name, timeout) {
  const decoder = new TextDecoder();
  const deadline = Date.now() + timeout;
  reader.buffer ??= '';
  while (Date.now() < deadline) {
    const blocks = reader.buffer.split('\n\n');
    reader.buffer = blocks.pop();
    for (const [index, block] of blocks.entries()) {
      if (block.includes('event: ' + name + '\n')) { reader.buffer = blocks.slice(index + 1).join('\n\n') + (blocks.length > index + 1 ? '\n\n' : '') + reader.buffer; return JSON.parse(block.split('data: ')[1]); }
    }
    const { value, done } = await Promise.race([reader.read(), new Promise(resolve => setTimeout(() => resolve({ value: undefined }), deadline - Date.now()))]);
    if (done) break;
    if (value) reader.buffer += decoder.decode(value, { stream: true });
  }
  throw new Error('No ' + name + ' event within ' + timeout + ' ms.');
}

test('an agent with an open event stream hears about an assigned lead within 10 seconds', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-notify-http-'));
  const operator = randomUUID() + randomUUID();
  const server = await launch(directory, { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' });
  const call = (path, method = 'GET', body, headers = {}) => fetch(server.address + '/api/' + path, { method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, account, code = 200) => {
    const response = await call(path, method, body, account?.headers);
    assert.equal(response.status, code, await response.clone().text());
    return response.json();
  };
  const accept = async (token, name) => {
    const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
    const { account, workspace } = await response.json();
    return { id: account.id, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  let stream;
  try {
    assert.equal((await call('events')).status, 401);
    const invitation = await api('pilot/invites', 'POST', { email: 'notify-owner@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201);
    const owner = await accept(invitation.token, 'Fictional Owner');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Notify Agency' }, owner, 201);
    owner.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: owner.headers.Cookie } })).workspace.id;
    const agent = await accept((await api('agency/invites', 'POST', { email: 'notify-agent@example.test' }, owner, 201)).token, 'Fictional Agent');
    assert.equal((await api('server', 'GET')).features.notifications, true);

    const settings = await api('notifications/settings', 'GET', undefined, agent);
    assert.equal(settings.types.length, 9, 'eight built in, and matching buyers');
    assert.equal(settings.desktopApps, 0);
    await api('notifications/settings', 'POST', { quiet: { enabled: true, start: '25:00', end: '01:00' } }, agent, 400);
    const saved = await api('notifications/settings', 'POST', { quiet: { enabled: false, start: '21:00', end: '07:00' } }, agent);
    assert.equal(saved.quiet.enabled, false);
    await api('leads/settings', 'POST', { action: 'save-source', id: 'manual', label: 'Manual enquiry', responseMinutes: 30,
      fallback: { mode: 'agent', agentId: agent.id }, rules: [] }, owner);

    const response = await fetch(server.address + '/api/events?client=desktop', { headers: { Cookie: agent.headers.Cookie, Accept: 'text/event-stream' } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    stream = response.body.getReader();
    assert.deepEqual(await nextEvent(stream, 'hello', 5000), { quiet: false, until: null });
    assert.equal((await api('notifications/settings', 'GET', undefined, agent)).desktopApps, 1);

    const started = Date.now();
    const created = await api('leads', 'POST', { externalId: 'notify-1', name: 'Fictional Notified Buyer', type: 'Buyer' }, owner, 201);
    const notice = await nextEvent(stream, 'notification', 10_000);
    assert.equal(Date.now() - started < 10_000, true);
    assert.deepEqual({ type: notice.type, title: notice.title, page: notice.page, recordId: notice.recordId },
      { type: 'leadAssigned', title: 'New lead: Fictional Notified Buyer', page: 'leads', recordId: created.id });

    // A manager books a viewing for the agent (F7): the agent hears about it. Booking for yourself does not notify.
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const booked = await api('calendar', 'POST', { title: 'Fictional viewing', date: day, time: '10:00', duration: 30, kind: 'Viewing',
      status: 'Scheduled', ownerId: agent.id }, owner, 201);
    const bookedNotice = await nextEvent(stream, 'notification', 10_000);
    assert.deepEqual({ type: bookedNotice.type, title: bookedNotice.title, page: bookedNotice.page, recordId: bookedNotice.recordId },
      { type: 'appointmentBooked', title: 'Viewing booked for you: Fictional viewing', page: 'calendar', recordId: booked.record.id });
    assert.match(bookedNotice.body, /10:00 · Booked by Fictional Owner$/);
    await api('calendar', 'POST', { title: 'Fictional own viewing', date: day, time: '11:00', duration: 30, kind: 'Viewing', status: 'Scheduled' }, agent, 201);

    const sent = await api('notifications/test', 'POST', {}, agent);
    assert.deepEqual(sent, { sent: true, desktopApps: 1 });
    assert.equal((await nextEvent(stream, 'notification', 5000)).title, 'Sylon notifications are on');
  } finally {
    await stream?.cancel().catch(() => {});
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('more than 500 reminders due at once are each sent once, and old rows shrink instead of vanishing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-notify-many-'));
  let clock = noon;
  try {
    const store = await openStore(directory, { demo: false });
    const notifier = createNotifier({ roster: () => roster, now: () => clock });
    notifier.attach('workspace-1', store);
    const amara = fakeResponse();
    notifier.open({ workspaceId: 'workspace-1', memberId: 'amara', response: amara, client: 'desktop' });
    await store.update(state => {
      state.tasks = Array.from({ length: 620 }, (_, index) => ({ id: 'task-' + index, title: 'Fictional task ' + index, ownerId: 'amara', due: '2026-12-11', priority: 'Normal' }));
    });
    await notifier.scan();
    assert.equal(amara.events('notification').length, 620);
    for (let round = 0; round < 3; round++) { clock = new Date(clock.valueOf() + 20_000); await notifier.scan(); }
    assert.equal(amara.events('notification').length, 620, 'later scans send nothing again');
    const rows = store.snapshot().notifications;
    assert.equal(rows.length, 620);
    assert.equal(rows.filter(row => row.title).length, 500);
    // Two days later the rows go.
    await store.update(state => { state.tasks = []; });
    clock = new Date(clock.valueOf() + 49 * 3_600_000);
    await notifier.notify('workspace-1', [{ key: 'test:1', type: 'test', memberId: 'amara', title: 'Test', body: '' }]);
    assert.equal(store.snapshot().notifications.length, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
