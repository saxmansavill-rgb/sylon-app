// Ready messages and listing sharing. Sylon writes the words; the person reads them and sends them from their own app.
// Nothing is saved here. Who may be messaged is decided by reach.mjs, as for the Call, WhatsApp and Email buttons.
import { HttpError, listingDetails } from './listing-details.mjs';
import { canSeeRecord, contactFlags, findRecord } from './feature-registry.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { offerOf } from './matching.mjs';
import { can, holdersOf, writes } from './permissions.mjs';
import { answering, reachFor } from './reach.mjs';
import { calendarVisible } from './work.mjs';
import { templateView } from './work-http.mjs';

export const name = 'messages';

// Each starter is the wording with every detail known, and a plainer one for when a detail is missing. A reply
// template saved under the same name replaces the wording.
export const starters = [
  { id: 'enquiry', name: 'Thank you for your enquiry', needs: ['listing'],
    text: 'Hi {{contact}},\n\nThank you for your enquiry about {{listing}}. When would be a good time to chat?\n\nKind regards\n{{agent}}',
    plain: 'Hi {{contact}},\n\nThank you for your enquiry. When would be a good time to chat?\n\nKind regards\n{{agent}}' },
  { id: 'confirm', name: 'Confirm a viewing', needs: ['listing', 'viewing'],
    text: 'Hi {{contact}},\n\nJust confirming your viewing of {{listing}} on {{viewing}}. Please let me know if that still suits you.\n\nKind regards\n{{agent}}',
    plain: 'Hi {{contact}},\n\nI would like to set up a viewing for you. Which day and time would suit you?\n\nKind regards\n{{agent}}' },
  { id: 'after', name: 'After a viewing', needs: ['listing'],
    text: 'Hi {{contact}},\n\nThank you for coming to view {{listing}}. What did you think? I am happy to answer any questions.\n\nKind regards\n{{agent}}',
    plain: 'Hi {{contact}},\n\nThank you for coming to the viewing. What did you think? I am happy to answer any questions.\n\nKind regards\n{{agent}}' },
  { id: 'listing', name: 'Send a listing', needs: ['listing'],
    text: 'Hi {{contact}},\n\nI thought this might suit you: {{listing}}.\n\nWould you like to view it?\n\nKind regards\n{{agent}}',
    plain: 'Hi {{contact}},\n\nI may have something that suits you. Would you like me to send you the details?\n\nKind regards\n{{agent}}' },
  { id: 'checkin', name: 'Checking in', needs: [],
    text: 'Hi {{contact}},\n\nJust checking in to see how your property search is going. Is there anything I can help with?\n\nKind regards\n{{agent}}' }
];

const fallbacks = { contact: 'there', listing: 'the property', viewing: 'a time that suits you', agent: 'your agent' };

// Puts the details in. A missing one never leaves a gap or a placeholder behind.
export function fill(text, values) {
  const missing = new Set();
  let out = String(text);
  // A sign-off line that is only a name goes when there is no name.
  if (!values.agent) out = out.replace(/\n[ \t]*\{\{\s*agent\s*\}\}[ \t]*(?=\n|$)/g, () => { missing.add('agent'); return ''; });
  if (!values.viewing) out = out.replace(/\bon (\{\{\s*viewing\s*\}\})/g, 'at $1');
  out = out.replace(/\{\{([^{}]*)\}\}/g, (_, key) => {
    const token = key.trim();
    if (values[token]) return values[token];
    if (!Object.hasOwn(fallbacks, token)) return '';
    missing.add(token);
    return fallbacks[token];
  });
  return { text: out.trim(), missing: [...missing] };
}

