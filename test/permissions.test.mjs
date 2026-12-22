import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actorFor, can, holdersOf, permissionsFor, roles, table } from '../src/permissions.mjs';
import { agencySummary, normalizeAgency, updateAgency, inviteRole } from '../src/agency.mjs';

// One fictional agency: two branches, three teams and one member per role, plus agents to hold records.
const members = [
  { id: 'pat', role: 'principal', branchId: 'north' }, { id: 'ada', role: 'admin', branchId: 'north' },
  { id: 'bea', role: 'branch-manager', branchId: 'north' }, { id: 'tom', role: 'team-leader', branchId: 'north' },
  { id: 'kai', role: 'agent', branchId: 'north' }, { id: 'rory', role: 'read-only', branchId: 'north' },
  { id: 'amy', role: 'agent', branchId: 'north' }, { id: 'ned', role: 'agent', branchId: 'north' }, { id: 'sue', role: 'agent', branchId: 'south' }
];
const teams = [{ id: 'alpha', branchId: 'north', memberIds: ['tom', 'kai', 'amy'] }, { id: 'beta', branchId: 'north', memberIds: ['ned'] },
  { id: 'southern', branchId: 'south', memberIds: ['sue'] }];
const branches = [{ id: 'north', name: 'North' }, { id: 'south', name: 'South' }];
const people = { principal: 'pat', admin: 'ada', 'branch-manager': 'bea', 'team-leader': 'tom', agent: 'kai', 'read-only': 'rory' };
const actor = role => actorFor({ id: people[role], role, agency: true, members, teams, branches });

// Whose records each role reaches: its own, amy's (on the team leader's and agent's team), ned's (same branch, other
// team) and sue's (the other branch). "all" is every one of them; "" is none.
const all = 'own amy ned sue';
const expected = {
  //                    principal admin  branch manager      team leader  agent   read-only
  'listing.view':      [all,      all,   all,                all,         all,    all],
  'listing.edit':      [all,      all,   'own amy ned',      'own',       'own',  ''],
  'listing.assign':    [all,      all,   'own amy ned',      '',          '',     ''],
  'conversation.view': [all,      all,   all,                all,         all,    all],
  'conversation.edit': [all,      all,   all,                all,         all,    ''],
  'appointment.view':  [all,      all,   'own amy ned',      'own amy',   'own',  all],
  'appointment.edit':  [all,      all,   'own amy ned',      'own amy',   'own',  ''],
  'task.view':         [all,      all,   'own amy ned',      'own amy',   'own',  all],
  'task.edit':         [all,      all,   'own amy ned',      'own amy',   'own',  ''],
  'deal.view':         [all,      all,   'own amy ned',      'own amy',   'own',  all],
  'deal.edit':         [all,      all,   'own amy ned',      'own amy',   'own',  ''],
  'work.assign':       [all,      all,   'own amy ned',      'own amy',   'own',  ''],
  'lead.view':         [all,      all,   'own amy ned',      'own amy',   'own',  all],
  'lead.edit':         [all,      all,   'own amy ned',      'own amy',   'own',  ''],
  'lead.delete':       [all,      all,   'own amy ned',      'own',       'own',  ''],
  'lead.assign':       [all,      all,   'own amy ned',      'own amy',   '',     ''],
  'contact.view':      [all,      all,   all,                all,         all,    all],
  'contact.edit':      [all,      all,   'own amy ned',      'own',       'own',  ''],
  'contact.assign':    [all,      all,   'own amy ned',      '',          '',     ''],
  'thread.view':       [all,      all,   'own amy ned',      'own amy',   'own',  all],
  'thread.edit':       [all,      all,   'own amy ned',      'own amy',   'own',  ''],
  'thread.reply':      ['own',    'own', 'own',              'own',       'own',  ''],
  'workflow.view':     [all,      all,   'own amy ned',      'own amy',   'own',  all],
  'member.details':    [all,      all,   'own amy ned',      'own amy',   '',     all],
  'member.remove':     [all,      all,   'own amy ned',      '',          '',     '']
};
const holderOf = (role, who) => who === 'own' ? people[role] : who;

