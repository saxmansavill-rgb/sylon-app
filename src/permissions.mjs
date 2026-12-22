// Who may do what (F6). One table of role × action → scope, read by can(actor, action, record).
// Scopes widen in order: none, own, team, branch, agency. A record answers "who holds it" through holders().
import { HttpError } from './listing-details.mjs';

export const roles = ['principal', 'admin', 'branch-manager', 'team-leader', 'agent', 'read-only'];
export const roleLabels = { principal: 'Principal', admin: 'Admin', 'branch-manager': 'Branch manager', 'team-leader': 'Team leader', agent: 'Agent', 'read-only': 'Read-only' };
// Workspaces saved before F6 called the principal "owner".
export const normalizeRole = role => role === 'owner' ? 'principal' : roles.includes(role) ? role : 'agent';

const scopes = ['none', 'own', 'team', 'branch', 'agency'];
// One row per action, one column per role in the order of `roles`. "-" means none.
function row(text) {
  const cells = text.trim().split(/\s+/).map(cell => cell === '-' ? 'none' : cell);
  if (cells.length !== roles.length || cells.some(cell => !scopes.includes(cell))) throw new Error('Bad permission row: ' + text);
  return Object.fromEntries(roles.map((role, index) => [role, cells[index]]));
}

// "Manager" today meant the owner or an admin. Branch managers now have those rights within their branch, team leaders see
// and reassign their team's work, and read-only members (compliance, accounts) see everything and change nothing.
export const table = {
  //                          principal admin   branch  team    agent   read-only
  'listing.view':       row('agency    agency  agency  agency  agency  agency'),
  'listing.create':     row('agency    agency  agency  agency  agency  -'),
  'listing.edit':       row('agency    agency  branch  own     own     -'),
  'listing.assign':     row('agency    agency  branch  -       -       -'),
  // Many listings at once, like contacts.
  'listing.import':     row('agency    agency  -       -       -       -'),
  // The listing agent and managers change co-agents (held by the listing agent alone).
  'listing.co-agents':  row('agency    agency  branch  own     own     -'),
  // Logged calls and notes are shared by the whole agency.
  'conversation.view':  row('agency    agency  agency  agency  agency  agency'),
  'conversation.edit':  row('agency    agency  agency  agency  agency  -'),
  'appointment.view':   row('agency    agency  branch  team    own     agency'),
  'appointment.edit':   row('agency    agency  branch  team    own     -'),
  'task.view':          row('agency    agency  branch  team    own     agency'),
  'task.edit':          row('agency    agency  branch  team    own     -'),
  'deal.view':          row('agency    agency  branch  team    own     agency'),
  'deal.edit':          row('agency    agency  branch  team    own     -'),
  'deal.documents':     row('agency    agency  branch  -       -       agency'),
  // Who work can be given to: agents keep work themselves; leaders hand it round their team; managers their branch.
  'work.assign':        row('agency    agency  branch  team    own     -'),
  'work.settings':      row('agency    agency  -       -       -       -'),
  'lead.view':          row('agency    agency  branch  team    own     agency'),
  'lead.edit':          row('agency    agency  branch  team    own     -'),
  'lead.delete':        row('agency    agency  branch  own     own     -'),
  'lead.assign':        row('agency    agency  branch  team    -       -'),
  'lead.route':         row('agency    agency  branch  -       -       -'),
  'lead.settings':      row('agency    agency  -       -       -       -'),
  // Every member sees the agency's contacts; their owners and managers change them.
  'contact.view':       row('agency    agency  agency  agency  agency  agency'),
  'contact.edit':       row('agency    agency  branch  own     own     -'),
  'contact.assign':     row('agency    agency  branch  -       -       -'),
  'contact.import':     row('agency    agency  -       -       -       -'),
  'contact.export':     row('agency    agency  -       -       -       agency'),
  'thread.view':        row('agency    agency  branch  team    own     agency'),
  'thread.edit':        row('agency    agency  branch  team    own     -'),
  // In an agency only the agent holding a chat replies in it, managers included.
  'thread.reply':       row('own       own     own     own     own     -'),
  'thread.team':        row('agency    agency  branch  -       -       -'),
  'channel.settings':   row('agency    agency  -       -       -       -'),
  'workflow.view':      row('agency    agency  branch  team    own     agency'),
  'workflow.manage':    row('agency    agency  -       -       -       -'),
  // Whose work a member can narrow a list to (F7): themselves, their team, their branch or everyone.
  'agent.filter':       row('agency    agency  branch  team    own     agency'),
  'activity.counts':    row('agency    agency  branch  team    own     agency'),
  'activity.export':    row('agency    agency  branch  -       -       agency'),
  'report.export':      row('agency    agency  branch  -       -       agency'),
  'list.share':         row('agency    agency  branch  -       -       -'),
  'handover.view':      row('agency    agency  branch  -       -       -'),
  'workspace.export':   row('agency    agency  -       -       -       -'),
  'ai.settings':        row('agency    agency  -       -       -       -'),
  'agency.setup':       row('agency    -       -       -       -       -'),
  'member.details':     row('agency    agency  branch  team    -       agency'),
  'member.invite':      row('agency    agency  branch  -       -       -'),
  'member.set-role':    row('agency    agency  branch  -       -       -'),
  'member.move':        row('agency    agency  -       -       -       -'),
  'member.remove':      row('agency    agency  branch  -       -       -'),
  'team.manage':        row('agency    agency  branch  -       -       -'),
  'branch.create':      row('agency    agency  -       -       -       -'),
  'branch.edit':        row('agency    agency  branch  -       -       -'),
  'branch.delete':      row('agency    agency  -       -       -       -')
};
// A feature (feature-registry.mjs) adds its own actions here, in the same six columns, so the one table still decides.
export function addAction(action, text) {
  const cells = row(text);
  if (Object.hasOwn(table, action) && JSON.stringify(table[action]) !== JSON.stringify(cells)) throw new Error('Permission already defined: ' + action);
  table[action] = cells;
}
// Anything a member might change at all: read-only members change nothing.
export const writes = actor => !actor.agency || actor.role !== 'read-only';

