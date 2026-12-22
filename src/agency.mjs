import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { actorFor, can, must, normalizeRole, roleLabels, roles } from './permissions.mjs';

export { roles };
// Members manage only roles below their own: an admin manages branch managers down, never another admin or the principal.
// Read-only sees every branch, so it ranks with branch managers: giving it out takes someone who already sees them all.
const rank = { principal: 5, admin: 4, 'branch-manager': 3, 'read-only': 3, 'team-leader': 2, agent: 1 };
export const assignableRoles = actor => actor.agency ? roles.filter(role => role !== 'principal' && rank[role] < rank[actor.role]) : [];

export function personalWorkspace(account) {
  return { id: account.workspaceId, name: 'Personal workspace', kind: 'personal', role: 'principal' };
}

// Agencies saved before F6 (branches and roles): the owner becomes the principal, and every member and team joins one
// branch named after the agency. The branch id is fixed so that every load agrees before the next save.
export function normalizeAgency(agency) {
  agency.teams ??= [];
  agency.branches ??= [];
  if (!agency.branches.length) {
    agency.branches.push({ id: agency.id + '-main', name: agency.name, tradingName: '', ffcNumber: '', address: '', phone: '', managerIds: [] });
  }
  const fallback = agency.branches[0].id;
  const known = new Set(agency.branches.map(branch => branch.id));
  for (const member of agency.members) {
    member.role = normalizeRole(member.role);
    if (!known.has(member.branchId)) member.branchId = fallback;
  }
  for (const team of agency.teams) if (!known.has(team.branchId)) team.branchId = fallback;
  return agency;
}

export function accessibleWorkspaces(state, account) {
  const agencies = state.agencies.flatMap(agency => {
    const member = agency.members.find(row => row.accountId === account.id);
    return member ? [{ id: agency.id, name: agency.name, kind: 'agency', role: normalizeRole(member.role), branchId: member.branchId ?? '' }] : [];
  });
  return [personalWorkspace(account), ...agencies];
}

export function findAgency(state, id) {
  const agency = state.agencies.find(row => row.id === id);
  if (!agency) throw new HttpError(404, 'Agency not found.');
  return agency;
}

const activeMembers = (state, agency) => agency.members.filter(member => state.accounts.some(row => row.id === member.accountId && !row.revokedAt));

// The permission actor for a member of this agency.
export function agencyActor(state, agency, accountId) {
  const member = agency.members.find(row => row.accountId === accountId);
  if (!member) throw new HttpError(403, 'Agency access required.');
  return actorFor({ id: accountId, role: member.role, agency: true, branches: agency.branches, teams: agency.teams,
    members: activeMembers(state, agency).map(row => ({ id: row.accountId, role: row.role, branchId: row.branchId })) });
}

const memberHolders = member => ({ members: [member.accountId], branchId: member.branchId });

export function agencySummary(state, account, workspace) {
  if (workspace.kind !== 'agency') return null;
  const agency = findAgency(state, workspace.id);
  const actor = agencyActor(state, agency, account.id);
  const roleChoices = assignableRoles(actor);
  const manageable = member => member.accountId !== account.id && rank[member.role] < rank[actor.role];
  return {
    ...workspace,
    roleLabels,
    members: activeMembers(state, agency).map(member => {
      const person = state.accounts.find(row => row.id === member.accountId);
      const holders = memberHolders(member);
      return { id: person.id, name: person.name, role: member.role, branchId: member.branchId,
        ...(can(actor, 'member.details', holders) ? { email: person.email, lastActiveAt: member.lastActiveAt ?? null } : {}),
        canSetRole: manageable(member) && can(actor, 'member.set-role', holders),
        canMove: manageable(member) && can(actor, 'member.move', holders),
        canRemove: manageable(member) && can(actor, 'member.remove', holders) };
    }),
    teams: agency.teams.map(team => ({ ...team, canEdit: can(actor, 'team.manage', { branchId: team.branchId }) })),
    branches: agency.branches.map(branch => ({ ...branch, canEdit: can(actor, 'branch.edit', { branchId: branch.id }) })),
    invites: state.invites.filter(row => row.workspaceId === workspace.id && row.expiresAt > Date.now() &&
      can(actor, 'member.invite', { branchId: row.branchId ?? agency.branches[0].id }))
      .map(({ email, role, branchId, expiresAt }) => ({ email, role: normalizeRole(role), branchId: branchId ?? agency.branches[0].id,
        expiresAt: new Date(expiresAt).toISOString(), canRevoke: roleChoices.includes(normalizeRole(role)) })),
    // What the signed-in member may offer: roles below their own, in branches they can reach.
    inviteRoles: can(actor, 'member.invite') ? roleChoices : [],
    inviteBranches: agency.branches.filter(branch => can(actor, 'member.invite', { branchId: branch.id })).map(branch => branch.id),
    teamBranches: agency.branches.filter(branch => can(actor, 'team.manage', { branchId: branch.id })).map(branch => branch.id),
    canCreateBranch: can(actor, 'branch.create'),
    canManage: can(actor, 'member.invite') || can(actor, 'team.manage'),
    canSetRoles: can(actor, 'member.set-role'),
    accountId: account.id
  };
}

