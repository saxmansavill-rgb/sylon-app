import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';

export const roles = ['owner', 'admin', 'agent'];
export const canManage = role => role === 'owner' || role === 'admin';

export function personalWorkspace(account) {
  return { id: account.workspaceId, name: 'Personal workspace', kind: 'personal', role: 'owner' };
}

export function accessibleWorkspaces(state, account) {
  const agencies = state.agencies.flatMap(agency => {
    const member = agency.members.find(row => row.accountId === account.id);
    return member ? [{ id: agency.id, name: agency.name, kind: 'agency', role: member.role }] : [];
  });
  return [personalWorkspace(account), ...agencies];
}

export function findAgency(state, id) {
  const agency = state.agencies.find(row => row.id === id);
  if (!agency) throw new HttpError(404, 'Agency not found.');
  return agency;
}

function manage(state, accountId, workspaceId) {
  const agency = findAgency(state, workspaceId);
  const actor = agency.members.find(member => member.accountId === accountId);
  if (!canManage(actor?.role)) throw new HttpError(403, 'Agency management access required.');
  return { agency, actor };
}

export function agencySummary(state, account, workspace) {
  if (workspace.kind !== 'agency') return null;
  const agency = findAgency(state, workspace.id);
  const manager = canManage(workspace.role);
  return {
    ...workspace,
    members: agency.members.flatMap(member => {
      const person = state.accounts.find(row => row.id === member.accountId && !row.revokedAt);
      return person ? [{ id: person.id, name: person.name, role: member.role, ...(manager ? { email: person.email, lastActiveAt: member.lastActiveAt ?? null } : {}) }] : [];
    }),
    teams: agency.teams,
    invites: manager ? state.invites.filter(row => row.workspaceId === workspace.id && row.expiresAt > Date.now())
      .map(({ email, role, expiresAt }) => ({ email, role, expiresAt: new Date(expiresAt).toISOString() })) : [],
    canManage: manager,
    canSetRoles: workspace.role === 'owner',
    accountId: account.id
  };
}

function nameField(value, label) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'Enter a ' + label + ' of 1 to 100 characters.');
  return name;
}

export function createAgency(state, accountId, data) {
  const agency = { id: randomUUID(), name: nameField(data.name, 'workspace name'), members: [{ accountId, role: 'owner' }], teams: [] };
  state.agencies.push(agency);
  return agency.id;
}

export function inviteRole(state, accountId, workspaceId, email, role) {
  const { agency, actor } = manage(state, accountId, workspaceId);
  if (role !== 'agent' && (role !== 'admin' || actor.role !== 'owner')) throw new HttpError(403, 'This role cannot be invited.');
  const existing = state.accounts.find(row => row.email === email);
  if (existing?.revokedAt) throw new HttpError(409, 'This account has been disabled by the operator.');
  if (existing && agency.members.some(member => member.accountId === existing.id)) throw new HttpError(409, 'This person is already a member.');
}

export function joinAgency(state, account, invite) {
  const agency = findAgency(state, invite.workspaceId);
  if (!agency.members.some(row => row.accountId === account.id)) agency.members.push({ accountId: account.id, role: invite.role });
  return agency.id;
}

export function updateAgency(state, accountId, workspaceId, data) {
  const { agency, actor } = manage(state, accountId, workspaceId);
  if (data.action === 'revoke-invite') {
    const invite = state.invites.find(row => row.workspaceId === workspaceId && row.email === data.email);
    if (!invite) throw new HttpError(404, 'Invite not found.');
    if (invite.role === 'admin' && actor.role !== 'owner') throw new HttpError(403, 'Only the owner can revoke this invite.');
    state.invites = state.invites.filter(row => row !== invite);
    return;
  }
  if (data.action === 'save-team' || data.action === 'remove-team') {
    const team = agency.teams.find(row => row.id === data.id);
    if (data.id && !team) throw new HttpError(404, 'Team not found.');
    if (data.action === 'remove-team') {
      if (!team) throw new HttpError(404, 'Team not found.');
      agency.teams = agency.teams.filter(row => row !== team);
      return;
    }
    const name = nameField(data.name, 'team name');
    const memberIds = Array.isArray(data.memberIds) ? [...new Set(data.memberIds)] : [];
    if (memberIds.some(id => !agency.members.some(row => row.accountId === id) || !state.accounts.some(row => row.id === id && !row.revokedAt))) {
      throw new HttpError(400, 'Choose current agency members for this team.');
    }
    if (agency.teams.some(row => row !== team && row.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'A team already uses this name.');
    if (team) Object.assign(team, { name, memberIds });
    else agency.teams.push({ id: randomUUID(), name, memberIds });
    return;
  }
  if (data.action !== 'set-role' && data.action !== 'remove-member') throw new HttpError(400, 'Choose an agency action.');
  const member = agency.members.find(row => row.accountId === data.id);
  if (!member) throw new HttpError(404, 'Member not found.');
  if (member.role === 'owner' || member.accountId === accountId || (actor.role !== 'owner' && (member.role !== 'agent' || data.action === 'set-role'))) {
    throw new HttpError(403, 'You cannot change this membership.');
  }
  if (data.action === 'set-role') {
    if (data.role !== 'admin' && data.role !== 'agent') throw new HttpError(400, 'Choose agent or admin.');
    member.role = data.role;
  } else {
    agency.members = agency.members.filter(row => row !== member);
    for (const team of agency.teams) team.memberIds = team.memberIds.filter(id => id !== member.accountId);
  }
  state.sessions = state.sessions.filter(row => row.accountId !== member.accountId || row.workspaceId !== workspaceId);
}