test('permission matrix: every role against every record type', () => {
  for (const [action, row] of Object.entries(expected)) {
    roles.forEach((role, index) => {
      const reached = ['own', 'amy', 'ned', 'sue'].filter(who => can(actor(role), action, { members: [holderOf(role, who)] }));
      assert.equal(reached.join(' '), row[index], action + ' for ' + role);
    });
  }
});

test('workspace-wide actions: settings, exports and agency administration', () => {
  const allowed = action => roles.filter(role => can(actor(role), action)).join(' ');
  assert.equal(allowed('channel.settings'), 'principal admin');
  assert.equal(allowed('work.settings'), 'principal admin');
  assert.equal(allowed('lead.settings'), 'principal admin');
  assert.equal(allowed('workflow.manage'), 'principal admin');
  assert.equal(allowed('ai.settings'), 'principal admin');
  assert.equal(allowed('workspace.export'), 'principal admin');
  assert.equal(allowed('contact.import'), 'principal admin');
  assert.equal(allowed('contact.export'), 'principal admin read-only');
  assert.equal(allowed('report.export'), 'principal admin branch-manager read-only');
  assert.equal(allowed('activity.export'), 'principal admin branch-manager read-only');
  assert.equal(allowed('agency.setup'), 'principal');
  assert.equal(allowed('branch.create'), 'principal admin');
  assert.equal(allowed('member.invite'), 'principal admin branch-manager');
  assert.equal(allowed('listing.create'), 'principal admin branch-manager team-leader agent');
  // Every action is in the table, for every role, and the app is told each member's scopes.
  for (const action of Object.keys(table)) for (const role of roles) assert.ok(table[action][role], action + ' ' + role);
  assert.equal(permissionsFor(actor('read-only'))['task.edit'], 'none');
  assert.equal(permissionsFor(actor('team-leader'))['task.view'], 'team');
});

test('record holders: older listings, unowned work, pools and team chats', () => {
  const agent = actor('agent'), manager = actor('branch-manager'), readOnly = actor('read-only'), leader = actor('team-leader');
  // A listing saved before F5 is the principal's: in the principal's branch, so the north branch manager edits it.
  const older = holdersOf.listing({ id: 'old' }, agent);
  assert.deepEqual(older.members, ['pat']);
  assert.equal(can(agent, 'listing.edit', older), false);
  assert.equal(can(manager, 'listing.edit', holdersOf.listing({ id: 'old' }, manager)), true);
  assert.equal(can(agent, 'listing.edit', holdersOf.listing({ ownerId: 'sue', coAgentIds: ['kai'] }, agent)), true, 'a co-agent edits');
  assert.equal(can(agent, 'listing.co-agents', holdersOf.listingAgent({ ownerId: 'sue', coAgentIds: ['kai'] }, agent)), false, 'but not who is on it');
  // Unowned appointments and contacts are open to every member; unowned tasks only to managers.
  assert.equal(can(agent, 'appointment.view', holdersOf.appointment({})), true);
  assert.equal(can(readOnly, 'contact.edit', holdersOf.contact({})), false);
  assert.equal(can(agent, 'task.view', holdersOf.work({})), false);
  assert.equal(can(manager, 'task.view', holdersOf.work({})), false, 'unowned work is the agency\'s, not a branch\'s');
  assert.equal(can(actor('admin'), 'task.view', holdersOf.work({})), true);
  // A lead in the alpha pool is held by the pool's team; one sue created is hers.
  assert.equal(can(agent, 'lead.view', holdersOf.lead({ pool: { teamId: 'alpha' } }, agent)), true);
  assert.equal(can(actor('agent'), 'lead.view', holdersOf.lead({ pool: { teamId: 'beta' } }, agent)), false);
  assert.equal(can(leader, 'lead.view', holdersOf.lead({ createdBy: 'amy' }, leader)), true);
  // Chats: owned → the owner; team only → the team; neither → anyone.
  assert.equal(can(agent, 'thread.view', holdersOf.thread({ teamId: 'alpha' }, agent)), true);
  assert.equal(can(agent, 'thread.view', holdersOf.thread({ ownerId: 'amy', teamId: 'alpha' }, agent)), false);
  assert.equal(can(leader, 'thread.view', holdersOf.thread({ ownerId: 'amy', teamId: 'alpha' }, leader)), true);
  assert.equal(can(agent, 'thread.view', holdersOf.thread({}, agent)), true);
  assert.equal(can(readOnly, 'thread.edit', holdersOf.thread({}, readOnly)), false);
  assert.equal(can(manager, 'thread.view', holdersOf.thread({ teamId: 'southern' }, manager)), false);
  // Outside an agency the one person is the principal of everything.
  const solo = actorFor({ id: 'local' });
  for (const action of Object.keys(table)) assert.equal(can(solo, action, { members: ['someone-else'] }), true, action);
});

