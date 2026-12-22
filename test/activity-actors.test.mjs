import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { openAccounts } from '../src/accounts.mjs';
import { activityAgents, activityCsv, actorName, countPeriod, dailyAgentCounts, historyQuery, recordActivity } from '../src/history.mjs';
import { localDay } from '../src/overview.mjs';
import { readStored } from './stored-state.mjs';

const names = new Map([['amara', 'Amara'], ['noah', 'Noah']]);

test('new activity names its member, Sylon or the system; older entries keep their label', () => {
  const workspace = { activity: [
    { id: 'old-agent', type: 'resolved', source: 'whatsapp', recordId: 'chat', actor: 'agent', createdAt: '2026-12-09T08:00:00Z' },
    { id: 'old-sylon', type: 'reply_sent', source: 'whatsapp', recordId: 'chat', actor: 'sylon', createdAt: '2026-12-09T08:01:00Z' }
  ] };
  const member = recordActivity(workspace, { type: 'resolved', source: 'whatsapp', recordId: 'chat', actor: 'agent', actorId: 'amara' });
  assert.equal(member.actorKind, 'member');
  assert.equal(member.actorId, 'amara');
  const sylon = recordActivity(workspace, { type: 'reply_sent', source: 'whatsapp', recordId: 'chat', actor: 'sylon', actorId: 'amara' });
  assert.equal(sylon.actorKind, 'sylon');
  assert.equal(Object.hasOwn(sylon, 'actorId'), false, 'Sylon is never recorded as a member');
  const unknown = recordActivity(workspace, { type: 'reply_failed', source: 'whatsapp', recordId: 'chat', actor: 'agent' });
  assert.equal(unknown.actorKind, 'system');
  const logged = recordActivity(workspace, { type: 'conversation_logged', source: 'conversations', recordId: 'note', actor: 'agent', actorId: 'noah', channel: 'Phone' });
  assert.equal(logged.channel, 'Phone');
  assert.equal(Object.hasOwn(workspace.activity[0], 'actorKind'), false, 'older entries are not rewritten');

  assert.deepEqual([member, sylon, unknown, logged, ...workspace.activity.slice(0, 2)].map(event => actorName(event, names)),
    ['Amara', 'Sylon', 'Agent', 'Noah', 'Agent', 'Sylon']);
  assert.equal(actorName({ actorKind: 'system' }, names), 'System');
  assert.equal(actorName({ actorKind: 'member', actorId: 'gone' }, names), 'Former member');
  assert.deepEqual(activityAgents(new Map([['noah', 'Noah'], ['amara', 'Amara']])).map(row => row.id), ['amara', 'noah', 'sylon']);
});

test('the activity history filters by agent and the CSV names each actor', () => {
  const workspace = { activity: [] };
  const add = (type, actor, actorId, createdAt) => recordActivity(workspace, { type, source: 'whatsapp', recordId: 'chat', contact: 'Fictional Buyer', actor, actorId, createdAt });
  add('takeover', 'agent', 'amara', '2026-12-10T08:00:00Z');
  add('reply_sent', 'agent', 'noah', '2026-12-10T08:05:00Z');
  add('reply_sent', 'sylon', undefined, '2026-12-10T08:10:00Z');
  workspace.activity.push({ id: 'old', type: 'reply_sent', source: 'whatsapp', recordId: 'chat', actor: 'sylon', createdAt: '2026-12-10T07:00:00Z' });
  const ids = query => historyQuery(workspace, new URLSearchParams(query)).rows.map(event => event.type + ':' + (event.actorId ?? event.actor));
  assert.deepEqual(ids('agent=amara'), ['takeover:amara']);
  assert.deepEqual(ids('agent=noah&type=reply_sent'), ['reply_sent:noah']);
  assert.deepEqual(ids('agent=sylon'), ['reply_sent:sylon', 'reply_sent:sylon'], 'Sylon includes its replies saved before F4');
  assert.deepEqual(ids('agent=someone-else'), []);
  assert.throws(() => historyQuery(workspace, new URLSearchParams('agent=../amara')), { status: 400 });

  const csv = activityCsv(historyQuery(workspace, new URLSearchParams()).rows, names).trim().split('\r\n');
  assert.equal(csv[0], '"timestamp_utc","event","source","actor","conversation_id","actor_name"');
  assert.deepEqual(csv.slice(1).map(line => line.split(',').at(-1)), ['"Sylon"', '"Noah"', '"Amara"', '"Sylon"']);
});

