import { workLinks } from './work-http.mjs';
import { readFile } from 'node:fs/promises';
import { HttpError } from './listing-details.mjs';
import {
  canLogEmailReply, captureLead, captureWhatsApp, findSource, importForwardedLead, importInboundEmail, leadQueue, leadView, linkLeadContact, logContact, logEmailReply,
  parseForwardedLead, previewLead, sameContacts,
  recordTrackingConsent, rotateSourceKey, saveSource, settingsView, sourceFailure, verifySourceKey
} from './leads.mjs';
import { applyRoute, canAccessLead, canRemoveLead, canSeeLead, changeLeadDeletion, chooseRoute, reconcileRouting, setAvailability, takeLeadAction, timeline } from './lead-routing.mjs';
import { workspaceIdPattern } from './workspaces.mjs';
import { inboxActor, leadInboxThread } from './inbox.mjs';
import { answering, reachFor } from './reach.mjs';
import { can, holdersOf, must, sessionActor } from './permissions.mjs';
import { settleWorkflows } from './workflows.mjs';

const externalRoute = new RegExp('^/(lead-form|webhooks/leads)/(demo|' + workspaceIdPattern + ')/(' + workspaceIdPattern + ')(/info)?$');
const activityKinds = ['property_saved', 'property_viewed'];
const oneMinute = 60_000;
const rateLimit = new Map();

function allowSubmission(request, key) {
  const now = Date.now();
  for (const [entry, bucket] of rateLimit) if (bucket.until <= now) rateLimit.delete(entry);
  const sourceKey = 'source:' + key;
  const clientKey = sourceKey + ':' + (request.socket.remoteAddress ?? 'unknown');
  for (const [name, max] of [[sourceKey, 90], [clientKey, 30]]) {
    const previous = rateLimit.get(name);
    if ((previous?.count ?? 0) >= max || (!previous && rateLimit.size >= 2000)) {
      throw new HttpError(429, 'Too many enquiries. Please wait a minute before trying again.');
    }
    rateLimit.set(name, previous ? { ...previous, count: previous.count + 1 } : { count: 1, until: now + oneMinute });
  }
}

