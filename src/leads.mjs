import { addWorkflowEvent } from './workflows.mjs';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { actorFor, agentFilter, can, holdersOf, must, writes } from './permissions.mjs';
import { canReadThread } from './inbox.mjs';
import { pageOf, pageSizes } from './paging.mjs';
import { recordChanged } from './attachments.mjs';
import { normalizePhone, normalizeEmail, saveContact } from './contacts.mjs';
import { applyRoute, canAccessLead, canRemoveLead, canSeeLead, chooseRoute, distribution, enquiryTypes, integer, leadKinds, leadText, matchingRule, routingRule, timeline } from './lead-routing.mjs';

const channels = ['website', 'email', 'portal'];
// Where an enquiry someone types in came from. Plain labels: none of them is a connection to anything.
export const enquirySources = ['Property24', 'Private Property', 'Website', 'Show day', 'Walk-in', 'Phone', 'WhatsApp', 'Referral', 'Other'];
const campaignFields = ['source', 'medium', 'campaign', 'term', 'content'];
const emptyHealth = () => ({ received: 0, duplicates: 0, failed: 0, lastReceivedAt: null, lastFailureAt: null, lastFailure: '' });
const digest = value => createHash('sha256').update(value).digest('hex');
const defaults = [
  { id: 'manual', label: 'Manual enquiry', kind: 'manual' },
  { id: 'whatsapp', label: 'WhatsApp', kind: 'whatsapp' }
];
const newSource = source => ({
  ...source, enabled: true, listingId: '', responseMinutes: 30, rules: [], fallback: { mode: 'queue' }, health: emptyHealth()
});

export function normalizeLeads(workspace) {
  workspace.leads ??= [];
  workspace.leadSources ??= defaults.map(newSource);
  workspace.leadAvailability ??= {};
  workspace.leadRotation ??= {};
  workspace.leadConsent ??= {};
  workspace.leadConsentReceipts ??= [];
}

export function findSource(workspace, id, kinds) {
  const source = workspace.leadSources.find(row => row.id === id && (!kinds || kinds.includes(row.kind)));
  if (!source) throw new HttpError(404, 'Lead source not found.');
  return source;
}

function redactSource(source) {
  const { keyHash, ...safe } = source;
  return { ...safe, connected: Boolean(keyHash) };
}

export function saveSource(workspace, data, roster) {
  const existing = data.id ? findSource(workspace, data.id) : null;
  const kind = existing?.kind ?? data.kind;
  if (!existing && !channels.includes(kind)) throw new HttpError(400, 'Choose website, email or approved portal.');
  if (data.version !== undefined && existing && sourceVersion(existing) !== data.version) {
    throw new HttpError(409, 'This source changed. Reload it before saving your settings.');
  }
  const label = leadText(data.label, 'source name', 100, true);
  const enabled = data.enabled !== false;
  const listingId = leadText(data.listingId, 'listing reference', 80);
  if (listingId && !workspace.listings.some(row => row.id === listingId)) throw new HttpError(400, 'Choose a listing in this workspace.');
  if (kind === 'portal' && enabled && data.approved !== true) throw new HttpError(400, 'Confirm the portal has authorised this connection.');
  const rules = data.rules ?? [];
  if (!Array.isArray(rules) || rules.length > 30) throw new HttpError(400, 'Set up to 30 rules per source.');
  const normalized = rules.map(row => routingRule(row, roster));
  if (new Set(normalized.map(row => row.id)).size !== normalized.length) throw new HttpError(400, 'Use distinct routing rules.');
  if (!existing && workspace.leadSources.length >= 40) throw new HttpError(400, 'This workspace has reached its lead source limit.');
  const source = {
    id: existing?.id ?? randomUUID(), kind, label, enabled, listingId, rules: normalized,
    fallback: distribution(data.fallback, roster), responseMinutes: integer(data.responseMinutes ?? 30, 'response target in minutes', 1, 10080),
    health: existing?.health ?? emptyHealth(),
    ...(existing?.keyHash ? { keyHash: existing.keyHash } : {})
  };
  if (existing) Object.assign(existing, source);
  else workspace.leadSources.push(source);
  return sourceView(source);
}

function sourceVersion({ health, keyHash, ...settings }) {
  return digest(JSON.stringify(settings));
}

function sourceView(source) {
  return { ...redactSource(source), version: sourceVersion(source) };
}

export function settingsView(workspace, roster) {
  return { sources: workspace.leadSources.map(sourceView), availability: workspace.leadAvailability, ...roster };
}