test('daily counts per agent follow South Africa days and count only their own work', () => {
  const workspace = { activity: [] };
  const add = (type, actorId, createdAt, actor = 'agent') => recordActivity(workspace, { type, source: 'tasks', recordId: randomUUID(), actor, actorId, createdAt });
  add('reply_sent', 'amara', '2026-12-10T21:30:00Z'); // 23:30 on 10 December in Johannesburg
  add('reply_sent', 'amara', '2026-12-10T22:30:00Z'); // 00:30 on 11 December
  add('conversation_logged', 'amara', '2026-12-11T07:00:00Z');
  add('task_completed', 'amara', '2026-12-11T08:00:00Z');
  add('viewing_completed', 'noah', '2026-12-11T09:00:00Z');
  add('takeover', 'noah', '2026-12-11T09:05:00Z'); // not one of the counted kinds of work
  add('reply_sent', undefined, '2026-12-11T09:10:00Z', 'sylon'); // Sylon's replies are not an agent's work
  add('task_completed', 'noah', '2026-12-04T09:00:00Z'); // outside the period

  const period = countPeriod(new URLSearchParams(), '2026-12-11');
  assert.deepEqual(period, { from: '2026-12-05', to: '2026-12-11' });
  assert.deepEqual(countPeriod(new URLSearchParams('from=2026-12-01&to=2026-12-03'), '2026-12-11'), { from: '2026-12-01', to: '2026-12-03' });
  const rows = dailyAgentCounts(workspace.activity, { ...period, names });
  assert.deepEqual(rows, [
    { day: '2026-12-11', actorId: 'amara', name: 'Amara', messagesSent: 1, notesAndCalls: 1, tasksDone: 1, viewingsDone: 0 },
    { day: '2026-12-11', actorId: 'noah', name: 'Noah', messagesSent: 0, notesAndCalls: 0, tasksDone: 0, viewingsDone: 1 },
    { day: '2026-12-10', actorId: 'amara', name: 'Amara', messagesSent: 1, notesAndCalls: 0, tasksDone: 0, viewingsDone: 0 }
  ]);
});

