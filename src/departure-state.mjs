// The account registry changes for closing an agency and deleting an account (departures.mjs, accounts.mjs). Each
// runs inside one update of the registry, so it happens completely or not at all.
import { dropInvitesFrom } from './agency.mjs';
import { normalizeRole } from './permissions.mjs';

const isOwner = (agency, accountId) => agency.members.some(row => row.accountId === accountId && normalizeRole(row.role) === 'principal');

// Agencies this account is the only owner of. `unused` ones were never set up and have no one else in them.
export function ownedAgencies(state, accountId) {
  return state.agencies.filter(agency => isOwner(agency, accountId) && !agency.members.some(row => row.accountId !== accountId &&
    normalizeRole(row.role) === 'principal' && state.accounts.some(account => account.id === row.accountId && !account.revokedAt)))
    .map(agency => ({ id: agency.id, name: agency.name, unused: Boolean(agency.setupPending) && agency.members.length === 1 }));
}

// Everyone loses access, invitations stop, and only the id and the closing date stay. Members keep their accounts and
// their other agencies.
export function closeAgencyIn(state, id, at) {
  const agency = state.agencies.find(row => row.id === id);
  if (!agency) return;
  for (const account of state.accounts) {
    if (!agency.members.some(row => row.accountId === account.id)) continue;
    account.agencyClosedAt = at;
    if (account.lastWorkspaceId === id) delete account.lastWorkspaceId;
  }
  state.agencies = state.agencies.filter(row => row.id !== id);
  state.closedAgencies.push({ id, closedAt: at });
  state.invites = state.invites.filter(row => row.workspaceId !== id);
  state.sessions = state.sessions.filter(row => row.workspaceId !== id);
}

// Ends the account: its sessions, memberships and invitations go, and what stays is an identifier and a revocation
// record. Returns the agencies it left, so their records can treat it as a removed member.
export function removeAccountIn(state, accountId, at) {
  const account = state.accounts.find(row => row.id === accountId);
  for (const owned of ownedAgencies(state, accountId)) closeAgencyIn(state, owned.id, at);
  const left = [];
  for (const agency of state.agencies) {
    if (agency.members.some(row => row.accountId === accountId)) {
      left.push(agency.id);
      agency.members = agency.members.filter(row => row.accountId !== accountId);
      for (const team of agency.teams) team.memberIds = team.memberIds.filter(id => id !== accountId);
      for (const branch of agency.branches) branch.managerIds = branch.managerIds.filter(id => id !== accountId);
      agency.aiScopeRevision = (agency.aiScopeRevision ?? 0) + 1;
    }
    dropInvitesFrom(state, agency, accountId);
  }
  state.sessions = state.sessions.filter(row => row.accountId !== accountId);
  state.invites = state.invites.filter(row => row.email !== account.email);
  state.accounts = state.accounts.map(row => row === account
    ? { id: row.id, workspaceId: row.workspaceId, revokedAt: at, deletedAt: at } : row);
  return left;
}