export function rotateSourceKey(workspace, id) {
  const source = findSource(workspace, id, channels);
  const key = randomBytes(32).toString('base64url');
  source.keyHash = digest(key);
  return key;
}

export function verifySourceKey(source, authorization) {
  const key = typeof authorization === 'string' && authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!source.enabled || !source.keyHash || !/^[A-Za-z0-9_-]{43}$/.test(key) ||
      !timingSafeEqual(Buffer.from(source.keyHash, 'hex'), Buffer.from(digest(key), 'hex'))) {
    throw new HttpError(403, 'Lead source credentials are invalid or disabled.');
  }
}

function eventTime(value, now) {
  if (value === undefined || value === '') return now.toISOString();
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(timestamp) || timestamp > now.valueOf() + 5 * 60_000) throw new HttpError(400, 'Use a valid event timestamp.');
  return new Date(timestamp).toISOString();
}

function prepare(workspace, source, data, mode, now) {
  const kind = data.kind ?? 'enquiry';
  if (!leadKinds.includes(kind) || (kind !== 'enquiry' && mode !== 'website-event')) throw new HttpError(400, 'This event type is unavailable for the source.');
  const type = data.type || 'Other';
  if (!enquiryTypes.includes(type)) throw new HttpError(400, 'Choose a valid enquiry type.');
  const externalId = leadText(data.externalId, 'event ID', 160, true);
  if (!/^[\w.:-]+$/.test(externalId)) throw new HttpError(400, 'Use a valid event ID.');
  const defaultListing = kind === 'enquiry' ? source.listingId : '';
  const listingRef = leadText(defaultListing || data.listingId, 'listing reference', 100);
  const listing = workspace.listings.find(row => row.id === listingRef);
  const rawTags = data.tags ?? [];
  if (!Array.isArray(rawTags) || rawTags.length > 20) throw new HttpError(400, 'Use at most 20 enquiry tags.');
  const tags = [...new Set(rawTags.map(tag => leadText(tag, 'tag', 35)).filter(Boolean))];
  const campaign = Object.fromEntries(campaignFields.flatMap(key => {
    const value = leadText(data.campaign?.[key], 'campaign ' + key, 100);
    return value ? [[key, value]] : [];
  }));
  return {
    externalId, kind, type, tags, campaign, occurredAt: eventTime(data.occurredAt, now),
    listingId: listing?.id ?? '', listingMatch: listing ? (defaultListing ? 'Source listing' : 'Listing reference') : (listingRef ? 'Unmatched listing reference' : 'No listing supplied'),
    listingReference: listingRef, territory: listing?.area ?? leadText(data.territory, 'territory', 120), price: listing?.price ?? null
  };
}

function identifyContact(workspace, data, mode) {
  if (mode === 'website-event') return { contact: workspace.contacts.find(row => row.id === data.contactId && !row.archivedAt), name: '', phone: '', email: '' };
  const name = leadText(data.name, 'name', 100);
  const phone = normalizePhone(data.phone);
  const email = normalizeEmail(data.email);
  if (data.contactId && mode === 'manual') {
    const contact = workspace.contacts.find(row => row.id === data.contactId && !row.archivedAt);
    if (!contact) throw new HttpError(400, 'Choose an active contact in this workspace.');
    return { contact, name, phone, email };
  }
  const matches = workspace.contacts.filter(row => !row.mergedInto &&
    ((phone && row.phones.includes(phone)) || (email && row.emails.includes(email))));
  return {
    contact: matches.length === 1 && !matches[0].archivedAt ? matches[0] : null, name, phone, email,
    reviewReason: matches.length > 1 ? 'More than one contact matches these details' :
      matches.length === 1 && matches[0].archivedAt ? 'The matching contact is archived' : ''
  };
}