function nameField(value, label) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'Enter a ' + label + ' of 1 to 100 characters.');
  return name;
}

function optionalText(value, label, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.trim().length > max) throw new HttpError(400, 'Enter a ' + label + ' of at most ' + max + ' characters.');
  return value.trim();
}

export function createAgency(state, accountId, data) {
  const agency = { id: randomUUID(), name: nameField(data.name, 'workspace name'), members: [{ accountId, role: 'principal' }], teams: [], branches: [] };
  state.agencies.push(normalizeAgency(agency));
  return agency.id;
}

function branchFor(agency, actor, id, action) {
  const branchId = id || (actor.branchId && agency.branches.some(row => row.id === actor.branchId) ? actor.branchId : agency.branches[0].id);
  if (!agency.branches.some(row => row.id === branchId)) throw new HttpError(400, 'Choose a branch.');
  must(actor, action, { branchId }, 'You can only do this in your own branch.');
  return branchId;
}

// Checks an invitation before it is stored; returns the branch it joins.
export function inviteRole(state, accountId, workspaceId, email, role, branchId) {
  const agency = findAgency(state, workspaceId);
  const actor = agencyActor(state, agency, accountId);
  must(actor, 'member.invite', undefined, 'Agency management access required.');
  if (!assignableRoles(actor).includes(role)) throw new HttpError(403, 'This role cannot be invited.');
  const branch = branchFor(agency, actor, branchId, 'member.invite');
  const existing = state.accounts.find(row => row.email === email);
  if (existing?.revokedAt) throw new HttpError(409, 'This account has been disabled by the operator.');
  if (existing && agency.members.some(member => member.accountId === existing.id)) throw new HttpError(409, 'This person is already a member.');
  // A new invitation replaces the pending one, so it takes someone who could have sent that one.
  const pending = state.invites.find(row => row.workspaceId === workspaceId && row.email === email && row.expiresAt > Date.now());
  if (pending && (!assignableRoles(actor).includes(normalizeRole(pending.role)) ||
      !can(actor, 'member.invite', { branchId: pending.branchId ?? agency.branches[0].id }))) {
    throw new HttpError(409, 'This person already has an invitation from someone else in your agency. Ask an admin to change it.');
  }
  return branch;
}

// Someone removed, demoted or moved keeps no pending invitation they could no longer send, such as one to their own other address.
export function dropInvitesFrom(state, agency, accountId) {
  const sender = agency.members.some(row => row.accountId === accountId) ? agencyActor(state, agency, accountId) : null;
  state.invites = state.invites.filter(row => row.workspaceId !== agency.id || row.invitedBy !== accountId || (sender &&
    assignableRoles(sender).includes(normalizeRole(row.role)) && can(sender, 'member.invite', { branchId: row.branchId ?? agency.branches[0].id })));
}

export function joinAgency(state, account, invite) {
  const agency = findAgency(state, invite.workspaceId);
  const branchId = agency.branches.some(row => row.id === invite.branchId) ? invite.branchId : agency.branches[0].id;
  if (!agency.members.some(row => row.accountId === account.id)) agency.members.push({ accountId: account.id, role: normalizeRole(invite.role), branchId });
  return agency.id;
}