test('last active is saved per member at most once a minute', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-last-active-'));
  try {
    await writeFile(join(directory, 'accounts.json'), JSON.stringify({
      accounts: [{ id: 'amara', name: 'Amara', email: 'amara@example.test', workspaceId: 'amara-personal' },
        { id: 'solo', name: 'Solo', email: 'solo@example.test', workspaceId: 'solo-personal' }],
      invites: [], sessions: [],
      agencies: [{ id: 'agency', name: 'Fictional Agency', members: [{ accountId: 'amara', role: 'agent' }], teams: [] }]
    }));
    const accounts = await openAccounts(directory, { adminToken: randomUUID() + randomUUID(), secure: false });
    const saved = () => readStored(directory, 'accounts');
    const amara = { account: { id: 'amara' }, workspace: { id: 'agency' } };
    const start = Date.parse('2026-12-11T10:00:00Z');
    assert.equal(await accounts.touch(amara, start), true);
    assert.equal((await saved()).agencies[0].members[0].lastActiveAt, '2026-12-11T10:00:00.000Z');
    assert.equal(await accounts.touch(amara, start + 59_000), false);
    assert.equal(await accounts.touch(amara, start + 60_000), true);
    assert.equal((await saved()).agencies[0].members[0].lastActiveAt, '2026-12-11T10:01:00.000Z');
    assert.equal(await accounts.touch({ account: { id: 'solo' }, workspace: { id: 'solo-personal' } }, start), true);
    assert.equal((await saved()).accounts[1].lastActiveAt, '2026-12-11T10:00:00.000Z', 'a personal workspace keeps it on the account');
    assert.equal(await accounts.touch({ account: { id: 'solo' }, workspace: { id: 'agency' } }, start), false, 'only for a workspace the person belongs to');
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
  return { address, async stop() { if (server.exitCode !== null || server.signalCode !== null) return; const stopped = once(server, 'exit'); server.kill(); await stopped; } };
}

test('each member\'s actions carry their name, the Activity page filters by agent and managers see last active', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-activity-actors-'));
  const operator = randomUUID() + randomUUID();
  const server = await launch(directory, { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' });
  const call = (path, method = 'GET', body, headers = {}) => fetch(server.address + '/api/' + path, { method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, account, code = 200) => {
    const response = await call(path, method, body, account?.headers);
    assert.equal(response.status, code, await response.clone().text());
    return response.headers.get('content-type')?.includes('json') ? response.json() : response.text();
  };
  const accept = async (token, name) => {
    const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
    const { account, workspace } = await response.json();
    return { id: account.id, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  try {
    const invitation = await api('pilot/invites', 'POST', { email: 'actors-owner@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201);
    const owner = await accept(invitation.token, 'Fictional Owner');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Actors Agency' }, owner, 201);
    owner.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: owner.headers.Cookie } })).workspace.id;
    const agent = await accept((await api('agency/invites', 'POST', { email: 'actors-agent@example.test' }, owner, 201)).token, 'Fictional Agent');
    const today = localDay();

    // The owner completes a task; the agent logs a call, completes a viewing and a task.
    const ownerTask = await api('tasks', 'POST', { title: 'Owner fixture task', due: today, priority: 'Normal' }, owner);
    await api('tasks/' + ownerTask.id, 'POST', { action: 'complete' }, owner);
    await api('conversations', 'POST', { contact: 'Fictional Caller', channel: 'Phone', notes: 'Fictional call', followUp: '', nextAction: '' }, agent, 201);
    const viewing = { title: 'Fictional viewing', date: today, time: '09:00', duration: 30, kind: 'Viewing', status: 'Scheduled' };
    const { record } = await api('calendar', 'POST', viewing, agent, 201);
    await api('calendar/' + record.id, 'PUT', { ...viewing, status: 'Completed' }, { headers: { ...agent.headers, 'If-Match': '"' + record.version + '"' } });
    const agentTask = await api('tasks', 'POST', { title: 'Agent fixture task', due: today, priority: 'Normal' }, agent);
    await api('tasks/' + agentTask.id, 'POST', { action: 'complete' }, agent);

    const all = await api('activity', 'GET', undefined, owner);
    assert.deepEqual(all.items.map(event => event.type + ':' + event.actorName), [
      'task_completed:Fictional Agent', 'viewing_completed:Fictional Agent', 'conversation_logged:Fictional Agent', 'task_completed:Fictional Owner']);
    assert.ok(all.items.every(event => event.actorKind === 'member'), 'every new entry names a member');
    assert.equal(all.items.find(event => event.type === 'conversation_logged').channel, 'Phone');
    assert.deepEqual(all.agents.map(row => row.name), ['Fictional Agent', 'Fictional Owner', 'Sylon']);

    const filtered = await api('activity?agent=' + agent.id, 'GET', undefined, owner);
    assert.equal(filtered.total, 3);
    assert.ok(filtered.items.every(event => event.actorId === agent.id));
    assert.equal((await api('activity?agent=sylon', 'GET', undefined, owner)).total, 0);
    await api('activity?agent=' + encodeURIComponent('<script>'), 'GET', undefined, owner, 400);
    const csv = await api('activity.csv?agent=' + owner.id, 'GET', undefined, owner);
    assert.match(csv, /"task_completed","tasks","agent","[\w-]+","Fictional Owner"/);
    assert.doesNotMatch(csv, /Fictional Agent/);

    const counts = row => [row.name, row.messagesSent, row.notesAndCalls, row.tasksDone, row.viewingsDone].join(':');
    assert.deepEqual(all.counts.rows.map(counts), ['Fictional Agent:0:1:1:1', 'Fictional Owner:0:0:1:0']);
    assert.equal(all.counts.to, today);
    assert.deepEqual(filtered.counts.rows.map(counts), ['Fictional Agent:0:1:1:1']);
    const agentView = await api('activity', 'GET', undefined, agent);
    assert.deepEqual(agentView.counts.rows.map(counts), ['Fictional Agent:0:1:1:1'], 'agents only see their own counts');

    const managed = (await api('agency', 'GET', undefined, owner)).agency.members;
    const active = managed.find(row => row.id === agent.id).lastActiveAt;
    assert.ok(Date.parse(active) > Date.now() - 60_000);
    assert.ok(managed.find(row => row.id === owner.id).lastActiveAt);
    await api('activity', 'GET', undefined, agent);
    assert.equal((await api('agency', 'GET', undefined, owner)).agency.members.find(row => row.id === agent.id).lastActiveAt, active, 'saved at most once a minute');
    const seenByAgent = (await api('agency', 'GET', undefined, agent)).agency.members;
    assert.ok(seenByAgent.every(row => !Object.hasOwn(row, 'lastActiveAt')), 'only managers see last active');

    // A member who leaves keeps their name on what they did but drops out of the Agent filter.
    await api('agency', 'POST', { action: 'remove-member', id: agent.id }, owner);
    const after = await api('activity', 'GET', undefined, owner);
    assert.equal(after.items[0].actorName, 'Fictional Agent');
    assert.deepEqual(after.agents.map(row => row.name), ['Fictional Owner', 'Sylon']);
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