function fixtureState() {
  const accounts = members.map(row => ({ id: row.id, name: row.id.toUpperCase(), email: row.id + '@example.test' }));
  const agency = normalizeAgency({ id: 'agency-1', name: 'Fictional Realty', members: members.map(row => ({ accountId: row.id, role: row.role, branchId: row.branchId })),
    teams: teams.map(row => ({ ...row, name: row.id })), branches: branches.map(row => ({ tradingName: '', ffcNumber: '', address: '', phone: '', managerIds: [], ...row })) });
  return { accounts, agencies: [agency], invites: [], sessions: [] };
}

test('migration: the owner becomes the principal and everyone joins one branch named after the agency', () => {
  const agency = normalizeAgency({ id: 'old-agency', name: 'Older Fictional Agency', members: [{ accountId: 'o', role: 'owner' }, { accountId: 'a', role: 'admin' },
    { accountId: 'g', role: 'agent' }], teams: [{ id: 't', name: 'Sales', memberIds: ['g'] }] });
  assert.deepEqual(agency.members.map(row => row.role), ['principal', 'admin', 'agent']);
  assert.deepEqual(agency.branches.map(row => [row.id, row.name]), [['old-agency-main', 'Older Fictional Agency']]);
  assert.ok(agency.members.every(row => row.branchId === 'old-agency-main') && agency.teams[0].branchId === 'old-agency-main');
  assert.deepEqual(normalizeAgency(structuredClone(agency)), agency, 'running it again changes nothing');
});