// The person making a request. Outside an agency (desktop, demo, a personal workspace) the one person is the principal.
export function actorFor({ id = 'local', role = 'principal', agency = false, members = [], teams = [], branches = [] } = {}) {
  const normalized = agency ? normalizeRole(role) : 'principal';
  const people = members.map(member => ({ ...member, role: normalizeRole(member.role) }));
  const me = people.find(member => member.id === id);
  const myTeams = teams.filter(team => team.memberIds?.includes(id));
  return {
    id, role: normalized, agency: Boolean(agency), members: people, teams, branches, memberIds: people.map(member => member.id),
    branchId: me?.branchId ?? '',
    teamIds: myTeams.map(team => team.id),
    teamMates: new Set([id, ...myTeams.flatMap(team => team.memberIds ?? [])])
  };
}

// The actor for a signed-in request (roster: members, teams and branches), or the one local person on desktop and demo.
export function sessionActor(session, roster = {}) {
  if (!session) return actorFor({ id: 'local' });
  return actorFor({ id: session.account.id, role: session.workspace.role, agency: session.workspace.kind === 'agency',
    members: roster.members ?? [], teams: roster.teams ?? [], branches: roster.branches ?? [] });
}

const memberBranch = (actor, id) => actor.members.find(member => member.id === id)?.branchId ?? '';
const teamBranch = (actor, teamId) => actor.teams.find(team => team.id === teamId)?.branchId ?? '';