export function captureLead(workspace, source, data, { actor, roster, mode = source.kind, now = new Date() }) {
  if (!source.enabled) throw new HttpError(409, 'This lead source is disabled.');
  const fields = prepare(workspace, source, data, mode, now);
  const existing = workspace.leads.find(row => row.sourceId === source.id && row.externalId === fields.externalId);
  if (existing) {
    source.health.duplicates += 1;
    return { id: existing.id, duplicate: true };
  }

  const identity = identifyContact(workspace, data, mode);
  const message = leadText(data.message, 'enquiry message', 2000);
  const chosen = mode === 'manual' ? leadText(data.source, 'source', 40) : '';
  if (chosen && !enquirySources.includes(chosen)) throw new HttpError(400, 'Choose where the enquiry came from.');
  const anonymousForm = mode === 'public-form';
  if (anonymousForm && (!identity.name || (!identity.phone && !identity.email))) {
    throw new HttpError(400, 'Enter your name and a phone number or email address.');
  }
  if (anonymousForm && data.consent !== true) throw new HttpError(400, 'Confirm that the agency may contact you about this enquiry.');
  const granted = mode === 'website-event' && verifyTracking(workspace, source, data, identity.contact, fields.occurredAt);
  if (mode === 'website-event' && (!granted || !fields.listingId || fields.kind === 'enquiry')) {
    throw new HttpError(403, 'Property activity requires a registered contact, an exact listing and active consent.');
  }

  let contact = identity.contact;
  const reviewReason = data.unparsed ? 'Unrecognised or incomplete forwarded enquiry' :
    identity.reviewReason || (!contact && !identity.name ? 'Contact details need review' : '') ||
    (fields.listingReference && !fields.listingId ? 'Listing reference needs review' : '');
  let createdContact = false;
  if (!contact && !reviewReason) {
    contact = saveContact(workspace, null, {
      name: identity.name, phones: identity.phone ? [identity.phone] : [], emails: identity.email ? [identity.email] : [],
      source: chosen || source.label, kind: fields.type
      // The enquiry's own contact is made on the agency's behalf, whoever (or whatever) logged it.
    }, { ...actorFor({ id: actor.id }), memberIds: roster.members.map(row => row.id) }, () => true);
    if (mode === 'whatsapp') contact.whatsappIntakeThreadId = data.whatsappThreadId;
    createdContact = true;
  }
  const time = now.toISOString();
  const lead = {
    ...fields, id: randomUUID(), sourceId: source.id, source: chosen || source.label, channel: source.kind, ...(chosen ? { sourceChosen: true } : {}),
    contactId: contact?.id ?? '', name: contact?.name ?? identity.name, phone: identity.phone, email: identity.email, message,
    consent: { contactAboutEnquiry: anonymousForm || data.consent === true, tracking: Boolean(granted) },
    ...(mode === 'whatsapp' ? { whatsappThreadId: data.whatsappThreadId } : {}),
    reviewReason, createdBy: actor.id || '', receivedAt: time,
    responseDueAt: new Date(now.valueOf() + source.responseMinutes * 60_000).toISOString(),
    status: 'open', history: []
  };
  let result = chooseRoute(workspace, source, lead, roster, now, true);
  // An agent keeps the enquiry they typed in themselves; someone who can assign leads leaves it for review as before.
  if (mode === 'manual' && !reviewReason && !result.ownerId && !result.pool && !matchingRule(source, lead) && actor.agency && !can(actor, 'lead.assign')) {
    result = { ownerId: actor.id, reason: 'Logged by the agent' };
  }
  applyRoute(lead, result, 'received', now, actor.id);
  if (createdContact) contact.ownerId = lead.ownerId;
  workspace.leads.unshift(lead);
  if (!lead.reviewReason) addWorkflowEvent(workspace, {
    trigger: lead.kind === 'enquiry' ? 'lead-arrived' : 'property-activity', leadId: lead.id,
    contactId: lead.contactId, ownerId: lead.ownerId, at: lead.receivedAt
  });
  source.health.received += 1;
  source.health.lastReceivedAt = time;
  return { id: lead.id, duplicate: false };
}

export function sourceFailure(source, reason, now = new Date()) {
  source.health.failed += 1;
  source.health.lastFailureAt = now.toISOString();
  source.health.lastFailure = reason;
}

export function previewLead(workspace, source, data, roster, now = new Date()) {
  if (!source.enabled) return { reason: 'Source is disabled' };
  const fields = prepare(workspace, source, { ...data, externalId: 'preview' }, 'website-event', now);
  if (fields.listingReference && !fields.listingId) fields.reviewReason = 'Listing reference needs review';
  if (fields.price === null && data.samplePrice != null) fields.price = integer(data.samplePrice, 'sample listing price', 0, 1_000_000_000_000);
  return chooseRoute(workspace, source, fields, roster, now);
}

function consentKey(sourceId, contactId) {
  return sourceId + ':' + contactId;
}

function verifyTracking(workspace, source, data, contact, occurredAt) {
  const grant = contact && workspace.leadConsent[consentKey(source.id, contact.id)];
  return grant?.allowed && grant.subject === data.subject && occurredAt >= grant.at;
}

