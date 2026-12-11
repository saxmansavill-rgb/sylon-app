// Listing agents (F5). Each listing has a listing agent (ownerId) and up to ten co-agents (coAgentIds).
// Everyone in the workspace can view every listing; the listing's agents edit it, branch managers their branch's
// listings, the principal and admins every listing (F6: permissions.mjs). A listing saved before F5 has no ownerId:
// its listing agent is the principal until someone saves it or a manager reassigns it.
import { HttpError } from './listing-details.mjs';
import { can, holdersOf, must, principalOf } from './permissions.mjs';

const maxCoAgents = 10;

// What the listing rules need to know about the person and their team, from the request's actor (permissions.mjs).
// Outside an agency (desktop, demo, a personal workspace) the one person is the principal and edits everything.
// `former` names people who still hold listings but have left the team.
export function listingTeam(actor, former = new Map()) {
  const members = actor.agency ? actor.members ?? [] : [{ id: actor.id, name: actor.id === 'local' ? 'You' : actor.members?.find(row => row.id === actor.id)?.name ?? 'You' }];
  const principal = principalOf(actor);
  return { actor, agency: Boolean(actor.agency), manage: can(actor, 'listing.assign'), principal,
    names: new Map(members.map(row => [row.id, row.name])),
    labels: new Map([...[...former].map(([id, name]) => [id, name + ' (former member)']), ...members.map(row => [row.id, row.name])]) };
}

// Everyone the Listings agent filter offers: current members, then anyone who has left but still holds listings.
export function listingAgentChoices(rows, team) {
  const held = new Set(rows.flatMap(row => [listingAgent(row, team), ...coAgents(row)]));
  const current = [...team.names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const left = [...held].filter(id => id && !team.names.has(id)).map(id => ({ id, name: team.labels.get(id) ?? 'Former member' }));
  return [...current, ...left.sort((a, b) => a.name.localeCompare(b.name))];
}

export const listingAgent = (row, team) => row.ownerId || team.principal;
const coAgents = row => Array.isArray(row.coAgentIds) ? row.coAgentIds : [];

export function canEditListing(row, team) {
  return can(team.actor, 'listing.edit', holdersOf.listing(row, team.actor));
}
const agentHolders = (row, team) => ({ members: [listingAgent(row, team)] });

// A listing as the page shows it: its agents, their names and whether this person may edit it.
export function listingAgentView(row, team) {
  const ownerId = listingAgent(row, team);
  const name = id => team.labels.get(id) ?? 'Former member';
  return { ownerId, coAgentIds: coAgents(row), agentName: ownerId ? name(ownerId) : '', coAgentNames: coAgents(row).map(name),
    canEdit: canEditListing(row, team) };
}

export function listingAgentMatches(row, agent, team) {
  return !agent || listingAgent(row, team) === agent || coAgents(row).includes(agent);
}

// The agents a saved listing keeps. Only managers choose or change the listing agent (an agent's new listing is
// theirs), within their reach; managers and the listing agent choose co-agents. Anyone named must be a current
// member, except someone already on the listing.
export function saveListingAgents(data, previous, team) {
  const { actor } = team;
  if (!team.agency) return { ownerId: actor.id, coAgentIds: [] };
  if (!previous) must(actor, 'listing.create', undefined, 'Read-only members cannot add listings.');
  const current = previous ? listingAgent(previous, team) : actor.id;
  const ownerId = data.ownerId === undefined || data.ownerId === '' ? current : data.ownerId;
  if (typeof ownerId !== 'string') throw new HttpError(400, 'Choose a listing agent from your team.');
  if (ownerId !== current) {
    if (!team.names.has(ownerId)) throw new HttpError(400, 'Choose a listing agent from your team.');
    if (!can(actor, 'listing.assign', { members: [current] }) || !can(actor, 'listing.assign', { members: [ownerId] })) {
      throw new HttpError(403, 'Only managers can change a listing\'s agent.');
    }
  }
  const before = previous ? coAgents(previous) : [];
  let coAgentIds = before;
  if (data.coAgentIds !== undefined) {
    if (!Array.isArray(data.coAgentIds) || data.coAgentIds.some(id => typeof id !== 'string')) throw new HttpError(400, 'Choose co-agents from your team.');
    coAgentIds = [...new Set(data.coAgentIds)];
  }
  coAgentIds = coAgentIds.filter(id => id !== ownerId);
  const changed = coAgentIds.length !== before.filter(id => id !== ownerId).length || coAgentIds.some(id => !before.includes(id));
  if (changed) {
    if (!can(actor, 'listing.co-agents', { members: [current] })) throw new HttpError(403, 'Only managers and the listing agent can change co-agents.');
    if (coAgentIds.some(id => !before.includes(id) && !team.names.has(id))) throw new HttpError(400, 'Choose co-agents from your team.');
    if (coAgentIds.length > maxCoAgents) throw new HttpError(400, 'A listing can have up to ' + maxCoAgents + ' co-agents.');
  }
  return { ownerId, coAgentIds };
}

// A manager moves listings to one listing agent in a single step. The new agent stops being a co-agent there.
export function reassignListings(state, data, team) {
  if (!team.agency || !team.manage) throw new HttpError(403, 'Only managers can reassign listings.');
  const reach = row => can(team.actor, 'listing.assign', agentHolders(row, team));
  const ids = data.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string')) {
    throw new HttpError(400, 'Choose between 1 and 500 listings.');
  }
  if (typeof data.ownerId !== 'string' || !team.names.has(data.ownerId)) throw new HttpError(400, 'Choose a listing agent from your team.');
  if (!can(team.actor, 'listing.assign', { members: [data.ownerId] })) throw new HttpError(403, 'Choose a listing agent in your branch.');
  const wanted = new Set(ids);
  const rows = state.listings.filter(row => wanted.has(row.id));
  if (rows.length !== wanted.size) throw new HttpError(404, 'Some of these listings could not be found. Reload and try again.');
  if (!rows.every(reach)) throw new HttpError(403, 'Some of these listings are outside your branch.');
  let changed = 0;
  for (const [index, row] of state.listings.entries()) {
    if (!wanted.has(row.id)) continue;
    const coAgentIds = coAgents(row).filter(id => id !== data.ownerId);
    if (row.ownerId === data.ownerId && coAgentIds.length === coAgents(row).length) continue;
    state.listings[index] = { ...row, ownerId: data.ownerId, coAgentIds };
    changed += 1;
  }
  return changed;
}
