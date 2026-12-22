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

const roles = ['principal', 'admin', 'branch-manager', 'team-leader', 'agent', 'read-only'];
// Whose records each role reaches over HTTP: amy (on the team leader's and agent's team), ned (same branch, other team)
// and sue (the other branch). The same reach as the permission table, proven through the routes.
const all = 'amy ned sue';
const reach = {
  //             principal admin  branch manager  team leader  agent  read-only
  listing:     { view: [all, all, all, all, all, all],                          edit: [all, all, 'amy ned', '', '', ''] },
  conversation:{ view: [all, all, all, all, all, all],                          edit: [all, all, all, all, all, ''] },
  contact:     { view: [all, all, all, all, all, all],                          edit: [all, all, 'amy ned', '', '', ''] },
  appointment: { view: [all, all, 'amy ned', 'amy', '', all],                   edit: [all, all, 'amy ned', 'amy', '', ''] },
  task:        { view: [all, all, 'amy ned', 'amy', '', all],                   edit: [all, all, 'amy ned', 'amy', '', ''] },
  deal:        { view: [all, all, 'amy ned', 'amy', '', all],                   edit: [all, all, 'amy ned', 'amy', '', ''] },
  lead:        { view: [all, all, 'amy ned', 'amy', '', all],                   edit: [all, all, 'amy ned', 'amy', '', ''] }
};

