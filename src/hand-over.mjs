// Handing an agency to another member (docs/team-onboarding.md): the principal picks someone, who becomes the
// principal, and becomes an admin themselves. The change is one update of the account registry, so it runs in turn
// with every other change to membership and an agency always has exactly one principal. Records, teams and branches
// stay as they are.
import { dropInvitesFrom } from './agency.mjs';
import { recordActivity } from './history.mjs';
import { normalizeRole } from './permissions.mjs';

// Said of the principal who received an agency for this long afterwards.
const newsFor = 14 * 24 * 60 * 60 * 1000;

export function handOverIn(state, agency, fromId, toId, at) {
  for (const member of agency.members) if (normalizeRole(member.role) === 'principal') member.role = 'admin';
  agency.members.find(row => row.accountId === toId).role = 'principal';
  agency.handOver = { from: fromId, to: toId, at };
  agency.aiScopeRevision = (agency.aiScopeRevision ?? 0) + 1;
  // Only the principal invites admins, so the old principal's open admin invitations stop working.
  dropInvitesFrom(state, agency, fromId);
}

// What the new principal is told on their next visits: who handed the agency over, and when.
export function handOverNews(state, agency, accountId) {
  const last = agency?.handOver;
  if (!last || last.to !== accountId || !(Date.now() - Date.parse(last.at) < newsFor)) return null;
  if (!agency.members.some(row => row.accountId === accountId && normalizeRole(row.role) === 'principal')) return null;
  return { at: last.at, by: state.accounts.find(row => row.id === last.from)?.name || 'The previous principal' };
}

// After the change is saved: the agency's activity, the new principal's notification and both people's open pages.
// An agency whose database cannot be reached still changes hands; only these two records are missing.
export async function announceHandOver({ workspaces, notifier }, { id, name, from, to, fromName, at }) {
  try {
    const context = await workspaces.get(id);
    await context?.store.update(state => { recordActivity(state, { type: 'principal_changed', source: 'agency', recordId: to, actor: 'agent', actorId: from }); });
    await notifier?.notify(id, [{ memberId: to, type: 'agencyRole', key: 'principal:' + id + ':' + at, title: 'You are now the principal',
      body: fromName + ' handed ' + name + ' to you.', page: 'agency' }]);
  } catch (error) { console.error('A change of principal could not be recorded in the workspace.', error.code ?? error.name); }
  notifier?.tell(id, [from, to]);
}
