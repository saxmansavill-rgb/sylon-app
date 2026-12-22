import { HttpError } from './listing-details.mjs';
import { localDay } from './overview.mjs';

export const DEMO_DATASET = 'sylon-demo-v1';
const collections = ['listings', 'contacts', 'leads', 'conversations', 'tasks', 'calendar', 'deals'];
const id = (kind, number) => DEMO_DATASET + '-' + kind + '-' + String(number + 1).padStart(2, '0');
const fictional = 'Fictional demo record for exploring Sylon.';
const actor = 'local';

const properties = [
  ['14 Jacaranda Close', 'Bryanston, Johannesburg', 3950000, 'Active', 4, 3, 310, 'Sale. Two secure garages, a covered patio and a separate study. The seller confirmed the garages are included.'],
  ['8 Lantern Mews', 'Parkhurst, Johannesburg', 2450000, 'Active', 3, 2, 175, 'Sale. Renovated kitchen and a small garden. Pet approval has not been confirmed by the body corporate.'],
  ['27 Harbour Loft', 'Sea Point, Cape Town', 5800000, 'Active', 2, 2, 128, 'Sale. Lift access, balcony and one basement parking bay. The seller can offer vacant occupation after transfer.'],
  ['6 Cedar Walk', 'Fourways, Johannesburg', 3200000, 'Under offer', 3, 2.5, 240, 'Sale. An offer has been received. The agent must review the offer conditions before making commitments.'],
  ['11 Willow Court', 'Rosebank, Johannesburg', 18500, 'Active', 2, 2, 94, 'Rental at R18,500 per month. One basement bay. The deposit is still to be confirmed; do not invent payment instructions.'],
  ['3 Pine Ridge', 'Claremont, Cape Town', 23500, 'Active', 3, 2, 160, 'Rental at R23,500 per month. Occupation is available next month, subject to an approved application and signed lease.'],
  ['19 Fern Terrace', 'Linden, Johannesburg', 3700000, 'Draft', 4, 2.5, 285, 'Sale. Photography and the seller mandate are outstanding. This property is not ready to advertise.'],
  ['22 Elm Avenue', 'Centurion, Pretoria', 2650000, 'Sold', 3, 2, 210, 'Sale completed in the demo history. The buyer is waiting for the final handover checklist.'],
  ['5 Orchard Mews', 'Somerset West, Cape Town', 2150000, 'Sold', 2, 2, 118, 'Sale completed in the demo history. Follow up with the buyer after occupation.'],
  ['9 Hillcrest Studio', 'Morningside, Durban', 12500, 'Active', 1, 1, 62, 'Rental at R12,500 per month. Furnished studio with one parking bay. Internet is not included in the rent.'],
  ['16 Lakeside Drive', 'Faerie Glen, Pretoria', 4500000, 'Under offer', 4, 3, 345, 'Sale. The buyer proposed an inspection condition. That condition has not yet been accepted by the seller.'],
  ['4 Acacia Gardens', 'Waterkloof, Pretoria', 1750000, 'Active', 2, 1.5, 105, 'Sale. Ground-floor townhouse with a private courtyard. Two covered parking spaces are confirmed.']
];