test('every role against every record type, through the HTTP routes', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-roles-'));
  const operator = randomUUID() + randomUUID();
  const server = await launch(directory, { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' });
  const call = (path, method = 'GET', body, headers = {}) => fetch(server.address + '/api/' + path, { method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, who, code = 200) => {
    const response = await call(path, method, body, who?.headers);
    assert.equal(response.status, code, method + ' ' + path + ' as ' + (who?.name ?? 'operator') + ': ' + await response.clone().text());
    return response.json();
  };
  const accept = async (token, name) => {
    const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
    assert.equal(response.status, 200, await response.clone().text());
    const { account, workspace } = await response.json();
    return { id: account.id, name, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  try {
    // The principal sets up the agency, a second branch and one member per role.
    const pat = await accept((await api('pilot/invites', 'POST', { email: 'pat@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201)).token, 'Fictional Pat');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Roles Realty' }, pat, 201);
    pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
    const created = await api('agency', 'GET', undefined, pat);
    assert.equal(created.agency.role, 'principal');
    const north = created.agency.branches[0].id;
    assert.equal(created.agency.branches[0].name, 'Fictional Roles Realty');
    await api('agency', 'POST', { action: 'save-branch', name: 'South', tradingName: 'Fictional South Realty', ffcNumber: 'FFC 2026/0042', phone: '021 555 0101' }, pat);
    const south = (await api('agency', 'GET', undefined, pat)).agency.branches.find(row => row.name === 'South').id;
    const join = async (name, role, branchId, by = pat) => accept((await api('agency/invites', 'POST', { email: name.toLowerCase() + '@example.test', role, branchId }, by, 201)).token, name);
    const ada = await join('Ada', 'admin', north);
    const bea = await join('Bea', 'branch-manager', north, ada);
    const tom = await join('Tom', 'team-leader', north, bea);
    const kai = await join('Kai', 'agent', north, bea);
    const rory = await join('Rory', 'read-only', north, ada);
    const amy = await join('Amy', 'agent', north, bea);
    const ned = await join('Ned', 'agent', north, bea);
    const sue = await join('Sue', 'agent', south, ada);
    await api('agency/invites', 'POST', { email: 'x@example.test', role: 'agent', branchId: south }, bea, 403);
    await api('agency/invites', 'POST', { email: 'x@example.test', role: 'admin', branchId: north }, ada, 403);
    await api('agency', 'POST', { action: 'save-team', name: 'Alpha', branchId: north, memberIds: [tom.id, kai.id, amy.id] }, bea);
    await api('agency', 'POST', { action: 'save-team', name: 'Beta', branchId: north, memberIds: [ned.id] }, bea);
    await api('agency', 'POST', { action: 'save-team', name: 'Southern', branchId: south, memberIds: [sue.id] }, ada);
    const people = { principal: pat, admin: ada, 'branch-manager': bea, 'team-leader': tom, agent: kai, 'read-only': rory };

    // Each role's session says what it may do, so the app can hide the rest.
    for (const role of roles) {
      const session = await api('session', 'GET', undefined, people[role]);
      assert.equal(session.workspace.role, role);
      assert.equal(session.permissions['task.edit'], { principal: 'agency', admin: 'agency', 'branch-manager': 'branch', 'team-leader': 'team', agent: 'own', 'read-only': 'none' }[role]);
    }

    // Records held by amy, ned and sue, each made by its holder.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date());
    // A deal needs a contact or listing: one the principal keeps, open to everyone to link.
    const shared = await api('people', 'POST', { name: 'Shared fictional contact' }, pat, 201);
    const bodies = {
      listing: who => ({ title: who.name + ' fictional listing', area: 'Fictional Park', price: 1_000_000, status: 'Active' }),
      conversation: who => ({ contact: who.name + ' caller', channel: 'Phone', notes: 'Fictional call', followUp: '', nextAction: '' }),
      contact: who => ({ name: who.name + ' fictional contact' }),
      appointment: who => ({ title: who.name + ' viewing', date: today, time: '10:00', duration: 30, kind: 'Viewing', status: 'Scheduled' }),
      task: who => ({ title: who.name + ' task', due: today, priority: 'Normal' }),
      deal: who => ({ title: who.name + ' deal', contactId: shared.id })
    };
    const paths = { listing: 'listings', conversation: 'conversations', contact: 'people', appointment: 'calendar', task: 'tasks', deal: 'deals', lead: 'leads' };
    const idOf = result => result.record?.id ?? result.id;
    // Marking an enquiry worked is final, so each edit attempt gets a fresh enquiry with the same agent.
    let leads = 0;
    const leadFor = async holder => {
      const lead = await api('leads', 'POST', { externalId: 'roles-' + (leads += 1), name: holder.name + ' fictional buyer', type: 'Buyer' }, pat, 201);
      await api('leads/' + lead.id, 'POST', { action: 'assign', ownerId: holder.id }, pat);
      return lead.id;
    };
    const holders = { amy, ned, sue };
    const records = {};
    for (const holder of [amy, ned, sue]) {
      for (const [type, body] of Object.entries(bodies)) {
        const result = await api(paths[type], 'POST', body(holder), holder, ['listing', 'conversation', 'appointment', 'contact'].includes(type) ? 201 : 200);
        (records[type] ??= {})[holder.name.toLowerCase()] = idOf(result);
      }
      (records.lead ??= {})[holder.name.toLowerCase()] = await leadFor(holder);
    }

    const view = (type, id, who) => call(paths[type] + '/' + id, 'GET', undefined, who.headers);
    const edit = async (type, id, who, holder) => type === 'lead' ? call('leads/' + await leadFor(holders[holder]), 'POST', { action: 'worked' }, who.headers) :
      call(paths[type] + '/' + id, 'PUT', bodies[type]({ name: 'Edited by ' + who.name }), who.headers);
    for (const [type, expected] of Object.entries(reach)) {
      for (const [index, role] of roles.entries()) {
        const who = people[role];
        for (const [kind, request] of [['view', view], ['edit', edit]]) {
          const reached = [];
          for (const holder of ['amy', 'ned', 'sue']) {
            const response = await request(type, records[type][holder], who, holder);
            if (response.ok) reached.push(holder);
            else assert.ok([403, 404].includes(response.status), type + ' ' + kind + ' as ' + role + ': ' + response.status + ' ' + await response.text());
          }
          assert.equal(reached.join(' '), expected[kind][index], type + ' ' + kind + ' for ' + role);
        }
      }
    }

    // Read-only members create nothing; everyone else creates their own work.
    for (const [type, body] of Object.entries(bodies)) await api(paths[type], 'POST', body(rory), rory, 403);
    await api('leads', 'POST', { externalId: 'read-only-lead', name: 'Fictional', type: 'Buyer' }, rory, 403);
    for (const role of roles.filter(role => role !== 'read-only')) {
      const own = await api('tasks', 'POST', bodies.task(people[role]), people[role]);
      await api('tasks/' + own.id, 'PUT', bodies.task({ name: 'Own ' + role }), people[role]);
    }

    // Reassigning: a team leader hands work round their team only; an agent cannot hand it on.
    await api('tasks/' + records.task.amy, 'PUT', { ...bodies.task(amy), ownerId: kai.id }, tom);
    await api('tasks/' + records.task.amy, 'PUT', { ...bodies.task(amy), ownerId: ned.id }, tom, 403);
    await api('tasks/' + records.task.amy, 'PUT', { ...bodies.task(amy), ownerId: amy.id }, kai, 403);
    await api('tasks/' + records.task.amy, 'PUT', { ...bodies.task(amy), ownerId: sue.id }, bea, 403);
    await api('tasks/' + records.task.amy, 'PUT', { ...bodies.task(amy), ownerId: amy.id }, ada);
    await api('listings/assign', 'POST', { ids: [records.listing.amy], ownerId: ned.id }, bea);
    await api('listings/assign', 'POST', { ids: [records.listing.sue], ownerId: ned.id }, bea, 403);
    await api('listings/assign', 'POST', { ids: [records.listing.amy], ownerId: amy.id }, tom, 403);

    // Workspace-wide settings and exports.
    const settings = [['people.csv', 'GET'], ['activity.csv', 'GET'], ['reports.csv', 'GET'], ['workflows', 'GET'], ['leads/settings', 'GET'], ['checklists', 'GET']];
    const allowed = {
      'people.csv': 'principal admin read-only', 'activity.csv': 'principal admin branch-manager read-only', 'reports.csv': 'principal admin branch-manager read-only',
      workflows: 'principal admin', 'leads/settings': 'principal admin', checklists: 'principal admin'
    };
    for (const [path, method] of settings) {
      const passed = [];
      for (const role of roles) if ((await call(path, method, undefined, people[role].headers)).ok) passed.push(role);
      assert.equal(passed.join(' '), allowed[path], path);
    }
    const exportPath = 'workspaces/' + pat.headers['X-Sylon-Workspace'] + '/export';
    for (const role of roles) assert.equal((await call(exportPath, 'GET', undefined, people[role].headers)).ok, ['principal', 'admin'].includes(role), 'export as ' + role);

    // The handover count is for managers within reach.
    await api('handover/' + amy.id, 'GET', undefined, bea);
    await api('handover/' + sue.id, 'GET', undefined, bea, 403);
    await api('handover/' + amy.id, 'GET', undefined, tom, 403);
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