function saveBranch(state, agency, actor, data) {
  const branch = agency.branches.find(row => row.id === data.id);
  if (data.id && !branch) throw new HttpError(404, 'Branch not found.');
  if (branch) must(actor, 'branch.edit', { branchId: branch.id }, 'You can only change your own branch.');
  else must(actor, 'branch.create', undefined, 'Only the principal and admins can add branches.');
  const name = nameField(data.name, 'branch name');
  if (agency.branches.some(row => row !== branch && row.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'A branch already uses this name.');
  const managerIds = Array.isArray(data.managerIds) ? [...new Set(data.managerIds)] : branch?.managerIds ?? [];
  const members = activeMembers(state, agency);
  if (managerIds.some(id => typeof id !== 'string' || !members.some(row => row.accountId === id && (!branch || row.branchId === branch.id)))) {
    throw new HttpError(400, 'Choose branch managers from the members of this branch.');
  }
  const details = { name, tradingName: optionalText(data.tradingName, 'trading name', 100), ffcNumber: optionalText(data.ffcNumber, 'FFC number', 40),
    address: optionalText(data.address, 'address', 300), phone: optionalText(data.phone, 'phone number', 40), managerIds };
  if (details.ffcNumber && !/^[\w ./-]+$/.test(details.ffcNumber)) throw new HttpError(400, 'Enter the FFC number as it appears on the certificate.');
  if (branch) Object.assign(branch, details);
  else agency.branches.push({ id: randomUUID(), ...details, managerIds: [] });
}

export function updateAgency(state, accountId, workspaceId, data) {
  const agency = findAgency(state, workspaceId);
  const actor = agencyActor(state, agency, accountId);
  if (data.action === 'save-branch') return saveBranch(state, agency, actor, data);
  if (data.action === 'remove-branch') {
    const branch = agency.branches.find(row => row.id === data.id);
    if (!branch) throw new HttpError(404, 'Branch not found.');
    must(actor, 'branch.delete', { branchId: branch.id }, 'Only the principal and admins can remove branches.');
    if (agency.branches.length === 1) throw new HttpError(409, 'An agency needs at least one branch.');
    if (agency.members.some(row => row.branchId === branch.id) || agency.teams.some(row => row.branchId === branch.id)) {
      throw new HttpError(409, 'Move this branch\'s members and teams to another branch first.');
    }
    agency.branches = agency.branches.filter(row => row !== branch);
    return;
  }
  if (data.action === 'revoke-invite') {
    const invite = state.invites.find(row => row.workspaceId === workspaceId && row.email === data.email);
    if (!invite) throw new HttpError(404, 'Invite not found.');
    must(actor, 'member.invite', { branchId: invite.branchId ?? agency.branches[0].id }, 'Agency management access required.');
    if (!assignableRoles(actor).includes(normalizeRole(invite.role))) throw new HttpError(403, 'Only the principal can revoke this invite.');
    state.invites = state.invites.filter(row => row !== invite);
    return;
  }
  if (data.action === 'save-team' || data.action === 'remove-team') {
    const team = agency.teams.find(row => row.id === data.id);
    if (data.id && !team) throw new HttpError(404, 'Team not found.');
    if (team) must(actor, 'team.manage', { branchId: team.branchId }, 'You can only manage teams in your own branch.');
    if (data.action === 'remove-team') {
      if (!team) throw new HttpError(404, 'Team not found.');
      agency.teams = agency.teams.filter(row => row !== team);
      return;
    }
    const branchId = branchFor(agency, actor, data.branchId ?? team?.branchId, 'team.manage');
    const name = nameField(data.name, 'team name');
    const memberIds = Array.isArray(data.memberIds) ? [...new Set(data.memberIds)] : [];
    const members = activeMembers(state, agency);
    if (memberIds.some(id => !members.some(row => row.accountId === id && row.branchId === branchId))) {
      throw new HttpError(400, 'Choose current members of this team\'s branch.');
    }
    if (agency.teams.some(row => row !== team && row.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'A team already uses this name.');
    if (team) Object.assign(team, { name, memberIds, branchId });
    else agency.teams.push({ id: randomUUID(), name, memberIds, branchId });
    return;
  }
  if (!['set-role', 'move-member', 'remove-member'].includes(data.action)) throw new HttpError(400, 'Choose an agency action.');
  const member = agency.members.find(row => row.accountId === data.id);
  if (!member) throw new HttpError(404, 'Member not found.');
  const action = { 'set-role': 'member.set-role', 'move-member': 'member.move', 'remove-member': 'member.remove' }[data.action];
  if (member.accountId === accountId || rank[member.role] >= rank[actor.role] || !can(actor, action, memberHolders(member))) {
    throw new HttpError(403, 'You cannot change this membership.');
  }
  if (data.action === 'set-role') {
    if (!roles.includes(data.role)) throw new HttpError(400, 'Choose a role.');
    if (!assignableRoles(actor).includes(data.role)) throw new HttpError(403, 'Choose a role below your own.');
    member.role = data.role;
  } else if (data.action === 'move-member') {
    const branchId = branchFor(agency, actor, data.branchId, 'member.move');
    if (branchId === member.branchId) return;
    member.branchId = branchId;
    for (const team of agency.teams) if (team.branchId !== branchId) team.memberIds = team.memberIds.filter(id => id !== member.accountId);
    for (const branch of agency.branches) branch.managerIds = branch.managerIds.filter(id => id !== member.accountId);
  } else {
    agency.members = agency.members.filter(row => row !== member);
    for (const team of agency.teams) team.memberIds = team.memberIds.filter(id => id !== member.accountId);
    for (const branch of agency.branches) branch.managerIds = branch.managerIds.filter(id => id !== member.accountId);
  }
  state.sessions = state.sessions.filter(row => row.accountId !== member.accountId || row.workspaceId !== workspaceId);
  dropInvitesFrom(state, agency, member.accountId);
}