export const rands = price => 'R' + String(Math.round(price)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const firstName = value => String(value ?? '').trim().split(/\s+/)[0] ?? '';

// A listing's title is "Property address or name". Anything that reads like an address is left out unless ticked.
const addressWords = /\d|\b(road|rd|street|str|avenue|ave|drive|lane|close|crescent|way|place|boulevard|terrace|court|unit|erf|flat|straat|weg|laan|rylaan|singel)\b/i;
export const looksLikeAddress = title => addressWords.test(String(title));
const generic = listing => {
  const beds = listing.bedrooms;
  return (beds ? beds + ' bedroom property' : 'Property') + ' in ' + listing.area;
};
const publicName = listing => looksLikeAddress(listing.title) ? generic(listing) : listing.title;

// For sale or to let is worked out as buyer matching does.
const priceLine = (state, listing) => !listing.price ? 'Price on request' : rands(listing.price) + (offerOf(state, listing) === 'rent' ? ' per month' : '');
const count = (value, one, many) => value ? value + ' ' + (value === 1 ? one : many) : '';
function facts(listing) {
  const details = listingDetails({}, listing);
  return [count(details.bedrooms, 'bedroom', 'bedrooms'), count(details.bathrooms, 'bathroom', 'bathrooms'),
    details.sizeM2 ? details.sizeM2 + ' m²' : ''].filter(Boolean).join(' · ');
}

// WhatsApp and email links have a length limit on Windows, so a long description is cut at a word.
const longest = 900;
function shortened(value) {
  const letters = Array.from(String(value ?? '').replace(/\r\n?/g, '\n').trim());
  if (letters.length <= longest) return letters.join('');
  return letters.slice(0, longest).join('').replace(/\s+\S*$/, '') + '…';
}

// What goes out about a listing. Only the listing itself: nothing about the seller, mandate or anyone else.
export function composeShare(state, listing, { address = false, agent = '' } = {}) {
  const hidden = looksLikeAddress(listing.title) && !address;
  const title = hidden ? generic(listing) : listing.title;
  const details = listingDetails({}, listing);
  const description = shortened(details.description);
  const price = priceLine(state, listing);
  const line = facts(listing);
  const text = [[title, listing.area, price, line].filter(Boolean).join('\n'), description, details.property24Url ?? '', agent]
    .filter(Boolean).join('\n\n');
  const shares = [hidden ? 'a general heading (not the name or address)' : 'the name or address', 'suburb', 'price', line && 'rooms and size',
    description && 'description', details.property24Url && 'Property24 link', agent && 'your name'].filter(Boolean);
  const warnings = [];
  if (hidden && description && description.toLowerCase().includes(listing.title.trim().toLowerCase())) warnings.push('The description mentions the address. Take it out if it should not be shared.');
  if (listing.status !== 'Active') warnings.push('This listing is marked ' + listing.status + '.');
  return { subject: title, title, area: listing.area, price, facts: line, description, link: details.property24Url ?? '', agent, text, shares, warnings,
    canAddress: looksLikeAddress(listing.title), listingName: listing.title, photo: listing.photo?.url ?? '' };
}

// en-ZA writes 05 January; a message says 5 January.
const dayParts = new Intl.DateTimeFormat('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Johannesburg' });
function day(date) {
  const part = Object.fromEntries(dayParts.formatToParts(date).map(({ type, value }) => [type, value]));
  return part.weekday + ' ' + Number(part.day) + ' ' + part.month;
}
const startOf = event => Date.parse(event.date + 'T' + event.time + ':00+02:00');

// The viewing still to come, and the last one that has been, for this person.
function viewings(state, actor, { contactId, leadId }, now) {
  const rows = state.calendar.filter(row => row.kind === 'Viewing' && row.status !== 'Cancelled' &&
    ((contactId && row.contactId === contactId) || (leadId && row.leadId === leadId)) && calendarVisible(state, row, actor))
    .sort((a, b) => startOf(a) - startOf(b));
  return { next: rows.find(row => row.status === 'Scheduled' && startOf(row) >= now.valueOf()),
    last: rows.findLast(row => startOf(row) < now.valueOf()) };
}
const viewingText = event => event ? day(new Date(startOf(event))) + ' at ' + event.time : '';

// The newest of each name: your own first, else the one shared with the workspace.
function savedWording(templates, actor, wanted) {
  const same = templates.filter(row => row.name.trim().toLowerCase() === wanted.toLowerCase());
  return same.findLast(row => row.ownerId === actor.id) ?? same.findLast(row => row.shared);
}

export function composeMessages(state, actor, { person, contactId, leadId, listing, agent, now = new Date() }) {
  const seen = viewings(state, actor, { contactId, leadId }, now);
  const templates = templateView(state, actor);
  const known = { contact: firstName(person), listing: listing?.title ?? '', agent };
  const used = new Set();
  const rows = starters.map(starter => {
    const saved = savedWording(templates, actor, starter.name);
    if (saved) used.add(starter.name.toLowerCase());
    const event = starter.id === 'after' ? seen.last : seen.next;
    let listed = listing?.title ?? '';
    if (starter.id === 'listing' && listing) listed = [publicName(listing), listing.area, priceLine(state, listing)].join(', ');
    // A viewing names its own property.
    const viewed = event?.listingId && state.listings.find(row => row.id === event.listingId);
    if (viewed && (starter.id === 'confirm' || starter.id === 'after')) listed = viewed.title;
    const values = { ...known, listing: listed, viewing: viewingText(event) };
    const wording = saved?.text ?? (starter.needs.every(key => values[key]) || !starter.plain ? starter.text : starter.plain);
    const result = fill(wording, values);
    const missing = new Set([...result.missing, ...starter.needs.filter(key => !values[key])]);
    let { text } = result;
    const link = starter.id === 'listing' && listing ? listingDetails({}, listing).property24Url : '';
    if (link) text += '\n\n' + link;
    return { id: starter.id, name: starter.name, answers: ['enquiry', 'confirm', 'after'].includes(starter.id), text, missing: [...missing], wording: saved?.text ?? starter.text,
      subject: listed && starter.id !== 'checkin' ? (starter.id === 'listing' ? publicName(listing) : listed) : 'Your property enquiry' };
  });
  // One of each other name: the newest of your own, else the shared one.
  const names = new Set(starters.map(row => row.name.toLowerCase()));
  for (const row of templates) {
    if (names.has(row.name.trim().toLowerCase()) || row !== savedWording(templates, actor, row.name.trim())) continue;
    const { text, missing } = fill(row.text, { ...known, viewing: viewingText(seen.next) });
    rows.push({ id: 'template-' + row.id, name: row.name, text, missing, wording: row.text, subject: listing?.title ?? 'Your property enquiry' });
  }
  return rows;
}