export function recordTrackingConsent(workspace, source, data, now = new Date()) {
  const contact = workspace.contacts.find(row => row.id === data.contactId && !row.archivedAt);
  const subject = leadText(data.subject, 'verified website account reference', 100, true);
  const externalId = leadText(data.externalId, 'event ID', 160, true);
  if (!contact || typeof data.allowed !== 'boolean' || !/^[\w.:-]+$/.test(externalId)) throw new HttpError(400, 'Use a registered contact and an explicit consent choice.');
  const receipt = source.id + ':' + externalId;
  if (workspace.leadConsentReceipts.includes(receipt)) {
    source.health.duplicates += 1;
    return { duplicate: true };
  }
  const key = consentKey(source.id, contact.id);
  const current = workspace.leadConsent[key];
  const at = eventTime(data.occurredAt, now);
  if (data.allowed && Object.entries(workspace.leadConsent).some(([other, grant]) =>
    other !== key && other.startsWith(source.id + ':') && grant.allowed && grant.subject === subject)) {
    throw new HttpError(409, 'This website account is already linked to another contact.');
  }
  workspace.leadConsentReceipts.push(receipt);
  if (!current || at > current.at || (at === current.at && !data.allowed)) {
    workspace.leadConsent[key] = { subject, allowed: data.allowed, at };
  }
  source.health.received += 1;
  source.health.lastReceivedAt = now.toISOString();
  return { duplicate: false };
}

export function parseForwardedLead(text) {
  const message = leadText(text, 'forwarded message', 12000, true);
  const unparsed = { unparsed: true, message: message.slice(0, 2000) };
  const fields = {};
  for (const line of message.split(/\r?\n/)) {
    const match = /^(Name|Email|Phone|Listing ID|Enquiry type|Message)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (Object.hasOwn(fields, key)) return unparsed;
    fields[key] = match[2].trim();
  }
  if (!fields.name || (!fields.email && !fields.phone)) return unparsed;
  try {
    normalizePhone(fields.phone);
    normalizeEmail(fields.email);
  } catch (error) {
    if (error instanceof HttpError) return unparsed;
    throw error;
  }
  return {
    name: fields.name.slice(0, 100), email: fields.email, phone: fields.phone, listingId: fields['listing id']?.slice(0, 100),
    type: enquiryTypes.find(type => type.toLowerCase() === fields['enquiry type']?.toLowerCase()) ?? 'Other',
    message: fields.message?.slice(0, 2000)
  };
}

export function importForwardedLead(workspace, text, actor, now) {
  const parsed = parseForwardedLead(text);
  const id = 'manual-forwarded-email';
  let source = workspace.leadSources.find(row => row.id === id);
  if (!source) {
    source = newSource({ id, label: 'Forwarded email', kind: 'email' });
    workspace.leadSources.push(source);
  }
  const externalId = digest(text.replace(/\r\n/g, '\n').trim());
  return captureLead(workspace, source, { ...parsed, externalId }, { actor, roster: actor, now });
}

// Email that reached the team's private forwarding address. Unreadable details go to manager review, never lost.
export function importInboundEmail(workspace, data, roster, now) {
  const id = 'inbound-email';
  let source = workspace.leadSources.find(row => row.id === id);
  if (!source) {
    source = newSource({ id, label: 'Email inbox', kind: 'email' });
    workspace.leadSources.push(source);
  }
  if (!source.enabled) return { ignored: true };
  const base = { externalId: data.externalId, occurredAt: data.occurredAt };
  try {
    return captureLead(workspace, source, { ...data.lead, ...base }, { actor: { id: '' }, roster, now });
  } catch (error) {
    if (!(error instanceof HttpError) || data.lead.unparsed) throw error;
    return captureLead(workspace, source, { unparsed: true, message: data.lead.message, ...base }, { actor: { id: '' }, roster, now });
  }
}

export function canLogEmailReply(workspace, lead) {
  return lead.kind === 'enquiry' && workspace.contacts.some(row => row.id === lead.contactId && !row.archivedAt && row.emails.length);
}

export function logEmailReply(workspace, lead, actor, now) {
  if (!canSeeLead(lead, actor)) throw new HttpError(404, 'Enquiry not found.');
  must(actor, 'lead.edit', holdersOf.lead(lead, actor), 'You can view this enquiry but not change it.');
  if (!canLogEmailReply(workspace, lead)) throw new HttpError(409, 'Link a contact with an email address first.');
  const at = now.toISOString();
  lead.lastEmailReplyAt = at;
  timeline(lead, 'email-reply', 'Email reply recorded', actor.id, now);
}