// holders: { members: [account ids], also, teamId, branchId, open }. `members` place the record in a team and branch;
// `also` reach it only themselves (whoever logged an enquiry); `open` marks work any member may pick up.
export function withinScope(actor, scope, holders = {}) {
  if (scope === 'agency') return true;
  if (scope === 'none') return false;
  const members = (holders.members ?? []).filter(Boolean);
  if (holders.open) return true;
  if (members.includes(actor.id) || (holders.also ?? []).includes(actor.id)) return true;
  if (scope === 'own') return false;
  if (members.some(id => actor.teamMates.has(id)) || (holders.teamId && actor.teamIds.includes(holders.teamId))) return true;
  if (scope === 'team') return false;
  return Boolean(actor.branchId) && (members.some(id => memberBranch(actor, id) === actor.branchId) ||
    (holders.teamId && teamBranch(actor, holders.teamId) === actor.branchId) || holders.branchId === actor.branchId);
}

export function scopeOf(actor, action) {
  const rule = table[action];
  if (!rule) throw new Error('Unknown permission: ' + action);
  return actor.agency ? rule[actor.role] : 'agency';
}

// can(actor, action) asks about the action anywhere in reach (to show or hide a control); with a record it asks about that record.
export function can(actor, action, holders) {
  const scope = scopeOf(actor, action);
  if (holders === undefined) return scope !== 'none';
  return withinScope(actor, scope, holders);
}

export function must(actor, action, holders, message = 'You do not have access to do this.', status = 403) {
  if (!can(actor, action, holders)) throw new HttpError(status, message);
}

// Who holds each kind of record. A team-assigned record with no owner is held by every member of that team.
const teamMembersOf = (actor, teamId) => actor.teams.find(team => team.id === teamId)?.memberIds ?? [];
export const principalOf = actor => actor.agency ? actor.members.find(member => member.role === 'principal')?.id ?? '' : actor.id;
export const holdersOf = {
  // A listing saved before F5 has no listing agent: it is the principal's.
  listing: (row, actor) => ({ members: [row.ownerId || principalOf(actor), ...(Array.isArray(row.coAgentIds) ? row.coAgentIds : [])] }),
  listingAgent: (row, actor) => ({ members: [row.ownerId || principalOf(actor)] }),
  // Tasks and deals belong to their owner; an unowned one only to managers.
  work: row => ({ members: [row.ownerId] }),
  // Unowned appointments and contacts are open to every member.
  appointment: row => row.ownerId ? { members: [row.ownerId] } : { open: true },
  contact: row => row.ownerId ? { members: [row.ownerId] } : { open: true },
  // An enquiry sits with its agent, else its pool's team, else whoever logged it; the logger always keeps sight of it.
  lead: (row, actor) => row.ownerId ? { members: [row.ownerId], also: [row.createdBy] }
    : row.pool ? { members: teamMembersOf(actor, row.pool.teamId), teamId: row.pool.teamId, also: [row.createdBy] }
    : { members: [row.createdBy] },
  // A chat with an agent is theirs; with only a team it is the team's; with neither, anyone may pick it up.
  thread: ({ ownerId, teamId }, actor) => ownerId ? { members: [ownerId], teamId } : teamId ? { members: teamMembersOf(actor, teamId), teamId } : { open: true },
  member: id => ({ members: [id] })
};

// For steps the app takes on someone's behalf (a stage checklist making tasks for the deal's people): full reach.
export const fullAccess = actor => ({ ...actor, role: 'principal' });

// The members a list can be narrowed to (F7), and a check on the one a request names.
export const filterAgents = actor => actor.agency ? actor.members.filter(member => can(actor, 'agent.filter', { members: [member.id] })) : [];
export function agentFilter(actor, value) {
  if (!value) return '';
  if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value)) throw new HttpError(400, 'Choose a valid agent.');
  if (!filterAgents(actor).some(member => member.id === value)) throw new HttpError(403, 'You can only narrow lists to people within your reach.');
  return value;
}

// The roles and scopes a signed-in member has, for the app to show or hide controls.
export function permissionsFor(actor) {
  return Object.fromEntries(Object.keys(table).map(action => [action, scopeOf(actor, action)]));
}