// The person being written to, and whether they may be. Refused exactly when the buttons are.
function recipient(state, actor, kind, id) {
  if (kind === 'lead') {
    const lead = state.leads.find(row => row.id === id && canSeeLead(row, actor));
    if (!lead) throw new HttpError(404, 'Enquiry not found.');
    const contact = state.contacts.find(row => row.id === lead.contactId);
    return { person: contact?.name ?? lead.name, contactId: contact?.id ?? '', leadId: lead.id, listingId: lead.listingId,
      canLog: can(actor, 'lead.edit', holdersOf.lead(lead, actor)),
      answers: answering(lead), reach: reachFor(state, actor, { contact, phones: [lead.phone], emails: [lead.email], answering: answering(lead) }) };
  }
  const found = findRecord(state, actor, 'contact', id);
  if (!canSeeRecord(actor, found) || found.record.mergedInto) throw new HttpError(404, 'Contact not found.');
  const contact = found.record;
  const enquiry = state.leads.filter(row => row.contactId === id && row.listingId && canSeeLead(row, actor))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];
  return { person: contact.name, contactId: id, leadId: '', listingId: enquiry?.listingId ?? '', canLog: can(actor, 'conversation.edit'),
    reach: contact.archivedAt ? undefined : reachFor(state, actor, { contact }) };
}

function reachable(to) {
  if (!to.reach?.whatsapp && !to.reach?.email) {
    throw new HttpError(403, to.reach?.note || 'There is no WhatsApp number or email address to write to.');
  }
}

export async function http({ method, parts, query, actor, snapshot, reply }) {
  if (method !== 'GET') return;
  if (!writes(actor)) throw new HttpError(403, 'Read-only members cannot send messages.');
  const state = snapshot();
  const [kind, id] = parts;
  const given = (query.get('me') ?? '').trim().slice(0, 100).replace(/[\r\n{}]/g, ' ');
  // The signed-in name wins. Someone working on this computer alone types theirs once.
  const own = actor.members?.find(row => row.id === actor.id)?.name ?? '';
  const agent = own || given;
  const listingOf = wanted => {
    const found = wanted && findRecord(state, actor, 'listing', wanted);
    return canSeeRecord(actor, found) ? found.record : null;
  };
  if ((kind === 'contact' || kind === 'lead') && id) {
    const to = recipient(state, actor, kind, id);
    reachable(to);
    const listing = listingOf(query.has('listing') ? query.get('listing') : to.listingId);
    // Answering an enquiry needs no marketing permission. Someone who declined it gets the answers only.
    const flags = (to.contactId ? contactFlags(state, to.contactId) : []).filter(flag => !to.answers || flag.id !== 'no-marketing-permission');
    const messages = composeMessages(state, actor, { ...to, listing, agent }).filter(row => !to.reach.answerOnly || row.answers);
    return reply({ name: to.person, contactId: to.contactId, reach: to.reach, canLog: to.canLog, needsName: !own,
      listingId: listing?.id ?? '', listings: state.listings.map(({ id, title }) => ({ id, title })), flags, messages });
  }
  if (kind === 'share' && id) {
    const listing = listingOf(id);
    if (!listing) throw new HttpError(404, 'Listing not found.');
    const contactId = query.get('contact') ?? '';
    const to = contactId ? recipient(state, actor, 'contact', contactId) : null;
    if (to) reachable(to);
    return reply({ ...composeShare(state, listing, { address: query.get('address') === '1', agent }), needsName: !own,
      to: to ? { name: to.person, contactId, reach: to.reach, canLog: to.canLog, flags: contactFlags(state, contactId) } : null });
  }
}