// The person says they have been in touch. It counts as the first answer; the enquiry stays open until marked worked.
export function logContact(workspace, lead, data, actor, now) {
  if (!canSeeLead(lead, actor)) throw new HttpError(404, 'Enquiry not found.');
  must(actor, 'lead.edit', holdersOf.lead(lead, actor), 'You can view this enquiry but not change it.');
  if (!['WhatsApp', 'Email', 'Phone', 'Other'].includes(data.channel)) throw new HttpError(400, 'Choose how you got in touch.');
  if (!lead.firstResponseAt) {
    lead.firstResponseAt = now.toISOString();
    lead.firstResponseOwnerId = actor.id;
  }
  timeline(lead, 'contacted', 'Contacted by ' + (data.channel === 'Other' ? 'another way' : data.channel === 'Phone' ? 'phone' : data.channel), actor.id, now);
}

// Contacts that already have this number or address, among those this person may see.
export function sameContacts(workspace, data, actor) {
  const read = (normalize, value) => {
    try { return normalize(value); } catch (error) { if (error instanceof HttpError) return ''; throw error; }
  };
  const phone = read(normalizePhone, data.phone);
  const email = read(normalizeEmail, data.email);
  if (!phone && !email) return [];
  return workspace.contacts.filter(row => !row.mergedInto && ((phone && row.phones.includes(phone)) || (email && row.emails.includes(email))) &&
    can(actor, 'contact.view', holdersOf.contact(row))).slice(0, 3)
    .map(row => ({ id: row.id, name: row.name, archived: Boolean(row.archivedAt),
      by: [phone && row.phones.includes(phone) && 'phone number', email && row.emails.includes(email) && 'email address'].filter(Boolean).join(' and ') }));
}

export function captureWhatsApp(workspace, ids, actor, roster) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50 || ids.some(id => typeof id !== 'string')) throw new HttpError(400, 'Choose 1 to 50 WhatsApp chats.');
  const source = findSource(workspace, 'whatsapp');
  return [...new Set(ids)].map(id => {
    const thread = workspace.whatsappThreads.find(row => row.id === id && !row.excluded && row.brainAccess === 'approved' && canReadThread(row, actor));
    const message = thread?.messages.findLast(row => row.direction === 'incoming');
    if (!message) throw new HttpError(400, 'Choose chats approved for Sylon with an inbound message.');
    return captureLead(workspace, source, {
      name: thread.contact, phone: thread.sender, listingId: thread.listingId, externalId: digest(thread.id + ':' + message.id),
      occurredAt: message.at, whatsappThreadId: thread.id
    }, { actor, roster, mode: 'whatsapp' });
  });
}

// Excluding a chat also removes the contact made from it, unless work has been recorded on them since: an ID copy or
// FICA file has to stay where it can be opened and deleted.
export function removeWhatsAppLeads(workspace, threadId) {
  if (!workspace.leads) return;
  workspace.leads = workspace.leads.filter(row => row.whatsappThreadId !== threadId);
  const linked = new Set([...[...workspace.leads, ...workspace.conversations, ...workspace.deals ?? []].map(row => row.contactId),
    ...(workspace.attachments ?? []).filter(row => row.recordType === 'contact').map(row => row.recordId),
    ...(workspace.ficaFiles ?? []).map(row => row.id), ...(workspace.mandates ?? []).map(row => row.sellerId)]);
  const remove = new Set(workspace.contacts.filter(row => row.whatsappIntakeThreadId === threadId && !linked.has(row.id)).map(row => row.id));
  for (const contact of workspace.contacts) {
    contact.relatedIds = contact.relatedIds.filter(id => !remove.has(id));
    if (contact.whatsappIntakeThreadId === threadId) delete contact.whatsappIntakeThreadId;
  }
  workspace.contacts = workspace.contacts.filter(row => !remove.has(row.id));
  for (const recordId of remove) recordChanged(workspace, { recordType: 'contact', recordId, reason: 'delete' });
  workspace.crmAudit = (workspace.crmAudit ?? []).filter(row => !row.contactIds.some(id => remove.has(id)));
}