const people = [
  ['Amara Jacobs', 'Buyer', 'Working', 0, 'Needs a four-bedroom home with a study. Budget up to R4.1 million.'],
  ['Noah Dlamini', 'Buyer', 'New', 1, 'Wants a pet-friendly garden home. Body-corporate pet approval needs checking.'],
  ['Lindi Mokoena', 'Buyer', 'Working', 2, 'Moving to Cape Town. Asked for a video viewing before visiting.'],
  ['Ethan Naidoo', 'Buyer', 'Client', 3, 'Submitted an offer and wants the agent to explain the next steps.'],
  ['Priya Pillay', 'Tenant', 'Working', 4, 'Needs a two-bedroom rental near the Gautrain. Budget R19,000 per month.'],
  ['Sipho Khumalo', 'Tenant', 'New', 5, 'Looking for a family rental. Wants the application checklist.'],
  ['Zara Williams', 'Buyer', 'Nurture', 6, 'Interested once photography and the mandate are complete.'],
  ['Daniel Petersen', 'Buyer', 'Closed', 7, 'Demo sale completed. A handover checklist is still due.'],
  ['Thandi Ndlovu', 'Buyer', 'Closed', 8, 'Demo sale completed. Would appreciate a post-occupation check-in.'],
  ['Aisha Davids', 'Tenant', 'Working', 9, 'Asked whether internet is included in the furnished studio.'],
  ['Oliver Botha', 'Buyer', 'Working', 10, 'Proposed an inspection condition. Seller acceptance is not confirmed.'],
  ['Maya Reddy', 'Buyer', 'New', 11, 'A first-time buyer who needs a courtyard and covered parking.'],
  ['Grace van Wyk', 'Seller', 'Client', 0, 'Seller of Jacaranda Close. Confirmed the two garages are included.'],
  ['Ben Adams', 'Seller', 'Client', 1, 'Seller of Lantern Mews. Will ask the body corporate about pets.'],
  ['Naledi Molefe', 'Seller', 'Working', 2, 'Seller of Harbour Loft. Prefers viewings after 15:00.'],
  ['Ruan Smit', 'Seller', 'Client', 3, 'Needs an agent review of the Cedar Walk offer conditions.'],
  ['Fatima Khan', 'Landlord', 'Client', 4, 'Landlord of Willow Court. Deposit requirements are still being checked.'],
  ['Andre Visser', 'Landlord', 'Working', 5, 'Wants the Pine Ridge application reviewed before occupation is agreed.'],
  ['Leah Daniels', 'Seller', 'Working', 6, 'Fern Terrace photography and the signed mandate are outstanding.'],
  ['Nkosana Maseko', 'Landlord', 'Nurture', 9, 'Hillcrest Studio landlord. Confirmed internet is excluded from rent.'],
  ['Joel Jacobs', 'Buyer', 'Working', 0, 'Co-buyer with Amara. Needs room for a home office.'],
  ['Imani Dlamini', 'Buyer', 'New', 1, 'Co-buyer with Noah. Has a small dog.'],
  ['Theo Petersen', 'Buyer', 'Closed', 7, 'Co-buyer with Daniel. Will attend the handover.'],
  ['Anika Reddy', 'Buyer', 'New', 11, 'Co-buyer with Maya. Wants the viewing directions.']
];

const exchanges = [
  ['Phone', 'Amara confirmed a viewing for today at 10:30 at Jacaranda Close and asked whether both garages are included. The seller confirmed both garages are included.', 'Send the viewing directions and confirm the two garages', 0],
  ['Email', 'Noah asked whether a small dog would be allowed at Lantern Mews. Body-corporate pet approval has not been confirmed.', 'Ask the seller for the pet rules before replying', 0],
  ['WhatsApp', 'Lindi asked for a Harbour Loft video viewing tomorrow at 15:00. That time is saved in the demo calendar.', 'Prepare a short video-viewing agenda', 1],
  ['Phone', 'Ethan asked about the Cedar Walk offer conditions and transfer process. The offer needs the agent to review its conditions.', 'Review the offer conditions with the seller', -1],
  ['Email', 'Priya asked about Willow Court occupation and the deposit. The monthly rent is R18,500. The deposit is not confirmed.', 'Confirm the deposit with Fatima before replying', 0],
  ['WhatsApp', 'Sipho requested the Pine Ridge rental application checklist. Occupation depends on an approved application and signed lease.', 'Prepare the rental application checklist', 1],
  ['Phone', 'Zara wants to view Fern Terrace once the photography and seller mandate are complete. No viewing has been agreed.', 'Check when the property will be ready to market', 3],
  ['Email', 'Daniel asked for the Elm Avenue handover checklist after the completed demo sale.', 'Prepare the handover checklist', -2],
  ['Phone', 'Thandi said the move to Orchard Mews went well and asked who to contact for meter readings.', 'Check in after occupation', 2],
  ['WhatsApp', 'Aisha asked whether Hillcrest Studio rent includes internet. The landlord confirmed that internet is excluded.', 'Explain that the R12,500 monthly rent excludes internet', 0],
  ['Email', 'Oliver proposed an inspection condition for Lakeside Drive. The seller has not accepted it yet.', 'Discuss the inspection condition with the seller', -1],
  ['Phone', 'Maya asked to view Acacia Gardens and whether parking is covered. Two covered spaces are confirmed.', 'Send viewing options and parking details', 1],
  ['Email', 'Grace confirmed that both secure garages at Jacaranda Close are included in the sale.', 'Give Amara the confirmed garage information', 0],
  ['Phone', 'Ben offered to ask the Lantern Mews body corporate about the pet rules.', 'Follow up on the body-corporate rules', 1],
  ['Email', 'Naledi said Harbour Loft viewings should be after 15:00. No other special viewing restrictions were supplied.', 'Confirm the video-viewing preparation', 1],
  ['WhatsApp', 'Ruan asked the agent to review the Cedar Walk offer before confirming any condition to the buyer.', 'Review the offer and arrange a seller call', 0]
];

