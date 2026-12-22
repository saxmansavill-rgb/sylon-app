import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { canEditListing, listingAgentChoices, listingAgentView, listingTeam, reassignListings, saveListingAgents } from '../src/listing-agents.mjs';
import { actorFor } from '../src/permissions.mjs';
import { readStored, writeStored } from './stored-state.mjs';

const members = [{ id: 'olivia', name: 'Olivia Owner', role: 'owner' }, { id: 'amara', name: 'Amara', role: 'agent' },
  { id: 'noah', name: 'Noah', role: 'agent' }, { id: 'ada', name: 'Ada Admin', role: 'admin' }];
// Each person acts with their own role (F6); an older workspace's owner is its principal.
const actorOf = id => actorFor({ id, role: members.find(row => row.id === id)?.role, agency: true, members });
const team = id => listingTeam(actorOf(id));

test('listing agents: the principal holds older listings, agents edit only their own and managers edit all', () => {
  const legacy = { id: 'old', title: 'Older listing' };
  const amaras = { id: 'mine', ownerId: 'amara', coAgentIds: ['noah'] };
  assert.equal(listingAgentView(legacy, team('amara')).ownerId, 'olivia', 'a listing saved before F5 belongs to the principal');
  assert.equal(listingAgentView(legacy, team('amara')).agentName, 'Olivia Owner');
  assert.equal(canEditListing(legacy, team('amara')), false);
  assert.equal(canEditListing(amaras, team('amara')), true);
  assert.equal(canEditListing(amaras, team('noah')), true, 'a co-agent edits the listing');
  assert.equal(canEditListing({ id: 'other', ownerId: 'noah' }, team('amara')), false);
  assert.equal(canEditListing({ id: 'other', ownerId: 'noah' }, team('ada')), true, 'managers edit every listing');
  assert.equal(listingAgentView(amaras, team('olivia')).coAgentNames[0], 'Noah');

  // Outside an agency the one person is the principal and edits everything.
  const solo = listingTeam(actorFor({ id: 'local' }));
  assert.equal(canEditListing({ id: 'x', ownerId: 'someone' }, solo), true);
  assert.deepEqual(saveListingAgents({ ownerId: 'someone', coAgentIds: ['x'] }, undefined, solo), { ownerId: 'local', coAgentIds: [] });
  assert.equal(listingAgentView({ id: 'x' }, solo).agentName, 'You');
});

test('only managers change the listing agent; the listing agent and managers change co-agents', () => {
  assert.deepEqual(saveListingAgents({}, undefined, team('amara')), { ownerId: 'amara', coAgentIds: [] }, 'a new listing is its creator\'s');
  assert.throws(() => saveListingAgents({ ownerId: 'noah' }, undefined, team('amara')), { status: 403 });
  assert.deepEqual(saveListingAgents({ ownerId: 'noah' }, undefined, team('ada')), { ownerId: 'noah', coAgentIds: [] });
  assert.throws(() => saveListingAgents({ ownerId: 'stranger' }, undefined, team('ada')), { status: 400 });

  const listing = { id: 'mine', ownerId: 'amara', coAgentIds: [] };
  assert.deepEqual(saveListingAgents({ coAgentIds: ['noah', 'noah'] }, listing, team('amara')), { ownerId: 'amara', coAgentIds: ['noah'] });
  assert.throws(() => saveListingAgents({ coAgentIds: ['stranger'] }, listing, team('amara')), { status: 400 });
  assert.throws(() => saveListingAgents({ coAgentIds: 'noah' }, listing, team('amara')), { status: 400 });
  const shared = { ...listing, coAgentIds: ['noah'] };
  assert.deepEqual(saveListingAgents({ ownerId: 'amara', coAgentIds: ['noah'] }, shared, team('noah')), { ownerId: 'amara', coAgentIds: ['noah'] },
    'a co-agent can save the listing unchanged');
  assert.throws(() => saveListingAgents({ coAgentIds: [] }, shared, team('noah')), { status: 403 });
  assert.throws(() => saveListingAgents({ ownerId: 'noah' }, shared, team('amara')), { status: 403 });
  assert.deepEqual(saveListingAgents({ ownerId: 'noah' }, shared, team('olivia')), { ownerId: 'noah', coAgentIds: [] }, 'the new agent is no longer a co-agent');
  // Someone who has left can stay on a listing until it is changed, but cannot be added.
  assert.deepEqual(saveListingAgents({}, { id: 'kept', ownerId: 'gone', coAgentIds: ['left'] }, team('ada')), { ownerId: 'gone', coAgentIds: ['left'] });
});

