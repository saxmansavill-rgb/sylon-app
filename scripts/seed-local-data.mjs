#!/usr/bin/env node
// Fills a local Sylon workspace (demo mode, JSON storage) with realistic random records so every page has
// something to show. Every person, address, phone number and email here is made up.
//
//   node scripts/seed-local-data.mjs                  writes .data/workspace.json (refuses if it exists)
//   node scripts/seed-local-data.mjs --force          backs up the existing workspace.json first, then replaces it
//   node scripts/seed-local-data.mjs --seed 7         a different random workspace
//   node scripts/seed-local-data.mjs --dir <folder>   another data folder
//
// Stop the local server before running this: a running server keeps its own copy in memory and overwrites the file.
import { access, copyFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDay } from '../src/overview.mjs';
import { defaultPipelines } from '../src/work.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index === -1 ? fallback : args[index + 1]; };
const directory = resolve(option('--dir', fileURLToPath(new URL('../.data', import.meta.url))));
const seed = Number(option('--seed', 2026));
const force = args.includes('--force');
const file = join(directory, 'workspace.json');

// ---------- random helpers (seeded so a seed number always gives the same workspace shape) ----------
let state = seed >>> 0 || 1;
const rand = () => { state = (state + 0x6D2B79F5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
const pick = list => list[Math.floor(rand() * list.length)];
const chance = p => rand() < p;
const weighted = pairs => { let r = rand() * pairs.reduce((sum, [, w]) => sum + w, 0); for (const [value, w] of pairs) if ((r -= w) < 0) return value; return pairs.at(-1)[0]; };
const sample = (list, count) => { const copy = [...list]; for (let i = copy.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; } return copy.slice(0, count); };
const hex = length => Array.from({ length }, () => Math.floor(rand() * 16).toString(16)).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`;
const pad = (value, size = 3) => String(value).padStart(size, '0');
const rands = value => 'R' + Math.round(value).toLocaleString('en-US');
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');

// ---------- dates (South African time, UTC+2) ----------
const now = new Date();
const today = localDay(now);
const day = offset => new Date(Date.parse(today + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const at = (offset, time = '10:00') => new Date(day(offset) + 'T' + time + ':00+02:00').toISOString();
const ago = minutes => new Date(now.valueOf() - minutes * 60000).toISOString();
const plus = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60000).toISOString();
const past = iso => (Date.parse(iso) > now.valueOf() ? now.toISOString() : iso);
const isPast = iso => Date.parse(iso) <= now.valueOf();
const clock = () => pad(int(8, 17), 2) + ':' + pick(['00', '15', '30', '45']);
const actor = 'local';

// ---------- reference data ----------
const places = [
  ['Bryanston', 'Johannesburg', 1.35], ['Parkhurst', 'Johannesburg', 1.1], ['Rosebank', 'Johannesburg', 1.15], ['Fourways', 'Johannesburg', 0.9],
  ['Linden', 'Johannesburg', 0.85], ['Greenside', 'Johannesburg', 1.05], ['Melville', 'Johannesburg', 0.8], ['Sandton', 'Johannesburg', 1.4],
  ['Craighall Park', 'Johannesburg', 1.2], ['Sea Point', 'Cape Town', 1.7], ['Claremont', 'Cape Town', 1.35], ['Gardens', 'Cape Town', 1.45],
  ['Green Point', 'Cape Town', 1.6], ['Constantia', 'Cape Town', 1.75], ['Observatory', 'Cape Town', 0.95], ['Durbanville', 'Cape Town', 1.0],
  ['Muizenberg', 'Cape Town', 0.95], ['Umhlanga', 'Durban', 1.3], ['Morningside', 'Durban', 0.9], ['Westville', 'Durban', 0.85],
  ['Ballito', 'KwaZulu-Natal', 1.1], ['Waterkloof', 'Pretoria', 1.15], ['Brooklyn', 'Pretoria', 0.95], ['Centurion', 'Pretoria', 0.8],
  ['Faerie Glen', 'Pretoria', 0.85], ['Somerset West', 'Cape Town', 1.0], ['Stellenbosch', 'Western Cape', 1.25]
];
const streets = ['Jacaranda', 'Protea', 'Oak', 'Kloof', 'Church', 'Acacia', 'Willow', 'Marula', 'Fynbos', 'Baobab', 'Cedar', 'Lourie', 'Hadeda',
  'Disa', 'Milkwood', 'Silver Tree', 'Bougainvillea', 'Fig Tree', 'Sunbird', 'Kingfisher', 'Yellowwood', 'Aloe', 'Strelitzia', 'Erica'];
const streetTypes = ['Road', 'Street', 'Avenue', 'Close', 'Drive', 'Crescent', 'Lane', 'Way'];
const complexes = ['Lantern Mews', 'Harbour Loft', 'Willow Court', 'Pine Ridge', 'Fern Terrace', 'Orchard Mews', 'Lakeside', 'Acacia Gardens',
  'The Pearls', 'Atlantic Views', 'Riverside Estate', 'Hillcrest Manor', 'Bay Point', 'Vineyard Close', 'The Avenues', 'Oakwood Village'];
const features = ['North-facing garden', 'Pool and covered patio', 'Two secure garages', 'Open-plan kitchen with a scullery', 'Fibre installed',
  'Solar inverter and battery backup', 'Pet friendly', 'Walk to schools and shops', '24-hour security estate', 'Mountain views',
  'Sea views from the balcony', 'Staff quarters', 'Borehole and irrigation', 'Lift access and basement parking', 'Freshly renovated bathrooms',
  'A study that works as an extra bedroom', 'Gas hob and fireplace', 'Low levies', 'Close to the Gautrain', 'Pre-paid electricity'];
const firstNames = ['Amara', 'Noah', 'Lindiwe', 'Ethan', 'Priya', 'Sipho', 'Zara', 'Daniel', 'Thandi', 'Aisha', 'Oliver', 'Maya', 'Grace', 'Ben',
  'Naledi', 'Ruan', 'Fatima', 'Andre', 'Leah', 'Nkosana', 'Joel', 'Imani', 'Theo', 'Anika', 'Kagiso', 'Lerato', 'Pieter', 'Chloe', 'Mandla',
  'Ayesha', 'Jabu', 'Nicole', 'Tshepo', 'Karabo', 'Megan', 'Riaan', 'Zanele', 'Kyle', 'Busisiwe', 'Faheem', 'Charlize', 'Bongani', 'Tamsin',
  'Yusuf', 'Refilwe', 'Liam', 'Nomvula', 'Jason', 'Kayla', 'Musa', 'Hannah', 'Sizwe', 'Rebecca', 'Thabo', 'Michelle', 'Ravi', 'Palesa',
  'Luke', 'Nadia', 'Vusi', 'Emma', 'Ashwin', 'Dineo', 'Marco', 'Nontando', 'Wian', 'Jessica', 'Lwazi', 'Shirin', 'Gareth'];
const surnames = ['Jacobs', 'Dlamini', 'Mokoena', 'Naidoo', 'Pillay', 'Khumalo', 'Williams', 'Petersen', 'Ndlovu', 'Davids', 'Botha', 'Reddy',
  'van Wyk', 'Adams', 'Molefe', 'Smit', 'Khan', 'Visser', 'Daniels', 'Maseko', 'Nkosi', 'Mthembu', 'Venter', 'Govender', 'Pretorius', 'Sithole',
  'Hendricks', 'Mahlangu', 'du Plessis', 'Moodley', 'Zulu', 'Coetzee', 'Ngcobo', 'Fourie', 'Abrahams', 'Mabaso', 'Kruger', 'Chetty', 'Radebe',
  'Nel', 'Isaacs', 'Mokwena', 'Steyn', 'Singh', 'Shabalala', 'Marais', 'Ebrahim', 'Tshabalala', 'Joubert', 'Mkhize', 'Swanepoel', 'Ismail',
  'Cele', 'Erasmus', 'Moosa', 'Baloyi', 'Olivier', 'Patel', 'Ntuli', 'Lombard'];
const tagsFor = { Buyer: ['Pre-approved', 'Cash buyer', 'First-time buyer', 'Investor', 'Relocating', 'Needs bond', 'Upsizing', 'Downsizing'],
  Tenant: ['Pet owner', 'Relocating', 'Corporate let', 'Student', 'Family', 'Needs parking'],
  Seller: ['Valuation done', 'Sole mandate', 'Open mandate', 'Motivated', 'Emigrating', 'Deceased estate'],
  Landlord: ['Managed rental', 'Investor', 'Multiple units', 'Furnished'], Other: ['Referral partner', 'Conveyancer', 'Bond originator', 'Contractor'] };
const extraTags = ['Hot', 'VIP', 'Referral', 'Show day'];

// ---------- listings ----------
const listings = [];
const rental = [];
const sale = [];
for (let i = 0; i < 48; i++) {
  const [suburb, city, tier] = pick(places);
  const isRental = chance(0.32);
  const type = weighted([['House', 40], ['Apartment', 25], ['Townhouse', 18], ['Cluster', 8], ['Penthouse', 4], ['Studio', 5]]);
  const bedrooms = type === 'Studio' ? 1 : type === 'Apartment' || type === 'Penthouse' ? int(1, 3) : type === 'House' ? int(3, 5) : int(2, 3);
  const bathrooms = Math.max(1, Math.min(bedrooms + 0.5, bedrooms - 1 + int(0, 3) * 0.5));
  const sizeM2 = type === 'House' ? int(bedrooms * 55, bedrooms * 95) : type === 'Studio' ? int(32, 55) : int(bedrooms * 38, bedrooms * 62);
  const sectional = ['Apartment', 'Penthouse', 'Studio', 'Townhouse', 'Cluster'].includes(type);
  const title = sectional ? `${int(1, 48)} ${pick(complexes)}` : `${int(1, 140)} ${pick(streets)} ${pick(streetTypes)}`;
  const price = isRental
    ? Math.round((bedrooms * int(5500, 9500) + 2500) * tier / 500) * 500
    : Math.round((bedrooms * int(420000, 780000) + (type === 'House' ? 600000 : 0)) * tier * (type === 'Penthouse' ? 1.6 : 1) / 50000) * 50000;
  const status = isRental ? weighted([['Active', 70], ['Under offer', 16], ['Draft', 14]]) : weighted([['Active', 52], ['Under offer', 14], ['Sold', 20], ['Draft', 14]]);
  const lead = `${bedrooms}-bedroom ${type.toLowerCase()} in ${suburb}.`;
  const description = (isRental ? `Rental at ${rands(price)} per month. ` : 'Sale. ') + lead + ' ' + sample(features, int(2, 4)).join('. ') + '.' +
    (status === 'Draft' ? ' Photos and the signed mandate are still outstanding.' : '');
  const row = { id: 'seed-listing-' + pad(i + 1), title, area: `${suburb}, ${city}`, price, status, bedrooms, bathrooms, sizeM2,
    description, property24Url: null, photo: null, createdAt: ago(int(5, 160) * 1440), updatedAt: ago(int(10, 6000)) };
  listings.push(row);
  (isRental ? rental : sale).push(row);
}
const isRentalListing = listing => rental.includes(listing);

// ---------- contacts ----------
const contacts = [];
const usedNames = new Set();
function person() {
  let name;
  do name = pick(firstNames) + ' ' + pick(surnames); while (usedNames.has(name));
  usedNames.add(name);
  return name;
}
const notesFor = {
  Buyer: ['Looking for {beds} bedrooms in {area}. Budget up to {budget}.', 'Wants a garden for two dogs. Budget around {budget}.',
    'Needs to be close to schools in {area}. Bond pre-approval in progress.', 'Selling their current home first; can move in about three months.',
    'Prefers sectional title with low levies. Budget {budget}.'],
  Tenant: ['Needs a {beds}-bedroom rental in {area} from next month. Budget {budget} per month.', 'Relocating for work. Wants a short drive to Sandton.',
    'Has a small dog; needs a pet-friendly unit.', 'Looking for a 12-month lease, furnished if possible.'],
  Seller: ['Considering selling in {area}. Asked for a valuation.', 'Signed a sole mandate for 90 days. Wants weekly feedback.',
    'Emigrating in six months; flexible on occupation.', 'Wants to downsize once the house sells.'],
  Landlord: ['Owns two units in {area}. Wants the agency to manage tenants.', 'Needs a tenant from the first of the month.',
    'Prefers long leases. Deposit of two months.'],
  Other: ['Bond originator who refers buyers.', 'Conveyancer handling several of our transfers.', 'Contractor for compliance certificates.']
};
for (let i = 0; i < 150; i++) {
  const kind = weighted([['Buyer', 44], ['Tenant', 22], ['Seller', 15], ['Landlord', 10], ['Other', 9]]);
  const name = person();
  const [first, ...rest] = name.split(' ');
  const [suburb, city] = pick(places);
  const beds = int(2, 4);
  const budget = kind === 'Tenant' ? rands(beds * int(6000, 9000)) : 'R' + (beds * int(7, 14) / 10).toFixed(1) + ' million';
  const createdAt = ago(int(60, 200 * 1440));
  const phones = chance(0.92) ? ['+27' + pick(['60', '61', '62', '64', '66', '71', '72', '73', '74', '76', '78', '79', '81', '82', '83', '84']) + pad(int(0, 9999999), 7)] : [];
  const emails = chance(0.8) || !phones.length
    ? [(first + '.' + rest.join('')).toLowerCase().replace(/[^a-z.]/g, '') + (chance(0.3) ? int(1, 99) : '') + '@' + pick(['example.com', 'example.net', 'example.org'])] : [];
  const tags = sample(tagsFor[kind], weighted([[0, 25], [1, 45], [2, 25], [3, 5]]));
  if (chance(0.15)) tags.push(pick(extraTags));
  const customFields = [];
  if (kind === 'Buyer' || kind === 'Tenant') customFields.push({ name: 'Budget', type: 'text', value: budget + (kind === 'Tenant' ? ' per month' : '') });
  if (kind !== 'Other') customFields.push({ name: 'Preferred area', type: 'text', value: `${suburb}, ${city}` });
  if (kind === 'Buyer' && chance(0.5)) customFields.push({ name: 'Pre-approved', type: 'boolean', value: chance(0.6) });
  contacts.push({ id: 'seed-contact-' + pad(i + 1), name, phones, emails,
    stage: weighted([['New', 22], ['Working', 35], ['Nurture', 18], ['Client', 15], ['Closed', 10]]), kind, ownerId: actor, blockedChannels: chance(0.04) ? ['SMS'] : [],
    relatedIds: [], source: weighted([['Property24', 30], ['Private Property', 18], ['Website', 16], ['Referral', 12], ['Walk-in', 5], ['Show day', 7], ['WhatsApp', 8], ['Facebook', 4]]),
    notes: fill(pick(notesFor[kind]), { beds, area: suburb, budget }), tags: [...new Set(tags)], customFields,
    createdAt, updatedAt: ago(int(10, Math.max(20, (now.valueOf() - Date.parse(createdAt)) / 60000))) });
}
// A few couples who buy or rent together.
for (let i = 0; i < 10; i++) {
  const [a, b] = sample(contacts.filter(row => !row.relatedIds.length && (row.kind === 'Buyer' || row.kind === 'Tenant')), 2);
  a.relatedIds = [b.id]; b.relatedIds = [a.id];
}
const byKind = kind => contacts.filter(row => row.kind === kind);
const first = contact => contact.name.split(' ')[0];

// ---------- lead sources ----------
const sourceRow = (id, label, kind) => ({ id, label, kind, enabled: true, listingId: '', responseMinutes: 30, rules: [], fallback: { mode: 'queue' },
  health: { received: 0, duplicates: 0, failed: 0, lastReceivedAt: null, lastFailureAt: null, lastFailure: '' } });
const leadSources = [sourceRow('manual', 'Manual enquiry', 'manual'), sourceRow('whatsapp', 'WhatsApp', 'whatsapp'),
  sourceRow('seed-property24', 'Property24', 'portal'), sourceRow('seed-private-property', 'Private Property', 'portal'),
  sourceRow('seed-website', 'Website form', 'website'), sourceRow('inbound-email', 'Email inbox', 'email')];
const sourceWeights = [['seed-property24', 34], ['seed-private-property', 20], ['seed-website', 18], ['inbound-email', 10], ['whatsapp', 11], ['manual', 7]];

// ---------- leads ----------
const messages = {
  Buyer: ['Hi, is {listing} still available? We would love to view it this weekend.', 'Please send more information on {listing}. Is the price negotiable?',
    'I saw {listing} on the portal. Can we arrange a viewing after work one day?', 'Interested in {listing}. We are pre-approved. When can we view?',
    'Does {listing} have backup power? Keen to see it.', 'Are pets allowed at {listing}? We have one small dog.'],
  Tenant: ['Is {listing} still available to rent from the first of next month?', 'Hi, I would like to apply for {listing}. What documents do you need?',
    'Can I view {listing} on Saturday morning?', 'Is the rent at {listing} negotiable for a 24-month lease?'],
  Seller: ['We are thinking of selling our home in {area}. Could you do a valuation?', 'What would my 3-bedroom house in {area} sell for at the moment?'],
  Landlord: ['I have a unit in {area} to let. Do you offer rental management?', 'Looking for a reliable tenant for my apartment in {area}.']
};
const leads = [];
const leadContacts = sample(contacts.filter(row => row.kind !== 'Other'), 124);
leadContacts.forEach((contact, index) => {
  const window = weighted([['hours', 10], ['days', 20], ['weeks', 35], ['months', 35]]);
  const minutesAgo = window === 'hours' ? int(4, 6 * 60) : window === 'days' ? int(6 * 60, 3 * 1440) : window === 'weeks' ? int(3 * 1440, 21 * 1440) : int(21 * 1440, 80 * 1440);
  const receivedAt = ago(minutesAgo);
  if (Date.parse(contact.createdAt) > Date.parse(receivedAt)) contact.createdAt = ago(minutesAgo + int(1, 30));
  const listing = contact.kind === 'Buyer' ? pick(sale) : contact.kind === 'Tenant' ? pick(rental) : null;
  const sourceId = contact.kind === 'Seller' || contact.kind === 'Landlord' ? pick(['seed-website', 'inbound-email', 'manual', 'whatsapp']) : weighted(sourceWeights);
  const source = leadSources.find(row => row.id === sourceId);
  const review = index % 41 === 7 ? (listing ? 'Listing reference needs review' : 'Contact details need review') : '';
  const open = review || (window === 'hours' ? chance(0.7) : window === 'days' ? chance(0.35) : chance(0.05));
  const responseDueAt = plus(receivedAt, 30);
  const firstResponseAt = open ? '' : plus(receivedAt, weighted([[int(2, 15), 50], [int(15, 30), 25], [int(30, 120), 18], [int(120, 600), 7]]));
  // A solo workspace has no roster, so the app routes new enquiries to the manager review queue without an owner.
  const routingReason = review ? 'Needs review before assignment' : 'Manager review queue';
  const escalated = open && Date.parse(responseDueAt) < now.valueOf();
  const history = [{ action: 'received', reason: routingReason, actorId: source.kind === 'manual' ? actor : null, at: receivedAt }];
  if (!open) history.push({ action: 'worked', reason: 'First response recorded', actorId: actor, at: past(firstResponseAt) });
  if (escalated) history.push({ action: 'overdue', reason: 'First-response target passed', actorId: null, at: plus(responseDueAt, 1) });
  const [suburb] = (listing?.area ?? contact.customFields.find(row => row.name === 'Preferred area')?.value ?? pick(places)[0]).split(',');
  const lead = { id: 'seed-lead-' + pad(index + 1), externalId: source.kind === 'manual' ? '' : source.id + '-' + hex(10), kind: 'enquiry', type: contact.kind,
    tags: contact.tags.slice(0, 2), campaign: source.kind === 'website' && chance(0.5) ? { source: pick(['google', 'facebook', 'instagram']), medium: pick(['cpc', 'social']), campaign: pick(['summer-listings', 'first-time-buyers', 'rentals-dec']) } : {},
    occurredAt: receivedAt, receivedAt, responseDueAt, sourceId, source: source.label, channel: source.kind,
    contactId: review === 'Contact details need review' ? '' : contact.id, name: contact.name, phone: contact.phones[0] ?? '', email: contact.emails[0] ?? '',
    message: fill(pick(messages[contact.kind]), { listing: listing?.title ?? 'the property', area: suburb }),
    listingId: review === 'Listing reference needs review' ? '' : listing?.id ?? '', listingReference: listing ? (source.kind === 'portal' ? 'P24-' + int(100000000, 119999999) : listing.id) : '',
    listingMatch: listing && !review ? 'Exact listing reference' : '', territory: listing?.area ?? suburb, price: listing?.price ?? null,
    consent: { contactAboutEnquiry: source.kind === 'website', tracking: false }, reviewReason: review, createdBy: source.kind === 'manual' ? actor : '',
    ownerId: open ? '' : actor, pool: null, routingReason, status: open ? 'open' : 'worked',
    ...(open ? {} : { firstResponseAt: past(firstResponseAt), firstResponseOwnerId: actor }),
    ...(escalated ? { escalatedAt: plus(responseDueAt, 1) } : {}), history };
  leads.push(lead);
  source.health.received += 1;
  if (!source.health.lastReceivedAt || source.health.lastReceivedAt < receivedAt) source.health.lastReceivedAt = receivedAt;
  contact.leadId = lead.id;
  contact.listing = listing;
});
leads.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
leadSources.find(row => row.id === 'seed-property24').health.duplicates = 3;
leadSources.find(row => row.id === 'inbound-email').health.failed = 1;
leadSources.find(row => row.id === 'inbound-email').health.lastFailure = 'Unrecognised or incomplete forwarded enquiry';
leadSources.find(row => row.id === 'inbound-email').health.lastFailureAt = ago(int(2, 6) * 1440);

// ---------- conversations (follow-ups on the Overview) ----------
const followUpNotes = [
  ['Viewed {listing} on the weekend and liked the garden. Waiting to hear back from the bank.', 'Check in on bond approval'],
  ['Asked for the levy and rates figures for {listing}.', 'Send levy and rates figures'],
  ['Wants a second viewing of {listing} with their partner.', 'Book a second viewing'],
  ['Made a verbal offer on {listing}. Needs the offer to purchase form.', 'Send the offer to purchase'],
  ['Comparing {listing} with two other homes. Price is the main concern.', 'Share recent comparable sales'],
  ['Requested the rental application checklist for {listing}.', 'Send the application checklist'],
  ['Seller wants feedback from this week\'s viewings.', 'Send the weekly seller update'],
  ['Not ready to move yet. Asked to be contacted again in a few weeks.', 'Check in again'],
  ['Asked whether the seller would include the curtains and appliances at {listing}.', 'Confirm inclusions with the seller'],
  ['Wanted to know about transfer costs.', 'Send a transfer cost estimate']
];
const conversations = [];
sample(contacts.filter(row => row.leadId), 64).forEach((contact, index) => {
  const [notes, nextAction] = pick(followUpNotes);
  const due = weighted([['overdue', 18], ['today', 16], ['soon', 46], ['none', 20]]);
  conversations.push({ id: 'seed-conversation-' + pad(index + 1), contact: contact.name, contactId: contact.id, channel: weighted([['WhatsApp', 45], ['Phone', 30], ['Email', 20], ['SMS', 5]]),
    listingId: contact.listing?.id ?? '', notes: fill(notes, { listing: contact.listing?.title ?? 'the property' }), nextAction: due === 'none' ? '' : nextAction,
    followUp: due === 'overdue' ? day(-int(1, 6)) : due === 'today' ? day(0) : due === 'soon' ? day(int(1, 12)) : '', updatedAt: ago(int(30, 9 * 1440)) });
});

// ---------- WhatsApp inbox ----------
const scripts = {
  Buyer: [
    [['in', 'Hi, is {listing} still available?'], ['sylon', 'Hi {first}, yes, {listing} is still available at {price}. Would you like to book a viewing?'], ['in', 'Yes please. Is Saturday morning possible?'],
      ['agent', 'Saturday at 10:00 works. I will send you the address and gate code on Friday.'], ['in', 'Perfect, thank you!']],
    [['in', 'Good day, does {listing} have solar or a backup system?'], ['agent', 'Hi {first}, it has a 5 kW inverter with battery backup. Happy to show you.'], ['in', 'Great. Can we view after 17:00 one day this week?']],
    [['in', 'We viewed {listing} yesterday and would like to make an offer.'], ['agent', 'Wonderful news {first}! I will send the offer to purchase form now.'], ['in', 'Thanks. Is the seller open to offers around {offer}?']],
    [['in', 'Hi, are pets allowed at {listing}?'], ['sylon', 'Hi {first}, I will confirm the pet rules with the body corporate and get back to you today.'], ['in', 'Thank you, we have one small dog.']]
  ],
  Tenant: [
    [['in', 'Hi, is {listing} still available from the 1st?'], ['sylon', 'Hi {first}, yes it is. The rent is {price} per month. Would you like the application checklist?'], ['in', 'Yes please send it.'],
      ['agent', 'Sent! You need 3 months of bank statements, payslips and a copy of your ID.'], ['in', 'Got it, will send everything tonight.']],
    [['in', 'Can I view {listing} on Saturday?'], ['agent', 'Hi {first}, Saturday at 11:30 is open. Shall I book it?'], ['in', 'Yes, please book it.']],
    [['in', 'Is the rent at {listing} negotiable for a two-year lease?'], ['agent', 'I will ask the landlord and let you know by tomorrow.']]
  ],
  Seller: [
    [['in', 'Hi, we are thinking of selling. Could you value our house in {area}?'], ['agent', 'Hi {first}, I would be glad to. Are you free on Thursday afternoon?'], ['in', 'Thursday at 15:00 works for us.']],
    [['in', 'Any feedback from the viewings this weekend?'], ['agent', 'Two buyers liked it; one is asking about the transfer date. I will send a full update tonight.'], ['in', 'Thanks, looking forward to it.']]
  ],
  Landlord: [
    [['in', 'Hi, I need a tenant for my flat in {area}. What is your fee?'], ['agent', 'Hi {first}, our placement fee is one month\'s rent, plus 8% for full management.'], ['in', 'Okay, let\'s go with full management.']]
  ]
};
const whatsappThreads = [];
const waiting = [['Asked to view this weekend', 'The buyer wants a viewing time that only you can confirm.'], ['Offer question', 'The contact asked about an offer price. Sylon does not negotiate on your behalf.'],
  ['Pet rules', 'The contact asked about pets; the body-corporate rules are not saved.'], ['Rent negotiation', 'The tenant asked to negotiate the rent.']];
sample(contacts.filter(row => row.phones.length && row.leadId && row.kind !== 'Other'), 34).forEach((contact, index) => {
  const script = pick(scripts[contact.kind]);
  const length = int(Math.min(2, script.length), script.length);
  const values = { first: first(contact), listing: contact.listing?.title ?? 'the property', price: contact.listing ? rands(contact.listing.price) : '',
    offer: contact.listing ? rands(contact.listing.price * 0.94) : '', area: (contact.customFields.find(row => row.name === 'Preferred area')?.value ?? 'your area').split(',')[0] };
  // Chats start in daytime hours (07:00 to 19:59), today or up to 12 days ago.
  const startDay = weighted([[0, 30], [int(1, 2), 35], [int(3, 12), 35]]);
  const daytime = () => pad(int(7, 19), 2) + ':' + pad(int(0, 59), 2);
  let time = at(-startDay, daytime());
  if (!isPast(plus(time, 30))) time = at(-startDay - 1, daytime());
  const threadId = uuid();
  const rows = script.slice(0, length).map(([direction, text]) => {
    const message = { id: direction === 'in' ? 'wamid.' + hex(24) : uuid(), at: time, text: fill(text, values), type: 'text',
      direction: direction === 'in' ? 'incoming' : direction, ...(direction === 'agent' ? { agentId: actor } : {}), ...(direction === 'in' ? {} : { delivery: 'delivered' }) };
    time = past(plus(time, direction === 'in' ? int(1, 25) : int(5, 300)));
    return message;
  });
  const incoming = rows.filter(row => row.direction === 'incoming');
  const lastIncoming = incoming.at(-1);
  const endsIncoming = rows.at(-1).direction === 'incoming';
  const closed = !endsIncoming && chance(0.35);
  const needsAttention = endsIncoming && chance(0.45);
  const agentReplied = rows.some(row => row.direction === 'agent');
  const reason = pick(waiting);
  const inbox = { history: [], notes: [], readBy: endsIncoming && chance(0.7) ? (incoming.length > 1 ? { [actor]: incoming.at(-2).id } : {}) : { [actor]: lastIncoming.id },
    contactId: contact.id, leadId: contact.leadId, ...(agentReplied ? { ownerId: actor } : {}), ...(closed ? { closedAt: past(plus(rows.at(-1).at, int(30, 600))) } : {}) };
  if (closed) inbox.history.push({ type: 'closed', actorId: actor, at: inbox.closedAt });
  const thread = { id: threadId, phoneId: 'seed-phone', sender: contact.phones[0].slice(1), contact: contact.name, listingId: contact.listing?.id ?? '', messages: rows,
    handoff: needsAttention ? { status: 'waiting', title: reason[0], reason: reason[1], messageId: lastIncoming.id, openedAt: lastIncoming.at }
      : closed ? { status: 'resolved', manual: true } : agentReplied ? { status: 'owned', manual: true } : null,
    ...(closed ? { paused: true } : {}), draft: endsIncoming && !needsAttention && chance(0.5)
      ? { text: `Hi ${values.first}, thanks for your message. I will confirm and come back to you shortly.`, createdAt: past(plus(lastIncoming.at, 2)) } : null, inbox };
  whatsappThreads.push(thread);
  const lead = leads.find(row => row.id === contact.leadId);
  if (lead && lead.sourceId === 'whatsapp') lead.whatsappThreadId = thread.id;
});
whatsappThreads.sort((a, b) => b.messages.at(-1).at.localeCompare(a.messages.at(-1).at));

// ---------- deals ----------
const pipelines = structuredClone(defaultPipelines);
const deals = [];
const dealCandidates = contacts.filter(row => row.listing && (row.kind === 'Buyer' || row.kind === 'Tenant'));
const leadAge = contact => now.valueOf() - Date.parse(leads.find(row => row.id === contact.leadId).receivedAt);
const olderCandidates = dealCandidates.filter(row => leadAge(row) > 14 * 86400000);
[...sample(olderCandidates, 36), ...sample(dealCandidates.filter(row => !olderCandidates.includes(row)), 16)].forEach((contact, index) => {
  const listing = contact.listing;
  const rentalDeal = isRentalListing(listing);
  const pipeline = pipelines.find(row => row.id === (rentalDeal ? 'rentals' : 'sales'));
  const lead = leads.find(row => row.id === contact.leadId);
  const createdAt = past(plus(lead?.receivedAt ?? ago(30 * 1440), int(1, 6) * 1440));
  const age = Math.max(1, (now.valueOf() - Date.parse(createdAt)) / 60000);
  const outcome = age < 10 * 1440 ? 'Open' : weighted([['Open', 24], ['Won', 54], ['Lost', 17], ['Archived', 5]]);
  const stage = outcome === 'Won' ? pipeline.stages.at(-1) : outcome === 'Open' ? weighted(pipeline.stages.map((name, i) => [name, [30, 32, 24, 14][i]])) : pick(pipeline.stages.slice(0, 3));
  const value = rentalDeal ? listing.price * 12 : Math.round(listing.price * (0.9 + rand() * 0.1) / 5000) * 5000;
  const commission = rentalDeal ? listing.price : Math.round(value * (0.045 + rand() * 0.03));
  const closedAt = outcome === 'Open' ? '' : past(plus(createdAt, Math.min(age - 60, int(7 * 1440, 50 * 1440))));
  const stageAt = closedAt ? plus(closedAt, -Math.min(int(60, 4 * 1440), (Date.parse(closedAt) - Date.parse(createdAt)) / 60000)) : past(plus(createdAt, rand() * age));
  const expectedClose = outcome === 'Open' ? day(weighted([[int(-4, -1), 8], [int(1, 21), 45], [int(22, 75), 47]])) : closedAt.slice(0, 10);
  const owner = rentalDeal ? pick(byKind('Landlord')) : pick(byKind('Seller'));
  deals.push({ id: 'seed-deal-' + pad(index + 1), title: listing.title + (rentalDeal ? ' lease' : ' sale') + ' · ' + contact.name, pipelineId: pipeline.id, stage, outcome,
    contactId: contact.id, listingId: listing.id, leadId: lead?.id ?? '', ownerId: actor, value: value * 100, commission: commission * 100, expectedClose,
    notes: rentalDeal ? 'Value is the 12-month lease total; commission is one month\'s rent.' : 'Commission estimated on the agreed price, including VAT.',
    participantIds: owner && chance(0.6) ? [owner.id] : [], documentUrl: '', documents: [], createdAt, stageAt: past(stageAt), updatedAt: closedAt || past(stageAt), closedAt,
    ...(closedAt ? { closedOwnerId: actor } : {}),
    history: [{ action: 'stage', by: actor, at: past(stageAt), stage, pipelineId: pipeline.id }, ...(closedAt ? [{ action: 'outcome', by: actor, at: closedAt, outcome, ownerId: actor }] : [])] });
  if (!rentalDeal && outcome === 'Won') listing.status = 'Sold';
  if (outcome === 'Open' && ['Offer', 'Transfer', 'Application', 'Lease'].includes(stage) && listing.status === 'Active') listing.status = 'Under offer';
  if (outcome === 'Won' || outcome === 'Open') contact.stage = outcome === 'Won' ? 'Client' : 'Working';
  contact.dealId = 'seed-deal-' + pad(index + 1);
});

// ---------- tasks ----------
const tasks = [];
const taskTitles = {
  Call: ['Call {name} about {listing}', 'Call {name} back about the viewing', 'Return {name}\'s call', 'Call {name} for viewing feedback'],
  'Follow-up': ['Follow up with {name}', 'Send {name} comparable sales for {listing}', 'Check bond approval with {name}', 'Send {name} the levy and rates figures'],
  Viewing: ['Prepare the viewing pack for {listing}', 'Confirm the gate code for the {listing} viewing', 'Set up the show day at {listing}'],
  'Document review': ['Review the offer to purchase for {listing}', 'Check FICA documents for {name}', 'Review the lease agreement for {listing}', 'Check the compliance certificates for {listing}']
};
for (let i = 0; i < 96; i++) {
  const contact = pick(contacts.filter(row => row.kind !== 'Other'));
  const listing = contact.listing ?? pick(listings);
  const kind = weighted([['Call', 30], ['Follow-up', 34], ['Viewing', 18], ['Document review', 18]]);
  const offset = weighted([[int(-14, -1), 34], [0, 18], [int(1, 3), 26], [int(4, 16), 22]]);
  const completed = offset < 0 ? chance(0.78) : offset === 0 ? chance(0.3) : chance(0.04);
  const createdAt = past(at(offset - int(1, 10), clock()));
  const completedAt = completed ? past(at(Math.min(offset, 0), clock())) : '';
  const repeat = i < 3 ? 'Weekly' : '';
  tasks.push({ id: 'seed-task-' + pad(i + 1), title: fill(pick(taskTitles[kind]), { name: contact.name, listing: listing.title }), kind,
    priority: !completed && chance(0.18) ? 'Urgent' : 'Normal', due: day(offset), repeat, ownerId: actor, contactId: contact.id, listingId: listing.id,
    leadId: contact.leadId ?? '', dealId: kind === 'Document review' ? contact.dealId ?? '' : '', threadId: '', documentId: '', documentLabel: kind === 'Document review' ? 'Offer conditions checklist' : '',
    notes: '', createdAt, completedAt, ...(completed ? { completedBy: actor, outcome: 'Completed' } : {}),
    history: [{ action: 'created', by: actor, at: createdAt }, ...(completed ? [{ action: 'completed', by: actor, at: completedAt, outcome: 'Completed' }] : [])] });
}

// ---------- calendar ----------
const calendar = [];
const takenSlots = new Set();
for (let i = 0; i < 124; i++) {
  const offset = weighted([[int(-50, -15), 30], [int(-14, -1), 30], [int(0, 6), 28], [int(7, 28), 12]]);
  let time;
  do time = clock(); while (takenSlots.has(day(offset) + time));
  takenSlots.add(day(offset) + time);
  const kind = chance(0.64) ? 'Viewing' : 'Follow-up';
  const contact = pick(contacts.filter(row => kind === 'Viewing' ? row.listing : row.kind !== 'Other'));
  const listing = contact.listing ?? pick(listings);
  const duration = kind === 'Viewing' ? pick([30, 45, 60, 60]) : pick([15, 30, 30, 45, 60]);
  const startsAt = at(offset, time);
  const status = isPast(plus(startsAt, duration)) ? weighted([['Completed', 84], ['Cancelled', 16]]) : weighted([['Scheduled', 91], ['Cancelled', 9]]);
  const followTitle = contact.kind === 'Seller' ? 'Valuation · ' + listing.title : contact.kind === 'Landlord' ? 'Mandate meeting · ' + contact.name
    : pick(['Call · ', 'Offer meeting · ', 'Lease signing · ', 'Check-in · ']) + contact.name;
  const conversation = conversations.find(row => row.contactId === contact.id);
  calendar.push({ id: 'seed-appointment-' + pad(i + 1), title: kind === 'Viewing' ? 'Viewing · ' + contact.name + ' at ' + listing.title : followTitle,
    date: day(offset), time, duration, kind, status, contactId: contact.id, listingId: listing.id, conversationId: conversation?.id ?? '',
    leadId: contact.leadId ?? '', dealId: contact.dealId ?? '', threadId: '', ownerId: actor, updatedAt: past(plus(startsAt, duration + 20)),
    completedOwnerId: status === 'Completed' ? actor : '', sequence: 0 });
}
calendar.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));

// ---------- activity history ----------
const activity = [];
const log = (type, source, recordId, contact, createdAt, who) => { if (isPast(createdAt)) activity.push({ id: uuid(), type, source, recordId, contact, demo: false, createdAt, actor: who }); };
for (const row of calendar) if (row.kind === 'Viewing' && row.status === 'Completed') log('viewing_completed', 'calendar', row.id, contacts.find(c => c.id === row.contactId)?.name, row.updatedAt, 'agent');
for (const row of deals) if (row.outcome === 'Won') log('deal_won', 'deals', row.id, contacts.find(c => c.id === row.contactId)?.name, row.closedAt, 'agent');
for (const row of tasks) if (row.completedAt) log('task_completed', 'tasks', row.id, contacts.find(c => c.id === row.contactId)?.name, row.completedAt, 'agent');
for (const thread of whatsappThreads) {
  for (const message of thread.messages) {
    if (message.direction === 'incoming') continue;
    if (message.direction === 'sylon') log('draft_prepared', 'whatsapp', thread.id, thread.contact, plus(message.at, -1), 'sylon');
    log('reply_sent', 'whatsapp', thread.id, thread.contact, message.at, message.direction);
    log('reply_delivered', 'whatsapp', thread.id, thread.contact, plus(message.at, 1), message.direction);
  }
  if (thread.handoff?.status === 'waiting') log('handoff', 'whatsapp', thread.id, thread.contact, thread.handoff.openedAt, 'sylon');
  if (thread.draft) log('draft_prepared', 'whatsapp', thread.id, thread.contact, thread.draft.createdAt, 'sylon');
  if (thread.inbox.closedAt) log('resolved', 'whatsapp', thread.id, thread.contact, thread.inbox.closedAt, 'agent');
}
activity.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

// ---------- goals, templates, workflows ----------
const monthStart = today.slice(0, 8) + '01';
const monthEnd = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
const goals = [['worked', 90], ['viewings', 36], ['won', 6]].map(([metric, target]) => ({ id: uuid(), ownerId: actor, metric, from: monthStart, to: monthEnd, target }));
const replyTemplates = [
  ['Viewing confirmation', 'Hi {{contact}}, your viewing at {{listing}} is confirmed. I will send the gate code the day before. Regards, {{agent}}'],
  ['Thanks for viewing', 'Hi {{contact}}, thank you for viewing {{listing}} today. What did you think? Happy to answer any questions. {{agent}}'],
  ['Rental checklist', 'Hi {{contact}}, to apply for {{listing}} please send 3 months of bank statements, your latest payslips and a copy of your ID.'],
  ['Offer received', 'Hi {{contact}}, we have received an offer on {{listing}}. I will call you shortly to go through it. {{agent}}'],
  ['Check-in', 'Hi {{contact}}, just checking in. Are you still looking for a property? New listings came on this week. {{agent}}']
].map(([name, text]) => ({ id: uuid(), ownerId: actor, shared: false, name, text }));
const workflow = (name, trigger, steps, conditions = {}, paused = false) => {
  const config = { name, trigger, conditions: { source: '', tag: '', stage: '', ...conditions },
    steps: steps.map(([kind, delay, text, channel = '']) => ({ kind, delay, text, target: '', channel })), stopOnReply: true };
  return { id: uuid(), revision: 1, published: { config, version: 1, at: ago(int(5, 40) * 1440) }, paused, draft: config };
};
const workflows = [
  workflow('New enquiry: call within 15 minutes', 'lead-arrived', [['task', 0, 'Call the new enquiry and offer two viewing times'], ['task', 1440, 'Follow up if there was no answer']]),
  workflow('After a viewing: ask for feedback', 'appointment-completed', [['draft', 120, 'Thanks for viewing the property today. What did you think? Happy to answer any questions.', 'WhatsApp'], ['task', 1440, 'Call for viewing feedback']]),
  workflow('Nurture cold buyers', 'manual', [['note', 0, 'Added to the nurture sequence.'], ['task', 10080, 'Send new listings that match their budget']], { stage: 'Nurture' }, true)
];

// ---------- write ----------
for (const contact of contacts) { delete contact.leadId; delete contact.listing; delete contact.dealId; }
const workspace = {
  listings, conversations, whatsappThreads, calendar, contacts, leads, leadSources, leadAvailability: {}, leadRotation: {}, leadConsent: {}, leadConsentReceipts: [],
  tasks, deals, pipelines, savedLists: [], goals, workWrites: [], replyTemplates, dealChecklists: {}, leadPriorities: {}, leadPriorityOverrides: {}, pinnedLists: {},
  workflows, workflowRuns: [], workflowAlerts: {}, workflowEvents: [], documentAudit: [], activity
};

await mkdir(directory, { recursive: true });
const exists = await access(file).then(() => true, () => false);
if (exists && !force) {
  console.error(`${file} already exists. Stop the local server and run again with --force to replace it (a backup is kept).`);
  process.exit(1);
}
if (exists) {
  const backup = join(directory, 'workspace.backup-' + now.toISOString().replace(/[:.]/g, '-') + '.json');
  await copyFile(file, backup);
  console.log('Backed up the old workspace to ' + backup);
}
await writeFile(file + '.tmp', JSON.stringify(workspace, null, 2) + '\n', { mode: 0o600 });
await rename(file + '.tmp', file);
const counts = { listings, contacts, leads, conversations, whatsappThreads, deals, tasks, calendar, activity };
console.log('Seeded ' + file);
console.log(Object.entries(counts).map(([key, rows]) => `  ${key}: ${rows.length}`).join('\n'));
