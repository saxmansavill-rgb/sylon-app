// Leaving the hosted service: the owner closes an agency, or a person deletes their account
// (docs/leaving.md). Sylon never deletes anything in an agency's own database. These routes are answered before any
// workspace is opened, so they work when that database cannot be reached.
import { actorFor } from './permissions.mjs';
import { recordChanged } from './attachments.mjs';
import { announceHandOver } from './hand-over.mjs';

export function createDepartures({ workspaces, onboarding, notifier, eraseConverted, input, reply }) {
  const accounts = workspaces.accounts;
  const stop = id => {
    notifier?.detach(id);
    const work = workspaces.forgetWorkspace(id).catch(error => console.error('A closed workspace could not be stopped.', error.code ?? error.name));
    workspaces.backgroundWork.add(work);
    work.finally(() => workspaces.backgroundWork.delete(work));
  };

  const eraseSaved = async () => {
    await onboarding.eraseClosed().catch(error => console.error('Saved details of a closed agency are still to be erased.', error.code ?? error.name));
    await eraseConverted().catch(error => console.error('An earlier copy of the accounts is still to be erased.', error.code ?? error.name));
  };

  // As when a member is removed: their files and feature rows are told. An agency whose database cannot be reached
  // is skipped; its records simply keep pointing at someone who is no longer a member.
  async function memberGone(agencyId, id) {
    try {
      const context = await workspaces.get(agencyId);
      await context?.store.update(state => { recordChanged(state, { recordType: 'member', recordId: id, reason: 'archive', actor: actorFor({ id, agency: true }) }); });
    } catch (error) { console.error('A former member could not be recorded in a workspace.', error.code ?? error.name); }
  }

  return async function departures(request, response, method, pathname) {
    if (!accounts || !onboarding?.enabled) return false;
    if (method === 'GET' && pathname === '/api/account/leaving') {
      const { owned, ...facts } = accounts.leaving(request);
      reply(response, 200, { ...facts, owned: owned.filter(row => !row.unused || onboarding.hasDatabase(row.id)).map(row => row.name) });
      return true;
    }
    if (method === 'GET' && pathname === '/api/agency/hand-over') {
      const facts = accounts.handOverFacts(request);
      // Listings saved before listing agents existed show as the principal's, so they follow the role.
      const context = await workspaces.get(facts.id).catch(() => null);
      const unlisted = context?.store.snapshot().listings.filter(row => !row.ownerId && !row.deletedAt).length;
      reply(response, 200, { ...facts, unlistedListings: unlisted ?? null });
      return true;
    }
    if (method !== 'POST') return false;
    if (pathname === '/api/agency/hand-over') {
      const changed = await accounts.handOver(request, await input(request));
      await announceHandOver({ workspaces, notifier }, changed);
      reply(response, 200, { changed: true });
      return true;
    }
    if (pathname === '/api/agency/close') {
      const closed = await accounts.closeAgency(request, await input(request));
      stop(closed.id);
      // The agency is closed whatever happens here; anything left is erased at the next check or start.
      await eraseSaved();
      response.setHeader('Set-Cookie', accounts.sessionCookie(closed.token));
      reply(response, 200, { closed: true });
      return true;
    }
    if (pathname === '/api/account/delete') {
      const removed = await accounts.deleteAccount(request, await input(request), onboarding);
      await eraseSaved();
      for (const id of removed.agencies) await memberGone(id, removed.id);
      response.setHeader('Set-Cookie', accounts.clearCookie);
      reply(response, 200, { deleted: true });
      return true;
    }
    if (pathname === '/api/account/team') {
      const data = await input(request);
      await accounts.startTeam(request, typeof data.id === 'string' ? data.id : '');
      reply(response, 200, { changed: true });
      return true;
    }
    return false;
  };
}