test('bulk reassign is for managers, names a member and reports how many listings changed', () => {
  const state = { listings: [{ id: 'a' }, { id: 'b', ownerId: 'amara', coAgentIds: ['noah'] }, { id: 'c', ownerId: 'noah' }] };
  assert.throws(() => reassignListings(state, { ids: ['a'], ownerId: 'noah' }, team('amara')), { status: 403 });
  assert.throws(() => reassignListings(state, { ids: [], ownerId: 'noah' }, team('ada')), { status: 400 });
  assert.throws(() => reassignListings(state, { ids: ['a'], ownerId: 'stranger' }, team('ada')), { status: 400 });
  assert.throws(() => reassignListings(state, { ids: ['a', 'missing'], ownerId: 'noah' }, team('ada')), { status: 404 });
  assert.equal(reassignListings(state, { ids: ['a', 'b', 'c'], ownerId: 'noah' }, team('ada')), 2);
  assert.deepEqual(state.listings.map(row => [row.id, row.ownerId, row.coAgentIds]), [['a', 'noah', []], ['b', 'noah', []], ['c', 'noah', undefined]]);
  const withFormer = listingTeam(actorOf('ada'), new Map([['gone', 'Gone Agent']]));
  assert.deepEqual(listingAgentChoices([{ id: 'x', ownerId: 'gone' }], withFormer).map(row => row.name),
    ['Ada Admin', 'Amara', 'Noah', 'Olivia Owner', 'Gone Agent (former member)']);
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

test('the server lets agents edit only their own listings, lets everyone view them and lets managers reassign them', { timeout: 40000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-listing-agents-'));
  const operator = randomUUID() + randomUUID();
  const env = { SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '' };
  let server = await launch(directory, env);
  const call = (path, method = 'GET', body, headers = {}) => fetch(server.address + '/api/' + path, { method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, account, code = 200) => {
    const response = await call(path, method, body, account?.headers);
    assert.equal(response.status, code, method + ' ' + path + ': ' + await response.clone().text());
    return response.json();
  };
  const accept = async (token, name) => {
    const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
    const { account, workspace } = await response.json();
    return { id: account.id, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  const listing = (title, extra = {}) => ({ title, area: 'Fictional Park', price: 1_500_000, status: 'Active', ...extra });
  try {
    const invitation = await api('pilot/invites', 'POST', { email: 'listings-owner@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201);
    const owner = await accept(invitation.token, 'Fictional Owner');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Listings Agency' }, owner, 201);
    const workspaceId = (await api('session', 'GET', undefined, { headers: { Cookie: owner.headers.Cookie } })).workspace.id;
    owner.headers['X-Sylon-Workspace'] = workspaceId;
    const amara = await accept((await api('agency/invites', 'POST', { email: 'listings-amara@example.test' }, owner, 201)).token, 'Fictional Amara');
    const noah = await accept((await api('agency/invites', 'POST', { email: 'listings-noah@example.test' }, owner, 201)).token, 'Fictional Noah');

    // A listing saved before F5 has no agent: plant one by removing the agent while the server is stopped.
    const older = (await api('listings', 'POST', listing('Older fictional listing'), owner, 201)).record;
    await server.stop();
    const folder = join(directory, 'pilot', 'workspaces', workspaceId);
    const saved = await readStored(folder, 'workspace');
    for (const row of saved.listings) { delete row.ownerId; delete row.coAgentIds; }
    await writeStored(folder, 'workspace', saved);
    server = await launch(directory, env);
    const legacy = (await api('listings/' + older.id, 'GET', undefined, noah)).row;
    assert.deepEqual([legacy.ownerId, legacy.agentName, legacy.canEdit], [owner.id, 'Fictional Owner', false], 'older listings show the principal');

    // An agent's new listing is theirs and they can edit it; they cannot hand it to someone else.
    await api('listings', 'POST', listing('Fictional Amara listing', { ownerId: noah.id }), amara, 403);
    const mine = (await api('listings', 'POST', listing('Fictional Amara listing'), amara, 201)).record;
    assert.deepEqual([mine.ownerId, mine.agentName, mine.canEdit], [amara.id, 'Fictional Amara', true]);
    const edited = (await api('listings/' + mine.id, 'PUT', listing('Fictional Amara listing', { price: 1_400_000 }), amara)).record;
    assert.equal(edited.price, 1_400_000);
    await api('listings/' + mine.id, 'PUT', listing('Fictional Amara listing', { ownerId: noah.id }), amara, 403);

    // Another agent can view it but not edit it, by any route.
    const viewed = (await api('listings/' + mine.id, 'GET', undefined, noah)).row;
    assert.deepEqual([viewed.title, viewed.agentName, viewed.canEdit], ['Fictional Amara listing', 'Fictional Amara', false]);
    assert.ok((await api('listings', 'GET', undefined, noah)).rows.some(row => row.id === mine.id), 'everyone sees every listing');
    const refused = await api('listings/' + mine.id, 'PUT', listing('Changed by Noah'), noah, 403);
    assert.match(refused.error, /agents and managers/);
    await api('listings/' + older.id, 'PUT', listing('Changed by Noah'), noah, 403);
    await api('listings/assign', 'POST', { ids: [mine.id], ownerId: noah.id }, noah, 403);
    assert.equal((await api('listings/' + mine.id, 'GET', undefined, owner)).row.title, 'Fictional Amara listing');

    // A co-agent can edit, but only the listing agent or a manager changes who is on it.
    await api('listings/' + mine.id, 'PUT', listing('Fictional Amara listing', { coAgentIds: [noah.id] }), amara);
    assert.equal((await api('listings/' + mine.id, 'PUT', listing('Shared fictional listing'), noah)).record.title, 'Shared fictional listing');
    await api('listings/' + mine.id, 'PUT', listing('Shared fictional listing', { coAgentIds: [] }), noah, 403);

    // The agent filter matches the listing agent or a co-agent.
    const titles = async (agent, account = owner) => (await api('listings?agent=' + agent, 'GET', undefined, account)).rows.map(row => row.title).sort();
    assert.deepEqual(await titles(owner.id), ['Older fictional listing']);
    assert.deepEqual(await titles(amara.id), ['Shared fictional listing']);
    assert.deepEqual(await titles(noah.id), ['Shared fictional listing']);
    const page = await api('listings', 'GET', undefined, owner);
    assert.deepEqual([page.agency, page.canAssign], [true, true]);
    assert.deepEqual(page.agents.map(row => row.name), ['Fictional Amara', 'Fictional Noah', 'Fictional Owner']);
    assert.equal((await api('listings', 'GET', undefined, amara)).canAssign, false);
    await api('listings?agent=' + encodeURIComponent('<b>'), 'GET', undefined, owner, 400);

    // Managers edit any listing and reassign several at once.
    await api('listings/' + mine.id, 'PUT', listing('Shared fictional listing', { price: 1_350_000 }), owner);
    await api('listings/assign', 'POST', { ids: [older.id, mine.id], ownerId: 'not-a-member' }, owner, 400);
    const moved = await api('listings/assign', 'POST', { ids: [older.id, mine.id], ownerId: noah.id }, owner);
    assert.equal(moved.changed, 2);
    const after = (await api('listings/' + mine.id, 'GET', undefined, amara)).row;
    assert.deepEqual([after.ownerId, after.coAgentIds, after.canEdit], [noah.id, [], false], 'Amara is no longer on the listing');
    assert.deepEqual(await titles(noah.id), ['Older fictional listing', 'Shared fictional listing']);
    assert.equal((await api('listings', 'GET', undefined, owner)).listingTeam?.members, undefined, 'the page itself carries no team list');
    assert.equal((await api('workspace', 'GET', undefined, owner)).listingTeam.members.length, 3);

    // When an agent leaves, their listings are counted for the handover and keep their name until reassigned.
    assert.equal((await api('handover/' + noah.id, 'GET', undefined, owner)).listings, 2);
    await api('agency', 'POST', { action: 'remove-member', id: noah.id }, owner);
    const left = (await api('listings/' + mine.id, 'GET', undefined, owner)).row;
    assert.equal(left.agentName, 'Fictional Noah (former member)');
    assert.ok((await api('listings', 'GET', undefined, owner)).agents.some(row => row.id === noah.id && row.name === 'Fictional Noah (former member)'));
    assert.equal((await api('listings/assign', 'POST', { ids: [mine.id], ownerId: amara.id }, owner)).changed, 1);
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
