import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addDemoData, demoDataStatus, DEMO_DATASET } from '../src/demo-data.mjs';
import { openStore } from '../src/store.mjs';
import { calendarEvent, calendarFile } from '../src/calendar.mjs';
import { contactList, profile, saveContact } from '../src/contacts.mjs';
import { leadQueue } from '../src/leads.mjs';
import { takeLeadAction } from '../src/lead-routing.mjs';
import { overviewData } from '../src/overview.mjs';
import { queue, saveDeal, saveTask, defaultPipelines } from '../src/work.mjs';
import { report } from '../src/work-insights.mjs';
import { selectLocalSources } from '../src/local-ai.mjs';

const now = new Date('2026-11-25T12:00:00+02:00');
const actor = { id: 'local', manage: true, agency: false, members: [{ id: 'local', name: 'Local agent' }], memberIds: ['local'], teams: [] };
const counts = { listings: 12, contacts: 24, leads: 20, conversations: 16, tasks: 24, calendar: 24, deals: 10 };

async function fixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-demo-records-'));
  try {
    const store = await openStore(directory, { demo: false });
    await run(store, directory);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('the connected demo dataset persists once without pretending a provider is connected', async () => fixture(async (store, directory) => {
  assert.equal(demoDataStatus(store.snapshot()).loaded, false);
  let result;
  await store.update(state => { result = addDemoData(state, { now }); });
  assert.equal(result.added, true);
  assert.deepEqual(result.counts, counts);
  assert.equal(result.anchorDay, '2026-11-25');
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  for (const [key, count] of Object.entries(counts)) {
    assert.equal(state[key].length, count, key);
    assert.ok(state[key].every(row => row.demo && row.demoDataset === DEMO_DATASET), key);
    assert.equal(new Set(state[key].map(row => row.id)).size, count, key + ' unique IDs');
  }
  assert.deepEqual(state.whatsappThreads, []);
  assert.equal(state.activity, undefined);
  assert.ok(state.contacts.every(row => row.phones.length === 0 && row.emails.every(email => email.endsWith('@sylon-demo.test'))));
  assert.ok(state.leads.every(row => !row.phone && !row.whatsappThreadId));
  assert.equal(state.leadSources.at(-1).enabled, false);
  const reopened = await openStore(directory, { demo: false });
  assert.deepEqual(demoDataStatus(reopened.snapshot()), demoDataStatus(state));
  assert.deepEqual(reopened.snapshot().contacts, state.contacts);
}));

test('adding demo records preserves existing records and settings byte for byte', () => {
  const state = {
    listings: [{ id: 'real-property', title: 'Existing listing', custom: { keep: true } }],
    contacts: [{ id: 'real-contact', name: 'Existing contact', private: 'preserve me' }],
    leads: [{ id: 'real-lead', message: 'Existing enquiry', status: 'open' }],
    conversations: [{ id: 'real-chat', contact: 'Existing contact', notes: 'Original notes' }],
    tasks: [{ id: 'real-task', due: '2026-11-26', title: 'Original task' }],
    calendar: [{ id: 'real-calendar', title: 'Original appointment' }],
    deals: [{ id: 'real-deal', value: 123456, commission: 789 }],
    pipelines: [{ id: 'sales', name: 'Custom sales', stages: ['New', 'Done'] }],
    leadSources: [{ id: 'real-source', enabled: true, keyHash: 'private-test-value' }],
    whatsappThreads: [{ id: 'real-whatsapp', brainAccess: 'excluded', messages: [] }],
    unrelated: { keep: true }, localBrainUsage: [{ day: '2026-11-24', requests: 3 }]
  };
  const before = structuredClone(state);
  addDemoData(state, { now });
  for (const key of [...Object.keys(counts), 'pipelines', 'leadSources', 'whatsappThreads']) {
    assert.deepEqual(state[key].slice(0, before[key].length), before[key], key);
  }
  assert.deepEqual(state.unrelated, before.unrelated);
  assert.deepEqual(state.localBrainUsage, before.localBrainUsage);
  assert.equal(state.pipelines.find(row => row.id === 'sales').name, 'Custom sales');
  for (const deal of state.deals.slice(1)) assert.ok(state.pipelines.find(row => row.id === deal.pipelineId).stages.includes(deal.stage));
});

test('repeat loading never resets edited, rescheduled, completed or deleted demo records', async () => fixture(async store => {
  await store.update(state => addDemoData(state, { now }));
  await store.update(state => {
    state.contacts[0].name = 'Edited demo contact';
    state.tasks[0].completedAt = now.toISOString();
    state.calendar[0].date = '2026-12-12';
    state.leads[0].deletedAt = now.toISOString();
    state.conversations.pop();
  });
  const before = store.snapshot();
  const result = addDemoData(before, { now: new Date('2027-01-10T12:00:00+02:00') });
  assert.equal(result.added, false);
  assert.deepEqual(before, store.snapshot());
}));

test('demo records work with contact, lead, calendar, task and report projections and edits', async () => fixture(async store => {
  await store.update(state => addDemoData(state, { now }));
  const state = structuredClone(store.snapshot()); // a scratch copy: saved records are shared and frozen
  assert.equal(contactList(state, new URLSearchParams()).results.length, 24);
  assert.equal(leadQueue(state, actor, 'open').total, 11);
  assert.equal(leadQueue(state, actor, 'worked').total, 9);
  assert.equal(queue(state, actor, '2026-11-25').length, 20);
  for (const person of state.contacts) {
    const details = profile(state, person.id);
    assert.equal(details.contact.name, person.name);
    for (const relative of person.relatedIds) assert.ok(state.contacts.some(row => row.id === relative));
  }
  for (const row of [...state.leads, ...state.conversations, ...state.tasks, ...state.calendar, ...state.deals]) {
    if (row.contactId) assert.ok(state.contacts.some(contact => contact.id === row.contactId), row.id + ' contact');
    if (row.listingId) assert.ok(state.listings.some(listing => listing.id === row.listingId), row.id + ' listing');
    if (row.leadId) assert.equal(state.leads.find(lead => lead.id === row.leadId)?.contactId, row.contactId, row.id + ' lead');
    if (row.dealId) assert.equal(state.deals.find(deal => deal.id === row.dealId)?.contactId, row.contactId, row.id + ' deal');
    if (row.conversationId) assert.equal(state.conversations.find(chat => chat.id === row.conversationId)?.contactId, row.contactId, row.id + ' conversation');
  }
  for (const appointment of state.calendar) {
    assert.equal(calendarEvent(appointment, state, appointment.id).date, appointment.date);
    assert.match(calendarFile(appointment), /BEGIN:VEVENT/);
  }
  assert.ok(state.calendar.filter(row => row.date === '2026-11-25' && row.status === 'Scheduled').length >= 4);
  assert.ok(state.calendar.some(row => row.kind === 'Follow-up' && row.date === '2026-11-25'));
  assert.ok(state.tasks.some(row => !row.completedAt && row.due < '2026-11-25'));
  assert.ok(state.tasks.some(row => !row.completedAt && row.due === '2026-11-25'));
  assert.ok(state.tasks.some(row => row.completedAt));
  assert.ok(state.conversations.every(row => !/\btoday\b|\btomorrow\b/i.test(row.notes)));
  assert.match(state.listings[5].description, /2026-12-01/);
  for (const deal of state.deals.filter(row => row.closedAt)) assert.ok(deal.stageAt <= deal.closedAt && deal.createdAt <= deal.stageAt);
  assert.ok(overviewData(state, '2026-11-25').followUps.length > 0);
  const reports = report(state, actor, new URLSearchParams(), '2026-11-25');
  assert.equal(reports.totals.leads, 20);
  assert.equal(reports.totals.won, 2);
  assert.equal(reports.totals.viewings, 1);
  const firstContact = state.contacts[0];
  assert.equal(saveContact(state, firstContact.id, { ...firstContact, notes: 'Edited demo notes' }, actor, () => true).notes, 'Edited demo notes');
  const task = state.tasks[0];
  assert.equal(saveTask(state, { ...task, title: 'Edited demo task' }, actor, task, now).title, 'Edited demo task');
  const deal = state.deals[0];
  assert.equal(saveDeal(state, { ...deal, notes: 'Edited demo deal' }, actor, deal, now).notes, 'Edited demo deal');
  const lead = state.leads[0];
  takeLeadAction(state, lead, { action: 'worked' }, actor, now);
  assert.equal(lead.status, 'worked');
}));

test('AI evidence includes useful linked demo facts and dates use the Johannesburg day', () => {
  const state = { listings: [], contacts: [], leads: [], conversations: [], tasks: [], calendar: [], deals: [], whatsappThreads: [], pipelines: structuredClone(defaultPipelines) };
  const afterLocalMidnight = new Date('2026-11-24T22:15:00Z');
  const result = addDemoData(state, { now: afterLocalMidnight });
  assert.equal(result.anchorDay, '2026-11-25');
  const evidence = selectLocalSources(state, 'What did Amara Jacobs ask and when is her viewing?');
  const chat = evidence.find(row => row.key.endsWith(state.conversations[0].id));
  assert.ok(chat);
  assert.match(chat.facts.notes, /10:30/);
  assert.equal(chat.facts.listing.askingPriceZAR, 3950000);
  assert.ok(selectLocalSources(state, 'Draft a reply for the latest conversation').some(row => row.key.endsWith(state.conversations[0].id)));
});

test('record ID collisions and invalid dates fail before modifying the workspace', () => {
  const state = { listings: [{ id: DEMO_DATASET + '-listing-01', title: 'Keep this row' }] };
  const before = structuredClone(state);
  assert.throws(() => addDemoData(state, { now }), error => error.status === 409);
  assert.deepEqual(state, before);
  assert.throws(() => addDemoData(state, { now: 'not a date' }), error => error.status === 400);
  assert.deepEqual(state, before);
});