test('agency administration follows rank and branch', () => {
  const state = fixtureState();
  const refuse = (who, data, status = 403) => assert.throws(() => updateAgency(state, who, 'agency-1', data), { status }, who + ' ' + JSON.stringify(data));
  // Admins manage roles below their own; only the principal makes admins.
  refuse('ada', { action: 'set-role', id: 'kai', role: 'admin' }, 403);
  refuse('ada', { action: 'set-role', id: 'kai', role: 'owner' }, 400);
  updateAgency(state, 'ada', 'agency-1', { action: 'set-role', id: 'kai', role: 'team-leader' });
  refuse('ada', { action: 'remove-member', id: 'pat' });
  updateAgency(state, 'pat', 'agency-1', { action: 'set-role', id: 'kai', role: 'agent' });
  // Branch managers act in their own branch only, on roles below their own.
  refuse('bea', { action: 'remove-member', id: 'sue' });
  refuse('bea', { action: 'set-role', id: 'ada', role: 'agent' });
  assert.throws(() => inviteRole(state, 'bea', 'agency-1', 'new@example.test', 'agent', 'south'), { status: 403 });
  assert.equal(inviteRole(state, 'bea', 'agency-1', 'new@example.test', 'team-leader', 'north'), 'north');
  assert.throws(() => inviteRole(state, 'bea', 'agency-1', 'new@example.test', 'admin', 'north'), { status: 403 });
  // Read-only sees every branch, so a branch manager can neither invite one, make one nor manage one.
  assert.throws(() => inviteRole(state, 'bea', 'agency-1', 'new@example.test', 'read-only', 'north'), { status: 403 });
  refuse('bea', { action: 'set-role', id: 'kai', role: 'read-only' });
  refuse('bea', { action: 'set-role', id: 'rory', role: 'agent' });
  assert.equal(inviteRole(state, 'ada', 'agency-1', 'new@example.test', 'read-only', 'north'), 'north');
  // Nor can they replace an invitation they could not have sent.
  const expiresAt = Date.now() + 60_000;
  state.invites = [{ workspaceId: 'agency-1', email: 'south@example.test', role: 'agent', branchId: 'south', expiresAt },
    { workspaceId: 'agency-1', email: 'boss@example.test', role: 'admin', branchId: 'north', expiresAt }];
  for (const email of ['south@example.test', 'boss@example.test']) {
    assert.throws(() => inviteRole(state, 'bea', 'agency-1', email, 'agent', 'north'), { status: 409 });
  }
  assert.equal(inviteRole(state, 'ada', 'agency-1', 'south@example.test', 'agent', 'north'), 'north');
  state.invites = [];
  refuse('bea', { action: 'save-team', name: 'Southern two', branchId: 'south', memberIds: [] });
  updateAgency(state, 'bea', 'agency-1', { action: 'save-team', name: 'North two', branchId: 'north', memberIds: ['ned'] });
  refuse('bea', { action: 'save-team', name: 'Mixed', branchId: 'north', memberIds: ['sue'] }, 400);
  // Team leaders, agents and read-only members administer nothing.
  for (const who of ['tom', 'kai', 'rory']) {
    refuse(who, { action: 'save-team', name: 'Nope', memberIds: [] });
    assert.throws(() => inviteRole(state, who, 'agency-1', 'x@example.test', 'agent'), { status: 403 });
  }
  // Branches: the principal and admins add and remove them; a branch manager edits their own.
  refuse('bea', { action: 'save-branch', name: 'East' });
  updateAgency(state, 'ada', 'agency-1', { action: 'save-branch', name: 'East', tradingName: 'Fictional East Realty', ffcNumber: 'FFC 2026/123', phone: '021 555 0100' });
  const east = state.agencies[0].branches.find(row => row.name === 'East');
  assert.equal(east.ffcNumber, 'FFC 2026/123');
  refuse('bea', { action: 'save-branch', id: east.id, name: 'East' });
  updateAgency(state, 'bea', 'agency-1', { action: 'save-branch', id: 'north', name: 'North', address: '1 Fictional Road', managerIds: ['bea'] });
  refuse('ada', { action: 'save-branch', id: 'north', name: 'North', managerIds: ['sue'] }, 400);
  // Moving someone to another branch takes them off teams there.
  updateAgency(state, 'ada', 'agency-1', { action: 'move-member', id: 'ned', branchId: east.id });
  assert.ok(state.agencies[0].teams.every(team => !team.memberIds.includes('ned')));
  refuse('ada', { action: 'remove-branch', id: east.id }, 409);
  const summary = agencySummary(state, { id: 'bea' }, { id: 'agency-1', kind: 'agency', role: 'branch-manager' });
  assert.deepEqual(summary.inviteRoles, ['team-leader', 'agent']);
  assert.deepEqual(summary.inviteBranches, ['north']);
  assert.equal(summary.members.find(row => row.id === 'sue').email, undefined, 'contact details stay within reach');
  assert.equal(summary.members.find(row => row.id === 'amy').email, 'amy@example.test');
});
