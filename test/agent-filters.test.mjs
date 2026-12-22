import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

async function launch(directory, env) {
  const server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const output = createInterface({ input: server.stdout });
  const address = await Promise.race([
    once(output, 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  return { address, async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; } };
}

// F7: every list narrows to one agent within the asker's reach, the choices are remembered per person,
// and managers book appointments for the people they may give work to.
test('agent filters, remembered filters and booking for another agent', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-filters-'));
  const operator = randomUUID() + randomUUID();
  const server = await launch(directory, { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' });
  const call = (path, method = 'GET', body, headers = {}) => fetch(server.address + '/api/' + path, { method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, who, code = 200) => {
    const response = await call(path, method, body, who?.headers);
    assert.equal(response.status, code, method + ' ' + path + ' as ' + (who?.name ?? 'operator') + ': ' + await response.clone().text());
    return response.json();
  };
  const signedIn = async (response, name, email) => {
    assert.equal(response.status, 200, await response.clone().text());
    const { account, workspace } = await response.json();
    return { id: account.id, name, email, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  const password = 'Fictional fixture password';
  const accept = (token, name, email) => call('session/accept-invite', 'POST', { name, token, password }).then(response => signedIn(response, name, email));
  try {
    const pat = await accept((await api('pilot/invites', 'POST', { email: 'pat@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201)).token, 'Fictional Pat', 'pat@example.test');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Filter Realty' }, pat, 201);
    pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
    const north = (await api('agency', 'GET', undefined, pat)).agency.branches[0].id;
    await api('agency', 'POST', { action: 'save-branch', name: 'South' }, pat);
    const south = (await api('agency', 'GET', undefined, pat)).agency.branches.find(row => row.name === 'South').id;
    const join = async (name, role, branchId) => {
      const email = name.toLowerCase() + '@example.test';
      return accept((await api('agency/invites', 'POST', { email, role, branchId }, pat, 201)).token, 'Fictional ' + name, email);
    };
    const ada = await join('Ada', 'admin', south);
    const bea = await join('Bea', 'branch-manager', north);
    const tom = await join('Tom', 'team-leader', north);
    const amy = await join('Amy', 'agent', north);
    const ned = await join('Ned', 'agent', north);
    const sue = await join('Sue', 'agent', south);
    const rory = await join('Rory', 'read-only', north);
    await api('agency', 'POST', { action: 'save-team', name: 'Alpha', branchId: north, memberIds: [tom.id, amy.id] }, pat);
    await api('agency', 'POST', { action: 'save-team', name: 'Beta', branchId: north, memberIds: [ned.id] }, pat);

    // Who each person can narrow lists to: everyone, their branch, their team, themselves.
    const names = async who => (await api('filters', 'GET', undefined, who)).agents.map(row => row.name).sort();
    const sorted = people => people.map(row => row.name).sort();
    assert.deepEqual(await names(pat), sorted([pat, ada, bea, tom, amy, ned, sue, rory]));
    assert.deepEqual(await names(bea), sorted([pat, bea, tom, amy, ned, rory]));
    assert.deepEqual(await names(tom), sorted([tom, amy]));
    assert.deepEqual(await names(amy), sorted([amy]));
    assert.deepEqual(await names(rory), sorted([pat, ada, bea, tom, amy, ned, sue, rory]));

    // One task, contact, appointment, deal and enquiry for each of Amy, Ned and Sue.
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const shared = (await api('people', 'POST', { name: 'Fictional shared contact' }, pat, 201)).id;
    for (const who of [amy, ned, sue]) {
      await api('tasks', 'POST', { title: who.name + ' task', due: day, priority: 'Normal', ownerId: who.id }, pat);
      await api('people', 'POST', { name: who.name + ' contact', ownerId: who.id }, pat, 201);
      await api('calendar', 'POST', { title: who.name + ' viewing', date: day, time: '09:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ownerId: who.id }, pat, 201);
      await api('deals', 'POST', { title: who.name + ' deal', contactId: shared, ownerId: who.id }, pat);
      const lead = await api('leads', 'POST', { externalId: 'filter-' + who.id, name: who.name + ' buyer', type: 'Buyer' }, pat, 201);
      await api('leads/' + lead.id, 'POST', { action: 'assign', ownerId: who.id }, pat);
    }
    const lists = {
      tasks: (who, id) => api('tasks?owner=' + id, 'GET', undefined, who).then(result => result.rows.map(row => row.title)),
      deals: (who, id) => api('deals?owner=' + id, 'GET', undefined, who).then(result => result.rows.map(row => row.title)),
      leads: (who, id) => api('leads?agent=' + id, 'GET', undefined, who).then(result => result.leads.map(row => row.name)),
      people: (who, id) => api('people?agent=' + id, 'GET', undefined, who).then(result => result.items.map(row => row.name)),
      calendar: (who, id) => api('calendar?' + new URLSearchParams({ from: day, to: day, agent: id }), 'GET', undefined, who).then(result => result.rows.map(row => row.title))
    };
    const paths = { tasks: id => 'tasks?owner=' + id, deals: id => 'deals?owner=' + id, leads: id => 'leads?agent=' + id, people: id => 'people?agent=' + id,
      calendar: id => 'calendar?' + new URLSearchParams({ from: day, to: day, agent: id }) };
    const expected = { tasks: ' task', deals: ' deal', leads: ' buyer', people: ' contact', calendar: ' viewing' };
    // Each list narrows to exactly that agent's records, for anyone who can reach them; anyone else is refused.
    const reach = [[pat, [amy, ned, sue]], [bea, [amy, ned]], [tom, [amy]], [amy, [amy]], [rory, [amy, ned, sue]]];
    for (const [who, reached] of reach) {
      for (const list of Object.keys(lists)) {
        for (const target of [amy, ned, sue]) {
          if (reached.includes(target)) assert.deepEqual(await lists[list](who, target.id), [target.name + expected[list]], list + ' for ' + target.name + ' as ' + who.name);
          else await api(paths[list](target.id), 'GET', undefined, who, 403);
        }
      }
    }
    await api('tasks?owner=not%20an%20id', 'GET', undefined, pat, 400);

    // Remembered filters: per person and page, kept across signing out and in, checked like the lists.
    const saved = await api('filters', 'PUT', { page: 'tasks', values: { agent: amy.id, status: 'completed' } }, tom);
    assert.deepEqual(saved.saved.tasks, { agent: amy.id, status: 'completed' });
    await api('filters', 'PUT', { page: 'calendar', values: { agent: amy.id } }, tom);
    await api('filters', 'PUT', { page: 'tasks', values: { agent: ned.id } }, tom, 403);
    await api('filters', 'PUT', { page: 'reports', values: {} }, tom, 400);
    await api('filters', 'PUT', { page: 'leads', values: { filter: 'everything' } }, tom, 400);
    await api('filters', 'PUT', { page: 'inbox', values: { scope: 'mine', folder: 'closed', channel: 'WhatsApp' } }, rory);
    await api('session/sign-out', 'POST', {}, tom);
    assert.equal((await call('filters', 'GET', undefined, tom.headers)).status, 401);
    const again = await call('session/sign-in', 'POST', { email: tom.email, password }).then(response => signedIn(response, tom.name, tom.email));
    assert.deepEqual((await api('filters', 'GET', undefined, again)).saved, { tasks: { agent: amy.id, status: 'completed' }, calendar: { agent: amy.id } });
    assert.deepEqual((await api('filters', 'GET', undefined, rory)).saved, { inbox: { agent: '', scope: 'mine', folder: 'closed', channel: 'WhatsApp' } });
    assert.deepEqual((await api('filters', 'GET', undefined, pat)).saved, {});

    // Booking for someone else: within reach only, and it lands in their own calendar.
    const booked = await api('calendar', 'POST', { title: 'Booked by Bea', date: day, time: '14:00', duration: 45, kind: 'Viewing', status: 'Scheduled', ownerId: amy.id }, bea, 201);
    assert.equal(booked.record.ownerId, amy.id);
    assert.equal(booked.record.bookedBy, bea.id);
    const amysDay = await api('calendar?' + new URLSearchParams({ from: day, to: day }), 'GET', undefined, amy);
    assert.deepEqual(amysDay.rows.map(row => row.title).sort(), ['Booked by Bea', 'Fictional Amy viewing']);
    await api('calendar', 'POST', { title: 'Out of reach', date: day, time: '15:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ownerId: sue.id }, bea, 403);
    await api('calendar', 'POST', { title: 'Out of team', date: day, time: '15:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ownerId: ned.id }, again, 403);
    await api('calendar', 'POST', { title: 'For a colleague', date: day, time: '15:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ownerId: ned.id }, amy, 403);
    const forAmy = await api('calendar', 'POST', { title: 'Booked by Tom', date: day, time: '16:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ownerId: amy.id }, again, 201);
    assert.equal(forAmy.record.ownerId, amy.id);
    // A shared appointment can be given to an agent; leaving the agent out keeps it shared.
    const open = await api('calendar', 'POST', { title: 'Shared', date: day, time: '17:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ownerId: '' }, pat, 201);
    assert.equal(open.record.ownerId, '');
    const kept = await api('calendar/' + open.record.id, 'PUT', { title: 'Shared', date: day, time: '17:00', duration: 30, kind: 'Viewing', status: 'Scheduled' }, pat);
    assert.equal(kept.record.ownerId, '');
    const given = await api('calendar/' + open.record.id, 'PUT', { title: 'Shared', date: day, time: '17:00', duration: 30, kind: 'Viewing', status: 'Scheduled', ownerId: ned.id }, bea);
    assert.equal(given.record.ownerId, ned.id);
    assert.equal(given.record.bookedBy, bea.id);
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

// The inbox narrows to the chats one member holds (F7), within the asker's reach. Chats need WhatsApp, so this runs
// on the list function directly.
test('the inbox narrows to one agent within reach', async () => {
  const { inboxList } = await import('../src/inbox.mjs');
  const { actorFor } = await import('../src/permissions.mjs');
  const members = [{ id: 'bea', name: 'Bea', role: 'branch-manager', branchId: 'north' }, { id: 'tom', name: 'Tom', role: 'team-leader', branchId: 'north' },
    { id: 'amy', name: 'Amy', role: 'agent', branchId: 'north' }, { id: 'sue', name: 'Sue', role: 'agent', branchId: 'south' }];
  const teams = [{ id: 'alpha', name: 'Alpha', branchId: 'north', memberIds: ['tom', 'amy'] }, { id: 'south', name: 'Southern', branchId: 'south', memberIds: ['sue'] }];
  const roster = { members, teams, branches: [{ id: 'north' }, { id: 'south' }] };
  const chat = (id, ownerId, teamId) => ({ id, contact: 'Fictional ' + id, sender: '27820000000', inbox: { ownerId, teamId },
    messages: [{ id: id + '-1', direction: 'incoming', text: 'Hello', at: '2026-12-14T08:00:00.000Z' }] });
  const workspace = { whatsappThreads: [chat('amy-chat', 'amy', 'alpha'), chat('sue-chat', 'sue', 'south'), chat('queue', '', 'alpha')],
    leads: [], contacts: [], deals: [], listings: [], calendar: [], tasks: [] };
  const list = (who, agent) => inboxList(workspace, actorFor({ ...roster, id: who, role: members.find(row => row.id === who).role, agency: true }),
    new URLSearchParams({ folder: 'open', ...(agent ? { agent } : {}) })).items.map(row => row.id).sort();
  assert.deepEqual(list('bea'), ['amy-chat', 'queue']);
  assert.deepEqual(list('bea', 'amy'), ['amy-chat']);
  assert.deepEqual(list('tom', 'amy'), ['amy-chat']);
  assert.throws(() => list('bea', 'sue'), { status: 403 });
  assert.throws(() => list('tom', 'bea'), { status: 403 });
  assert.throws(() => list('amy', 'tom'), { status: 403 });
});