export function createLeadHttp({ workspaces, reply, input }) {
  const roster = id => workspaces.accounts?.routingRoster(id) ?? { members: [], teams: [] };
  const contextFor = id => id === 'demo' ? workspaces.local : workspaces.get?.(id);
  const sourceTypes = ['website', 'email', 'portal'];

  // Desktop and demo enquiries stay unattributed (an empty id), as they always were.
  function actor(session) {
    const current = sessionActor(session, roster(session?.workspace.id));
    return session ? current : { ...current, id: '' };
  }

  function settle(context, id) {
    return context.store.update(next => reconcileRouting(next, roster(id)));
  }

  async function external(request, response, pathname) {
    const match = pathname.match(externalRoute);
    if (!match) return false;
    const [, channel, id, sourceId, info] = match;
    const form = channel === 'lead-form';
    const context = await contextFor(id);
    if (!context) throw new HttpError(404, 'Lead source not found.');
    const workspace = context.store.snapshot();
    const source = findSource(workspace, sourceId, form ? ['website'] : sourceTypes);
    if (form && !source.enabled) throw new HttpError(404, 'Enquiry form not found.');
    if (form && request.method === 'GET') {
      if (info) {
        reply(response, 200, { label: source.label, listing: workspace.listings.find(row => row.id === source.listingId)?.title ?? '' });
      } else {
        const html = await readFile(new URL('../public/lead-form.html', import.meta.url));
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
        response.end(html);
      }
      return true;
    }
    if (request.method !== 'POST' || info) throw new HttpError(405, 'Method not allowed.');
    if (!form) verifySourceKey(source, request.headers.authorization);
    allowSubmission(request, id + ':' + sourceId);
    const data = await input(request, form ? 12_288 : 24_576);
    let receipt;
    let failure;
    await context.store.update(next => {
      if (id !== 'demo' && !workspaces.accounts.activeWorkspace(id)) throw new HttpError(404, 'Lead source not found.');
      const current = findSource(next, sourceId, form ? ['website'] : sourceTypes);
      if (!form) verifySourceKey(current, request.headers.authorization);
      const members = roster(id);
      const now = new Date();
      try {
        if (form) {
          receipt = captureLead(next, current, {
            externalId: data.externalId, name: data.name, email: data.email, phone: data.phone, type: data.type,
            message: data.message, consent: data.consent, campaign: data.campaign
          }, { actor: { id: '' }, roster: members, mode: 'public-form', now });
        } else if (current.kind === 'website') {
          if (data.kind === 'consent') receipt = recordTrackingConsent(next, current, data, now);
          else {
            if (!activityKinds.includes(data.kind)) throw new HttpError(400, 'Use this connection for consented property activity.');
            receipt = captureLead(next, current, data, { actor: { id: '' }, roster: members, mode: 'website-event', now });
          }
        } else {
          const event = current.kind === 'email'
            ? { ...parseForwardedLead(data.text), externalId: data.externalId, occurredAt: data.occurredAt, campaign: data.campaign }
            : data;
          receipt = captureLead(next, current, event, { actor: { id: '' }, roster: members, now });
        }
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        failure = error;
        sourceFailure(current, error.message, now);
      }
    });
    if (failure) throw failure;
    reply(response, receipt.duplicate ? 200 : 201, form ? { received: true } : receipt);
    return true;
  }

  async function scoped(request, response, { pathname, query, context, session, scopedUpdate, verifyScope }) {
    const match = pathname.match(/^\/api\/leads(?:\/([\w-]+))?$/);
    if (!match) return false;
    const part = match[1];
    const user = actor(session);
    const requireManager = (action = 'lead.settings') => must(user, action, undefined, 'Agency management access required.');
    if (request.method === 'GET') {
      if (part === 'settings') {
        requireManager();
        const data = context.store.snapshot();
        const settings = settingsView(data, user);
        const id = session?.workspace.id ?? 'demo';
        settings.sources = settings.sources.map(source => ({
          ...source,
          formPath: source.kind === 'website' ? '/lead-form/' + id + '/' + source.id : '',
          webhookPath: workspaces.mode !== 'desktop' && ['website', 'email', 'portal'].includes(source.kind) ? '/webhooks/leads/' + id + '/' + source.id : ''
        }));
        reply(response, 200, settings);
      } else {
        await settle(context, session?.workspace.id);
        verifyScope();
        const data = context.store.snapshot();
        const current = actor(session);
        if (part) {
          const lead = data.leads.find(row => row.id === part && (canSeeLead(row, current) || (row.deletedAt && canAccessLead(row, current) && canRemoveLead(row, current))));
          if (!lead) throw new HttpError(404, 'Enquiry not found.');
          // What this member may do with the enquiry (F6): the page shows only those controls.
          const holders = holdersOf.lead(lead, current);
          const reach = lead.deletedAt ? undefined : reachFor(data, current,
            { contact: data.contacts.find(row => row.id === lead.contactId), phones: [lead.phone], emails: [lead.email], answering: answering(lead) });
          reply(response, 200, { reach, lead: { ...leadView(lead), canRemove: canRemoveLead(lead, current),
            canWork: can(current, 'lead.edit', { members: [lead.ownerId] }), canAssign: can(current, 'lead.assign', holders), canRoute: can(current, 'lead.route', holders), canLogEmailReply: !lead.deletedAt && canLogEmailReply(data, lead), inboxThreadId: leadInboxThread(data, lead, inboxActor(session, current)) }, ...workLinks(data, 'leadId', lead.id, inboxActor(session, current)),
            members: current.members.map(member => ({ ...member, assignable: can(current, 'lead.assign', { members: [member.id] }) })), teams: current.teams });
        } else {
          const results = leadQueue(data, current, query.get('filter'), query);
          reply(response, 200, { ...results, members: current.members, teams: current.teams });
        }
      }
      return true;
    }
    if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const data = await input(request);
    let result;
    const now = new Date();
    if (part === 'duplicates') {
      // A POST so that numbers and addresses stay out of addresses and logs.
      must(user, 'lead.edit', { members: [user.id] }, 'Read-only members cannot add enquiries.');
      reply(response, 200, { matches: sameContacts(context.store.snapshot(), data, user) });
      return true;
    }
    if (part === 'preview') {
      requireManager();
      const state = context.store.snapshot();
      const source = findSource(state, data.sourceId);
      result = previewLead(state, source, data, user, now);
    } else if (part === 'settings') {
      requireManager();
      await scopedUpdate(next => {
        const current = actor(session);
        if (data.action === 'save-source') result = { source: saveSource(next, data, current) };
        else if (data.action === 'rotate-key') result = { key: rotateSourceKey(next, data.sourceId) };
        else if (data.action === 'availability') {
          setAvailability(next, data, current);
          result = { saved: true };
        } else throw new HttpError(400, 'Choose a lead setting.');
      });
    } else if (part === 'forwarded-email') {
      requireManager('lead.route');
      await scopedUpdate(next => {
        const current = actor(session);
        result = importForwardedLead(next, data.text, current, now);
        settleWorkflows(next, current, now);
      });
    } else if (part === 'whatsapp') {
      requireManager('lead.route');
      await scopedUpdate(next => {
        const current = actor(session);
        result = { leads: captureWhatsApp(next, data.threadIds, current, current) };
      });
    } else if (!part) {
      await scopedUpdate(next => {
        const current = actor(session);
        must(current, 'lead.edit', { members: [current.id] }, 'Read-only members cannot add enquiries.');
        result = captureLead(next, findSource(next, 'manual'), data, { actor: current, roster: current, now });
      });
    } else {
      await settle(context, session?.workspace.id);
      await scopedUpdate(next => {
        const current = actor(session);
        const lead = next.leads.find(row => row.id === part);
        if (!lead) throw new HttpError(404, 'Enquiry not found.');
        if (data.action === 'delete' || data.action === 'restore') changeLeadDeletion(lead, data, current, now);
        else if (lead.deletedAt) throw new HttpError(404, 'Enquiry not found.');
        else if (data.action === 'log-contact') {
          logContact(next, lead, data, current, now);
          settleWorkflows(next, current, now);
        }
        else if (data.action === 'log-email-reply') {
          logEmailReply(next, lead, current, now);
          settleWorkflows(next, current, now);
        }
        else if (data.action === 'link-contact') linkLeadContact(next, lead, data.contactId, current, now);
        else if (data.action === 'link-listing' || data.action === 'route-again') {
          must(current, 'lead.route', holdersOf.lead(lead, current), 'Agency management access required.');
          if (lead.status !== 'open' || lead.ownerId || lead.pool) throw new HttpError(409, 'Move this enquiry to manager review first.');
          if (data.action === 'link-listing') {
            const listing = next.listings.find(row => row.id === data.listingId);
            if (!listing) throw new HttpError(400, 'Choose a listing in this workspace.');
            Object.assign(lead, { listingId: listing.id, territory: listing.area, price: listing.price, listingMatch: 'Linked by a manager' });
            if (lead.reviewReason === 'Listing reference needs review') lead.reviewReason = '';
            timeline(lead, 'linked', 'Linked to a listing by a manager', current.id, now);
          } else {
            if (lead.reviewReason) throw new HttpError(409, 'Resolve the enquiry details before routing it again.');
            applyRoute(lead, chooseRoute(next, findSource(next, lead.sourceId), lead, current, now, true), 'rerouted', now, current.id);
          }
        } else takeLeadAction(next, lead, data, current, now);
        result = { lead: leadView(lead) };
      });
    }
    reply(response, (!part || part === 'forwarded-email') && !result.duplicate ? 201 : 200, result);
    return true;
  }

  async function inboundEmail(id, data) {
    const context = await contextFor(id);
    if (!context || !workspaces.accounts?.activeWorkspace(id)) return { ignored: true };
    let receipt;
    await context.store.update(next => {
      if (!workspaces.accounts.activeWorkspace(id)) return false;
      receipt = importInboundEmail(next, data, roster(id), new Date());
    });
    return receipt;
  }

  return {
    external, scoped, actor, inboundEmail,
    async settleAll(entries = workspaces.leadContexts()) {
      const all = await Promise.allSettled(entries.map(async ([id, context]) => settle(await context, id)));
      // A team whose database is away is skipped quietly: its own members are told what is wrong.
      for (const entry of all) if (entry.status === 'rejected' && !entry.reason.unavailable) console.error('Lead deadline check failed.', entry.reason.code ?? entry.reason.name);
    }
  };
}