export function rekeyContactLeads(workspace, primaryId, duplicateId) {
  for (const lead of workspace.leads ?? []) if (lead.contactId === duplicateId) lead.contactId = primaryId;
  for (const [key, grant] of Object.entries(workspace.leadConsent ?? {})) {
    if (!key.endsWith(':' + duplicateId)) continue;
    const primaryKey = key.slice(0, -duplicateId.length) + primaryId;
    if (!grant.allowed && workspace.leadConsent[primaryKey]) workspace.leadConsent[primaryKey].allowed = false;
    delete workspace.leadConsent[key];
  }
}

export function linkLeadContact(workspace, lead, contactId, actor, now) {
  must(actor, 'lead.route', holdersOf.lead(lead, actor), 'Agency management access required.');
  const contact = workspace.contacts.find(row => row.id === contactId && !row.archivedAt);
  if (!contact) throw new HttpError(400, 'Choose an active contact.');
  lead.contactId = contact.id;
  lead.name = contact.name;
  if (lead.reviewReason === 'Unrecognised or incomplete forwarded enquiry' || lead.reviewReason === 'Contact details need review' || lead.reviewReason === 'More than one contact matches these details' || lead.reviewReason === 'The matching contact is archived') {
    lead.reviewReason = lead.listingReference && !lead.listingId ? 'Listing reference needs review' : '';
  }
  timeline(lead, 'linked', 'Linked to a contact by a manager', actor.id, now);
}

export function leadView(lead) {
  const { externalId, returnPool, pool, ...visible } = lead;
  return { ...visible, pool: pool ? { teamId: pool.teamId, claimUntil: pool.claimUntil } : null };
}

// Enquiries waiting for this person's first answer, for Overview: their own, unassigned ones they can give out and pooled
// ones they can claim. Only ever drawn from what canSeeLead already allows them.
function toAnswer(open, actor) {
  const mine = row => !actor.agency || (writes(actor) && (row.ownerId ? row.ownerId === actor.id :
    row.pool ? actor.teamIds.includes(row.pool.teamId) || can(actor, 'lead.assign', holdersOf.lead(row, actor)) :
      can(actor, 'lead.assign', holdersOf.lead(row, actor))));
  const rows = open.filter(row => row.kind === 'enquiry' && !row.firstResponseAt && mine(row)).sort((a, b) => a.responseDueAt.localeCompare(b.responseDueAt));
  return {
    total: rows.length, leads: rows.slice(0, 5).map(leadView),
    // Overdue enquiries someone else in their reach holds, so a manager does not lose sight of them.
    teamOverdue: open.filter(row => row.escalatedAt && !row.firstResponseAt && !rows.includes(row)).length
  };
}

export function leadQueue(workspace, actor, filter, query) {
  // `agent` (F7) keeps one member's enquiries: someone within the asker's reach.
  const agent = agentFilter(actor, query?.get('agent') ?? '');
  const visible = workspace.leads.filter(row => canSeeLead(row, actor) && (!agent || row.ownerId === agent));
  const open = visible.filter(row => row.status === 'open');
  const count = { open: open.length, overdue: open.filter(row => row.escalatedAt && !row.firstResponseAt).length, unassigned: open.filter(row => !row.ownerId && !row.pool).length };
  const answer = toAnswer(workspace.leads.filter(row => row.status === 'open' && canSeeLead(row, actor)), actor);
  const leads = visible.filter(row => filter === 'worked' ? row.status === 'worked' : row.status === 'open' &&
    (filter === 'mine' ? row.ownerId === actor.id && Boolean(row.ownerId) :
      filter === 'pool' ? Boolean(row.pool) : filter === 'overdue' ? Boolean(row.escalatedAt && !row.firstResponseAt) :
        filter === 'review' ? !row.ownerId && !row.pool : true));
  const results = filter === 'deleted'
    ? workspace.leads.filter(row => row.deletedAt && canAccessLead(row, actor) && canRemoveLead(row, actor) && (!agent || row.ownerId === agent))
    : leads;
  const { rows, ...page } = pageOf(results, query, pageSizes.leads);
  return { ...page, leads: rows.map(leadView), count, answer, any: visible.length > 0 };
}

export function contactLeadHistory(workspace, id, actor) {
  const rows = workspace.leads.filter(row => row.contactId === id && canSeeLead(row, actor))
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.receivedAt.localeCompare(a.receivedAt));
  return {
    leads: rows.slice(0, 25).map(({ id, source, kind, occurredAt }) => ({ id, source, kind, occurredAt })),
    leadAttribution: rows.length ? { first: rows.at(-1).source, latest: rows[0].source } : null
  };
}