function dates(now) {
  const today = localDay(now);
  const day = offset => new Date(Date.parse(today + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
  const at = (offset, time = '10:00') => new Date(day(offset) + 'T' + time + ':00+02:00').toISOString();
  const recent = hours => new Date(now.valueOf() - hours * 3600000).toISOString();
  return { today, day, at, recent };
}

function marker(state) {
  return state.demoDatasets?.[DEMO_DATASET];
}

export function demoDataStatus(state) {
  const loaded = marker(state);
  return {
    dataset: DEMO_DATASET, loaded: Boolean(loaded), removed: Boolean(loaded?.removedAt),
    seededAt: loaded?.seededAt ?? null, anchorDay: loaded?.anchorDay ?? null,
    counts: loaded?.counts ?? Object.fromEntries(collections.map(key => [key, 0]))
  };
}

/** Call inside store.update. This adds the dataset once and never resets edited records. */
export function addDemoData(state, { now = new Date() } = {}) {
  const when = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(when.valueOf())) throw new HttpError(400, 'Use a valid date for the demo workspace.');
  if (marker(state)) return { ...demoDataStatus(state), added: false };
  const { today, day, at, recent } = dates(when);
  const month = new Date(today + 'T12:00:00Z');
  const nextMonth = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const seededAt = when.toISOString();
  const common = { demo: true, demoDataset: DEMO_DATASET };
  const rows = Object.fromEntries(collections.map(key => [key, []]));
  const pipelineRows = [];
  const pipeline = (key, name, stages) => {
    const existing = state.pipelines?.find(row => row.id === key && stages.every(stage => row.stages.includes(stage)));
    if (existing) return existing.id;
    const row = { id: id('pipeline', pipelineRows.length), name: 'Demo ' + name, stages, ...common };
    pipelineRows.push(row);
    return row.id;
  };
  const sales = pipeline('sales', 'sales', ['Enquiry', 'Viewing', 'Offer', 'Transfer']);
  const rentals = pipeline('rentals', 'rentals', ['Enquiry', 'Viewing', 'Application', 'Lease']);

  properties.forEach(([title, area, price, status, bedrooms, bathrooms, sizeM2, description], index) => {
    rows.listings.push({ id: id('listing', index), title, area, price, status, bedrooms, bathrooms, sizeM2,
      description: fictional + ' ' + description.replace('next month', 'from ' + nextMonth), property24Url: null, photo: null, ...common });
  });

  people.forEach(([name, kind, stage, listingIndex, notes], index) => {
    const related = { 0: 20, 1: 21, 7: 22, 11: 23, 20: 0, 21: 1, 22: 7, 23: 11 }[index];
    rows.contacts.push({ id: id('contact', index), name, kind, stage, ownerId: actor,
      phones: [], emails: [name.toLowerCase().replace(/[^a-z]+/g, '.') + '@sylon-demo.test'],
      source: 'Demo agency', tags: ['Demo', kind], notes: fictional + ' ' + notes,
      customFields: [{ name: 'Demo property', type: 'text', value: properties[listingIndex][0] }],
      relatedIds: related === undefined ? [] : [id('contact', related)], blockedChannels: [],
      createdAt: at(-21 + index % 10), updatedAt: recent(index), ...common });
  });

  const sourceId = id('source', 0);
  people.slice(0, 20).forEach(([name, type, , listingIndex, notes], index) => {
    const listing = rows.listings[listingIndex];
    const worked = [3, 7, 8, 12, 13, 14, 15, 16, 17].includes(index);
    const receivedAt = recent(index === 0 ? 0.1 : index * 5 + 0.25);
    const responseDueAt = new Date(Date.parse(receivedAt) + (index === 1 ? 90 : 30) * 60000).toISOString();
    const history = [{ action: 'received', reason: 'Fictional demo enquiry added to the local workspace', actorId: actor, at: receivedAt }];
    const firstResponseAt = worked ? new Date(Date.parse(receivedAt) + 12 * 60000).toISOString() : '';
    if (worked) history.push({ action: 'worked', reason: 'Worked enquiry in the fictional demo history', actorId: actor, at: firstResponseAt });
    rows.leads.push({ id: id('lead', index), externalId: id('enquiry', index), kind: 'enquiry', type, tags: ['Demo'], campaign: {},
      occurredAt: receivedAt, receivedAt, responseDueAt, sourceId, source: 'Demo agency · enquiries', channel: 'manual',
      contactId: id('contact', index), name, phone: '', email: rows.contacts[index].emails[0],
      message: fictional + ' ' + notes, listingId: listing.id, listingReference: listing.id, listingMatch: 'Demo listing reference',
      territory: listing.area, price: listing.price, consent: { contactAboutEnquiry: false, tracking: false },
      reviewReason: '', createdBy: actor, ownerId: '', pool: null, routingReason: 'Demo workspace',
      status: worked ? 'worked' : 'open', ...(worked ? { firstResponseAt, firstResponseOwnerId: actor } : {}),
      ...(!worked && Date.parse(responseDueAt) < when.valueOf() ? { escalatedAt: seededAt } : {}), history, ...common });
  });

  exchanges.forEach(([channel, notes, nextAction, due], index) => {
    const [name, , , listingIndex] = people[index];
    rows.conversations.push({ id: id('conversation', index), contact: name, contactId: id('contact', index), channel,
      listingId: id('listing', listingIndex), notes: fictional + ' ' + notes.replace(/\btoday\b/g, day(0)).replace(/\btomorrow\b/g, day(1)),
      nextAction, followUp: day(due), updatedAt: recent(index), ...common });
  });

  const dealSpecs = [
    [0, 'sales', 'Viewing', 'Open', 3950000, 138250, 14],
    [1, 'sales', 'Enquiry', 'Open', 2450000, 85750, 21],
    [2, 'sales', 'Viewing', 'Open', 5800000, 203000, 28],
    [3, 'sales', 'Offer', 'Open', 3100000, 108500, 10],
    [4, 'rentals', 'Application', 'Open', 222000, 18500, 7],
    [5, 'rentals', 'Viewing', 'Open', 282000, 23500, 12],
    [6, 'sales', 'Enquiry', 'Lost', 3700000, 129500, -3],
    [7, 'sales', 'Transfer', 'Won', 2650000, 92750, -5],
    [8, 'sales', 'Transfer', 'Won', 2150000, 75250, -2],
    [9, 'rentals', 'Lease', 'Open', 150000, 12500, 5]
  ];
  dealSpecs.forEach(([contactIndex, kind, stage, outcome, value, commission, close], index) => {
    const [name, , , listingIndex] = people[contactIndex];
    const title = properties[listingIndex][0] + (kind === 'rentals' ? ' lease' : ' sale') + ' · Demo';
    const createdAt = at(-14 - index);
    const stageAt = at(outcome === 'Open' ? -(index % 6) - 1 : close - 2);
    const closedAt = outcome === 'Open' ? '' : at(close);
    const participant = { 0: 12, 1: 13, 2: 14, 3: 15, 4: 16, 5: 17, 6: 18, 7: 22, 9: 19 }[contactIndex];
    rows.deals.push({ id: id('deal', index), title, pipelineId: kind === 'sales' ? sales : rentals, stage, outcome,
      contactId: id('contact', contactIndex), listingId: id('listing', listingIndex), leadId: id('lead', contactIndex), ownerId: actor,
      value: value * 100, commission: commission * 100, expectedClose: day(close),
      notes: fictional + ' ' + (kind === 'rentals' ? 'Value is the twelve-month lease total; commission is the agreed demo letting fee.' : 'Sale figures are illustrative; all amounts are in rand.'),
      participantIds: participant === undefined ? [] : [id('contact', participant)], documentUrl: '', documents: [], createdAt, stageAt, updatedAt: closedAt || stageAt,
      closedAt, ...(closedAt ? { closedOwnerId: actor } : {}), history: [
        { action: 'stage', by: actor, at: stageAt, stage, pipelineId: kind === 'sales' ? sales : rentals },
        ...(closedAt ? [{ action: 'outcome', by: actor, at: closedAt, outcome, ownerId: actor }] : [])
      ], ...common });
  });

  const taskOffsets = [-3, -2, -1, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, -4, -3, -2, -1];
  people.forEach(([name, , , listingIndex], index) => {
    const completed = index >= 20;
    const dealId = index < rows.deals.length ? rows.deals[index].id : '';
    const review = Boolean(dealId && index % 4 === 3);
    const kind = review ? 'Document review' : ['Call', 'Follow-up', 'Viewing'][index % 3];
    const purpose = review ? 'Review the next deal documents for ' : kind === 'Call' ? 'Call ' : kind === 'Viewing' ? 'Prepare the viewing for ' : 'Follow up with ';
    rows.tasks.push({ id: id('task', index), title: purpose + name + ' · Demo', kind,
      priority: !completed && index < 6 ? 'Urgent' : 'Normal', due: day(taskOffsets[index]), repeat: '', ownerId: actor,
      contactId: id('contact', index), listingId: id('listing', listingIndex), leadId: index < 20 ? id('lead', index) : '',
      dealId, threadId: '', documentId: '', documentLabel: review ? (rows.deals[index].outcome === 'Won' ? 'Handover checklist' : 'Offer conditions checklist') : '',
      notes: fictional + ' ' + (exchanges[index]?.[2] ?? 'Check the next step with this contact and record the outcome.'),
      createdAt: at(-8), completedAt: completed ? at(taskOffsets[index], '16:00') : '',
      ...(completed ? { completedBy: actor, outcome: 'Completed' } : {}),
      history: [{ action: 'created', by: actor, at: at(-8) }, ...(completed ? [{ action: 'completed', by: actor, at: at(taskOffsets[index], '16:00'), outcome: 'Completed' }] : [])], ...common });
  });

  const slots = [
    [0, '10:30', 60], [0, '11:00', 45], [1, '15:00', 45], [-1, '14:00', 60],
    [0, '14:00', 30], [1, '10:00', 60], [3, '11:30', 60], [-2, '09:00', 45],
    [-1, '15:00', 30], [0, '16:00', 30], [2, '14:30', 60], [1, '12:30', 45],
    [2, '09:00', 30], [2, '11:00', 30], [3, '15:30', 45], [3, '09:30', 30],
    [4, '10:00', 30], [4, '13:00', 45], [5, '10:30', 60], [5, '14:00', 30],
    [6, '09:30', 60], [6, '11:00', 60], [7, '15:00', 45], [7, '16:00', 45]
  ];
  people.forEach(([name, , , listingIndex], index) => {
    const [offset, time, duration] = slots[index];
    const kind = [0, 1, 2, 3, 5, 6, 10, 11, 18, 20, 21, 22].includes(index) ? 'Viewing' : 'Follow-up';
    const status = offset < 0 ? 'Completed' : index === 6 ? 'Cancelled' : 'Scheduled';
    rows.calendar.push({ id: id('appointment', index), title: (kind === 'Viewing' ? 'Viewing · ' : 'Call · ') + name + ' · Demo',
      date: day(offset), time, duration, kind, status, contactId: id('contact', index), listingId: id('listing', listingIndex),
      conversationId: index < exchanges.length ? id('conversation', index) : '', leadId: index < 20 ? id('lead', index) : '',
      dealId: index < rows.deals.length ? rows.deals[index].id : '', threadId: '', ownerId: actor,
      updatedAt: recent(index), completedOwnerId: status === 'Completed' ? actor : '', sequence: 0, ...common });
  });

  const source = { id: sourceId, label: 'Demo agency · enquiries', kind: 'manual', enabled: false, listingId: '', responseMinutes: 30,
    rules: [], fallback: { mode: 'queue' }, health: { received: 0, duplicates: 0, failed: 0, lastReceivedAt: null, lastFailureAt: null, lastFailure: '' }, ...common };
  const pending = { ...rows, pipelines: pipelineRows, leadSources: [source] };
  for (const [collection, added] of Object.entries(pending)) {
    if (added.some(row => state[collection]?.some(existing => existing.id === row.id))) {
      throw new HttpError(409, 'Demo record IDs are already in use. Your workspace has not been changed.');
    }
  }
  for (const [collection, added] of Object.entries(pending)) (state[collection] ??= []).push(...added);
  const counts = Object.fromEntries(collections.map(collection => [collection, rows[collection].length]));
  (state.demoDatasets ??= {})[DEMO_DATASET] = { seededAt, anchorDay: today, counts };
  return { ...demoDataStatus(state), added: true };
}

// Removing the examples. Nothing the person made or changed is ever removed, nor an example linked to such a record.
// Lists Sylon writes by itself say nothing about what the person did.
const ownWrites = new Set(['demoDatasets', 'activity', 'notifications', 'notificationSettings', 'writes', 'workWrites', 'workflowAlerts',
  'workflowEvents', 'attachmentAudit', 'documentAudit', 'reminderLog', 'reminderDismissals', 'alertDismissals', 'alertReceipts', 'savedFilters']);
const exampleIds = new RegExp(DEMO_DATASET + '-[a-z]+-\\d+', 'g');

// A record as the person sees it: without empty values that a later version fills in, or what Sylon's own routing
// checks add to an enquiry (its reply time passing, or an owner who is not on the team).
const automatic = row => !row.actorId && (row.action === 'overdue' || row.action === 'reassigned');
function essence(value, key) {
  if (Array.isArray(value)) {
    const rows = (key === 'history' ? value.filter(row => !automatic(row)) : value).map(row => essence(row));
    return rows.length ? rows : undefined;
  }
  if (value && typeof value === 'object') {
    const entries = Object.keys(value).filter(name => name !== 'escalatedAt' && name !== 'routingReason').sort()
      .map(name => [name, essence(value[name], name)]).filter(([, part]) => part !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value === '' || value === null || value === false ? undefined : value;
}
const unchanged = (row, original) => Boolean(original) && JSON.stringify(essence(row)) === JSON.stringify(essence(original));

/** Call inside store.update. Examples are compared with what was first added, rebuilt from the same moment. */
export function removeDemoData(state, { now = new Date() } = {}) {
  const loaded = marker(state);
  if (!loaded || loaded.removedAt) return { removed: 0, kept: loaded?.kept ?? 0 };
  const sets = [...collections, 'pipelines', 'leadSources'];
  const first = { pipelines: JSON.parse(JSON.stringify((state.pipelines ?? []).filter(row => !row.demoDataset))) };
  addDemoData(first, { now: new Date(loaded.seededAt) });
  // Only what the examples added: the workspace's own pipelines were lent to the rebuild above.
  const originals = new Map(sets.flatMap(key => (first[key] ?? []).filter(row => row.demoDataset).map(row => [row.id, row])));

  const examples = new Map(sets.flatMap(key => (state[key] ?? []).filter(row => originals.has(row.id)).map(row => [row.id, row])));
  const refs = value => [...new Set(JSON.stringify(value)?.match(exampleIds) ?? [])];
  const changed = new Set([...examples].filter(([id, row]) => !unchanged(row, originals.get(id))).map(([id]) => id));
  // The person's own: records they made, and examples they changed. A lead they moved to Deleted stays but holds nothing.
  const roots = [...changed].filter(id => !examples.get(id).deletedAt).map(id => [id, examples.get(id)]);
  for (const [name, value] of Object.entries(state)) {
    if (ownWrites.has(name) || !value || typeof value !== 'object') continue;
    for (const [key, entry] of Object.entries(value)) {
      // A FICA file, permission or mandate has the id of its contact or listing, and is the person's own.
      if (!sets.includes(name) || !examples.has(entry?.id)) roots.push([undefined, Array.isArray(value) ? entry : [key, entry]]);
    }
  }
  const keep = new Set(changed);
  for (const [, record] of roots) for (const id of refs(record)) keep.add(id);
  const changedRoots = new Set(roots.map(([id]) => id).filter(Boolean));
  for (const [id, row] of examples) if (refs(row).some(other => changedRoots.has(other))) keep.add(id);
  // A kept record never points at one that is gone.
  for (const id of keep) for (const other of refs(examples.get(id))) keep.add(other);

  const gone = new Set([...examples.keys()].filter(id => !keep.has(id)));
  let removed = 0;
  let kept = 0;
  for (const key of sets) {
    if (!state[key]) continue;
    if (collections.includes(key)) {
      removed += state[key].filter(row => gone.has(row.id)).length;
      kept += state[key].filter(row => originals.has(row.id) && !gone.has(row.id)).length;
    }
    state[key] = state[key].filter(row => !gone.has(row.id));
  }
  if (state.activity) state.activity = state.activity.filter(row => !gone.has(row.recordId) && !gone.has(row.contactId));
  if (kept) Object.assign(loaded, { removedAt: new Date(now).toISOString(), kept });
  else delete state.demoDatasets[DEMO_DATASET];
  return { removed, kept };
}
