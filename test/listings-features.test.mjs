// Mandates, seller updates and matching (B1 to B3): permissions, reminders, matching and old data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import pg from 'pg';
import { collectReminders, remindersFor } from '../src/feature-registry.mjs';
import '../src/features.mjs';
import { mandateList, missingFor, saveMandate } from '../src/mandates.mjs';
import { areaKey, buyersFor, events, listingsFor, matchSearch, offerOf, searchFrom, suggestion } from '../src/matching.mjs';
import { composeUpdate, finished, reminders as updateReminders, saveFeedback } from '../src/seller-updates.mjs';
import { actorFor } from '../src/permissions.mjs';
import { closeDatabases } from '../src/postgres-storage.mjs';
import { openStore } from '../src/store.mjs';

const zaDay = offset => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date(Date.now() + offset * 86_400_000));
const members = [{ id: 'pat', name: 'Pat', role: 'principal', branchId: 'north' }, { id: 'amy', name: 'Amy', role: 'agent', branchId: 'north' },
  { id: 'ned', name: 'Ned', role: 'agent', branchId: 'north' }, { id: 'rory', name: 'Rory', role: 'read-only', branchId: 'north' }];
const roster = { members, teams: [], branches: [] };
const actor = id => actorFor({ ...roster, agency: true, id, role: members.find(row => row.id === id).role });
const listing = (id, extra = {}) => ({ id, title: 'Fictional ' + id, area: 'Sea Point, Cape Town', price: 3_000_000, status: 'Active', bedrooms: 3, bathrooms: 2, ownerId: 'amy', ...extra });
const contact = (id, ownerId, extra = {}) => ({ id, name: 'Fictional ' + id, phones: [], emails: [], kind: 'Buyer', ownerId, customFields: [], ...extra });
const search = (contactId, extra = {}) => searchFrom({ deal: 'buy', priceMaxCents: 300_000_000, areas: ['Sea Point'], bedrooms: 3, ...extra }, null, contactId, { id: 'amy' });
const empty = () => ({ listings: [], contacts: [], calendar: [], leads: [], mandates: [], attachments: [], buyerSearches: [], listingOffers: [],
  viewingFeedback: [], sellerUpdates: [], featureSettings: {}, reminderDismissals: [] });

test('a city typed after the suburb without a comma does not hide a match', () => {
  const fits = (wanted, has) => Boolean(matchSearch(search('c', { areas: [wanted] }), listing('l', { area: has }), 'buy'));
  for (const [wanted, has] of [['Sea Point', 'Sea Point Cape Town'], ['Sea Point Cape Town', 'Sea Point'], ['Sea Point Cape Town', 'Sea Point, Cape Town'],
    ['Cape Town', 'Sea Point Cape Town'], ['Summerstrand', 'Summerstrand Port Elizabeth'], ['Port Elizabeth', 'Summerstrand, Port Elizabeth'],
    ['sea   POINT  cape town', 'Sea Point'], ['Sea Point Cape Town 8005', 'Sea Point'], ['Sea Point South Africa', 'Seapoint'],
    ['Sea Point, Cape Town, Western Cape', 'Sea Point'], ['Sea Point', 'Sea Point Cape Town Western Cape, South Africa'], ['Sea Point', 'Sea Point, 8005'],
    ['Sea P\u00f3int', 'sea point']]) {
    assert.ok(fits(wanted, has), wanted + ' / ' + has);
  }
  for (const [wanted, has] of [['Sea Point', 'Green Point Cape Town'], ['Green Point Cape Town', 'Sea Point, Cape Town'], ['Point', 'Sea Point Cape Town'],
    ['Sea Point', 'Three Anchor Bay Cape Town'], ['London', 'East London'],
    ['Cape Town', 'Claremont'], ['Sea Point Cape Town', 'Claremont Cape Town'], ['Sea Point Cape Town', 'Cape Town'], ['Green Point 8005', 'Sea Point 8005'],
    ['Somerset', 'Somerset West'], ['Sea Point South Africa', 'Claremont South Africa']]) {
    assert.ok(!fits(wanted, has), wanted + ' / ' + has);
  }
});

test('areas match forgivingly but never across different names', () => {
  assert.equal(areaKey('Sea Point'), areaKey(' seapoint '));
  const fits = (wanted, has) => Boolean(matchSearch(search('c', { areas: [wanted] }), listing('l', { area: has }), 'buy'));
  for (const [wanted, has] of [['sea point', 'Seapoint'], ['Seapoint', 'Sea Point, Cape Town'], ['Cape Town', 'Sea Point, Cape Town'], ['St. James', 'St James']]) {
    assert.ok(fits(wanted, has), wanted + ' / ' + has);
  }
  for (const [wanted, has] of [['Sea Point', 'Green Point'], ['Point', 'Sea Point, Cape Town'], ['Parkview', 'Parkhurst'], ['Sea Point', 'Sea Point East']]) {
    assert.ok(!fits(wanted, has), wanted + ' / ' + has);
  }
});

test('matches say why, near misses come after, and rent never meets sale', () => {
  const wanted = search('c', { priceMinCents: 200_000_000, bathrooms: 2 });
  assert.deepEqual(matchSearch(wanted, listing('a'), 'buy'), { near: false, reasons: ['within budget', 'right area', 'enough bedrooms', 'enough bathrooms'] });
  assert.deepEqual(matchSearch(wanted, listing('b', { price: 3_150_000, bedrooms: 2 }), 'buy'),
    { near: true, reasons: ['right area', 'enough bathrooms', 'R150 000 over budget', 'one bedroom short'] });
  assert.deepEqual(matchSearch(wanted, listing('c', { bedrooms: null }), 'buy').reasons.at(-1), 'bedrooms not recorded on the listing');
  for (const far of [{ price: 4_000_000 }, { price: 1_000_000 }, { bedrooms: 1 }, { price: 3_100_000, bedrooms: 2, bathrooms: 1 }]) {
    assert.equal(matchSearch(wanted, listing('d', far), 'buy'), null, JSON.stringify(far));
  }
  assert.equal(matchSearch(wanted, listing('e'), 'rent'), null);
  const state = empty();
  assert.equal(offerOf(state, listing('r', { price: 15_000 })), 'rent');
  state.mandates = [{ id: 'm', type: 'Rental' }];
  assert.equal(offerOf(state, listing('m', { price: 250_000 })), 'rent');
  state.listingOffers = [{ id: 'm', offer: 'buy' }];
  assert.equal(offerOf(state, listing('m', { price: 250_000 })), 'buy');
  assert.throws(() => search('c', { priceMaxCents: null, areas: [], bedrooms: null }), { status: 400 });
});

test('strict matches first; paused searches and archived contacts are left out', () => {
  const state = empty();
  state.contacts = [contact('one', 'amy'), contact('two', 'ned'), contact('gone', 'amy', { archivedAt: '2026-01-01' }), contact('resting', 'amy')];
  state.buyerSearches = [search('one', { bedrooms: 4 }), search('one'), search('two', { bedrooms: 4 }), search('gone'), search('resting', { paused: true })];
  const found = buyersFor(state, listing('l'));
  assert.deepEqual([...found].map(([id, match]) => [id, match.near]), [['one', false], ['two', true]]);
  state.listings = [listing('near', { bedrooms: 2 }), listing('fit'), listing('draft', { status: 'Draft' })];
  assert.deepEqual(listingsFor(state, [search('one')]).map(row => [row.listing.id, row.near]), [['fit', false], ['near', true]]);
});

test('a listing that goes Active or gets cheaper tells each agent with a buyer once', () => {
  const state = empty();
  state.contacts = [contact('one', 'amy'), contact('two', 'amy'), contact('three', 'ned'), contact('open', '')];
  state.buyerSearches = ['one', 'two', 'three', 'open'].map(id => search(id, { priceMaxCents: 400_000_000 }));
  const rows = (before, after) => events({ ...state, listings: before }, { ...state, listings: after }, roster).map(row => [row.memberId, row.title, row.key]);
  const draft = listing('l', { status: 'Draft' }), live = listing('l'), cheaper = listing('l', { price: 2_900_000 });
  assert.deepEqual(rows([draft], [live]), [['amy', '2 of your buyers match a listing', 'l:3000000:amy'], ['ned', '1 of your buyers matches a listing', 'l:3000000:ned']]);
  assert.deepEqual(rows([live], [cheaper]).map(row => row[1]), ['2 of your buyers match a price drop', '1 of your buyers matches a price drop']);
  assert.deepEqual(rows([live], [listing('l', { title: 'Renamed' })]), []);
  assert.deepEqual(rows([cheaper], [live]), [], 'a price rise says nothing');
});

test('a starting point comes from enquiries and contact fields, and is not saved', () => {
  const state = empty();
  state.listings = [listing('l')];
  state.leads = [{ contactId: 'c', listingId: 'l', ownerId: 'amy' }];
  const found = suggestion(state, contact('c', 'amy', { kind: 'Buyer', customFields: [{ name: 'Budget', value: 'R3.5 million' }] }), actor('amy'));
  assert.deepEqual([found.deal, found.areas, found.priceMaxCents, found.bedrooms, found.from], ['buy', ['Sea Point'], 350_000_000, 3, 'their enquiries and their contact fields']);
  assert.equal(suggestion(state, contact('d', 'amy'), actor('amy')), null);
  assert.equal(suggestion(state, contact('c', 'amy'), actor('ned')), null, 'a colleague\'s enquiry says nothing to someone who cannot open it');
  assert.equal(state.buyerSearches.length, 0);
});

test('mandate reminders come 30, 14 and 3 days before expiry, and the list follows reach', () => {
  const state = empty();
  state.listings = [listing('a'), listing('b', { ownerId: 'ned' }), listing('sold', { status: 'Sold' })];
  saveMandate(state, actor('amy'), 'a', { type: 'Sole', signed: '2026-01-05', start: '2026-01-05', expiry: '2026-03-31', commissionPercent: 5 });
  saveMandate(state, actor('ned'), 'b', { type: 'Open' });
  saveMandate(state, actor('amy'), 'sold', { type: 'Sole', expiry: '2026-03-02' });
  const rows = collectReminders(state, '2026-03-01', {}).filter(row => row.feature === 'mandates');
  assert.deepEqual(rows.map(row => [row.title, row.recordId, row.due, row.leadDays]), [['Sole mandate expires', 'a', '2026-03-31', [30, 14, 3]]]);
  assert.equal(remindersFor(state, actor('amy'), '2026-03-01').length, 1);
  assert.equal(remindersFor(state, actor('ned'), '2026-03-01').length, 0);
  assert.equal(remindersFor(state, actor('pat'), '2026-03-01').length, 1);

  assert.deepEqual(missingFor(state, 'a'), ['a signed disclosure form']);
  state.attachments = [{ recordType: 'listing', recordId: 'a', purpose: 'disclosure' }];
  assert.deepEqual(missingFor(state, 'a'), []);
  const list = mandateList(state, actor('pat'), '2026-03-01');
  assert.deepEqual([list.expiring.map(row => row.listingId), list.missing.map(row => row.listingId)], [['a'], ['b']]);
  assert.deepEqual(mandateList(state, actor('pat'), '2026-04-01').expired.map(row => row.listingId), ['a']);
  assert.throws(() => saveMandate(state, actor('amy'), 'a', { start: '2026-02-02', expiry: '2026-02-01' }), { status: 400 });
  assert.throws(() => saveMandate(state, actor('amy'), 'a', { commissionPercent: 5, commissionCents: 100 }), { status: 400 });
});

test('the seller update is plain, counts only, and correct with nothing to report', () => {
  const state = empty();
  const range = { from: zaDay(-6), to: zaDay(0), today: zaDay(0), sellerName: 'Sam Fictional', agentName: 'Amy' };
  const quiet = composeUpdate(state, listing('l'), range);
  assert.equal(quiet.body, 'No new enquiries this week.\nNo viewings this week.');
  assert.match(quiet.greeting, /^Hello Sam,/);

  state.leads = [['Property24', 'portal'], ['Property24', 'portal'], ['Manual enquiry', 'manual']].map(([source, channel]) =>
    ({ listingId: 'l', kind: 'enquiry', source, channel, name: 'Secret Buyer', phone: '+27820000000', receivedAt: new Date().toISOString() }));
  state.calendar = [{ id: 'v1', listingId: 'l', kind: 'Viewing', status: 'Completed', date: zaDay(-1), time: '10:00', duration: 30, title: 'Viewing with Secret Buyer' },
    { id: 'v2', listingId: 'l', kind: 'Viewing', status: 'Scheduled', date: zaDay(-1), time: '11:00', duration: 30 },
    { id: 'v3', listingId: 'l', kind: 'Viewing', status: 'Cancelled', date: zaDay(-1), time: '12:00', duration: 30 }];
  saveFeedback(state, actor('amy'), state.calendar[0], { interest: 'Interested', price: 'Too high', comment: 'Secret Buyer 082 000 0000 is desperate' });
  const busy = composeUpdate(state, listing('l'), range);
  assert.equal(busy.body, ['3 new enquiries this week: Property24 (2), Direct (1).', '1 viewing this week.',
    'What viewers said: 1 was interested.', 'On price: 1 said it is too high.'].join('\n'));
  assert.doesNotMatch(JSON.stringify(busy), /Secret|082|desperate/);
  assert.equal(finished(state.calendar[1]), true);
  assert.equal(finished(state.calendar[2]), false);
  assert.equal(finished({ ...state.calendar[1], date: zaDay(2) }), false);
});

test('the update reminder is off alone, 14 days in an agency, and only after a first update', () => {
  const state = empty();
  state.listings = [listing('a'), listing('quiet')];
  state.sellerUpdates = [{ id: 'u', listingId: 'a', at: '2026-03-01T09:00:00.000Z' }];
  assert.deepEqual(updateReminders(state, '2026-03-14', { agency: true }), []);
  assert.deepEqual(updateReminders(state, '2026-03-15', { agency: true }).map(row => [row.recordId, row.due]), [['a', '2026-03-15']]);
  assert.deepEqual(updateReminders(state, '2026-06-01', { agency: false }), []);
  state.featureSettings = { 'seller-updates': { days: 7 } };
  assert.equal(updateReminders(state, '2026-03-08', { agency: false }).length, 1);
});

test('a 2.5 workspace opens unchanged and gains only empty collections', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-listings-'));
  try {
    const old = { listings: [{ id: 'old', title: 'Old listing', area: 'Gardens', price: 1, status: 'Active' }], conversations: [], whatsappThreads: [] };
    await writeFile(join(directory, 'workspace.json'), JSON.stringify(old));
    const state = (await openStore(directory, { demo: false })).snapshot();
    assert.deepEqual(state.listings, old.listings);
    assert.deepEqual([state.mandates, state.buyerSearches, state.listingOffers, state.viewingFeedback, state.sellerUpdates], [[], [], [], [], []]);
    assert.deepEqual(remindersFor(state, actorFor()), []);
    if (!process.env.SYLON_STORAGE) assert.ok(JSON.parse(await readFile(join(directory, 'workspace.json'))).listings.length);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('2,000 listings and 10,000 contacts match quickly', () => {
  const areas = ['Sea Point', 'Gardens', 'Green Point', 'Claremont', 'Rondebosch', 'Parkhurst', 'Sandton', 'Umhlanga'];
  const state = empty();
  state.listings = Array.from({ length: 2000 }, (_, i) => listing('l' + i, { area: areas[i % 8] + ', City', price: 1_000_000 + (i % 40) * 100_000, bedrooms: 1 + i % 4 }));
  state.contacts = Array.from({ length: 10_000 }, (_, i) => contact('c' + i, members[i % 3].id));
  state.buyerSearches = state.contacts.map((row, i) => search(row.id, { areas: [areas[i % 8], areas[(i + 3) % 8]], bedrooms: 1 + i % 4, priceMaxCents: (15 + i % 30) * 10_000_000 }));
  Object.freeze(state.contacts);
  const time = work => { const start = performance.now(); work(); return Math.round(performance.now() - start); };
  const onListing = time(() => buyersFor(state, state.listings[0]));
  const onContact = time(() => listingsFor(state, [state.buyerSearches[0]]));
  const priceDrops = time(() => events({ ...state, listings: state.listings.map((row, i) => i < 50 ? { ...row, price: row.price + 1 } : row) }, state, roster));
  console.log('matching: listing ' + onListing + ' ms, contact ' + onContact + ' ms, 50 price drops ' + priceDrops + ' ms');
  assert.ok(onListing < 500 && onContact < 500 && priceDrops < 3000);
});

// ---- Through the server: two agents, a principal and a read-only member. ----

async function agencyServer(env) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-listings-'));
  const operator = randomUUID() + randomUUID();
  const server = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, OPENAI_API_KEY: '',
    SYLON_PILOT_WHATSAPP_FILE: '', SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const address = await Promise.race([
    once(createInterface({ input: server.stdout }), 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  const api = async (path, method = 'GET', body, who, code = 200) => {
    const response = await fetch(address + '/api/' + path, { method,
      headers: { ...who?.headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    assert.equal(response.status, code, method + ' ' + path + ' as ' + (who?.name ?? 'operator') + ': ' + await response.clone().text());
    return response.json();
  };
  const accept = async (token, name) => {
    const response = await fetch(address + '/api/session/accept-invite', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, token, password: 'Fictional fixture password' }) });
    assert.equal(response.status, 200);
    const { account, workspace } = await response.json();
    return { id: account.id, name, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  const pat = await accept((await api('pilot/invites', 'POST', { email: 'pat@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201)).token, 'Fictional Pat');
  await api('agency', 'POST', { action: 'create', name: 'Fictional Listings Realty' }, pat, 201);
  pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
  const branchId = (await api('agency', 'GET', undefined, pat)).agency.branches[0].id;
  const invite = async (name, role) => accept((await api('agency/invites', 'POST', { email: name.toLowerCase() + '@example.test', role, branchId }, pat, 201)).token, name);
  return { api, address, pat, amy: await invite('Amy', 'agent'), ned: await invite('Ned', 'agent'), rory: await invite('Rory', 'read-only'),
    async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; await rm(directory, { recursive: true, force: true }); } };
}

async function throughTheServer({ api, address, pat, amy, ned, rory }) {
  const home = { title: 'Fictional flat', area: 'Seapoint, Cape Town', price: 3_000_000, status: 'Draft', bedrooms: 3 };
  const { record } = await api('listings', 'POST', home, amy, 201);
  const seller = await api('people', 'POST', { name: 'Sam Seller', phones: ['0820000001'] }, amy, 201);
  const buyer = await api('people', 'POST', { name: 'Bella Buyer' }, ned, 201);
  const mandate = 'features/mandates/' + record.id, matching = 'features/matching/', updates = 'features/seller-updates/';

  // Mandates: the listing's agent and managers; a read-only member looks; another agent sees nothing.
  assert.equal((await api(mandate, 'GET', undefined, amy)).missing.length, 2);
  await api(mandate, 'GET', undefined, ned, 403);
  await api(mandate, 'PUT', { type: 'Sole' }, ned, 403);
  await api(mandate, 'PUT', { type: 'Sole' }, rory, 403);
  await api(mandate + '/carried', 'POST', {}, amy);
  await api(mandate, 'PUT', { type: 'Sole', sellerId: seller.id, signed: zaDay(0), expiry: zaDay(10) }, amy);
  const saved = await api(mandate, 'GET', undefined, rory);
  assert.deepEqual([saved.sellerName, saved.canEdit, saved.mandate.carriedOn[0].byName], ['Sam Seller', false, 'Amy']);
  await api('features/mandates', 'GET', undefined, amy, 403);
  assert.equal((await api('features/mandates', 'GET', undefined, pat)).expiring[0].listingId, record.id);
  assert.equal((await api('reminders', 'GET', undefined, amy)).rows[0].title, 'Sole mandate expires');
  assert.equal((await api('reminders', 'GET', undefined, ned)).rows.length, 0);
  const pdf = Buffer.from('%PDF-1.4 fictional').toString('base64');
  await api('attachments/listing/' + record.id, 'POST', { purpose: 'disclosure', name: 'disclosure.pdf', content: pdf }, amy, 201);
  await api('attachments/listing/' + record.id + '?purpose=disclosure', 'GET', undefined, ned, 403);
  assert.deepEqual((await api(mandate, 'GET', undefined, amy)).missing, []);

  // What the buyer wants: their agent and managers change it, everyone who sees the contact reads it.
  const wants = { deal: 'buy', priceMaxCents: 320_000_000, areas: ['Sea Point'], bedrooms: 3 };
  await api(matching + 'contact/' + buyer.id, 'POST', wants, amy, 403);
  await api(matching + 'contact/' + buyer.id, 'POST', wants, rory, 403);
  const { search: kept } = await api(matching + 'contact/' + buyer.id, 'POST', wants, ned, 201);
  assert.equal((await api(matching + 'contact/' + buyer.id, 'GET', undefined, amy)).canEdit, false);
  assert.equal((await api(matching + 'contact/' + buyer.id, 'GET', undefined, ned)).matches.length, 0, 'a draft is not offered to buyers');
  // Ned's notification stream hears about it when the listing goes Active.
  const listening = new AbortController();
  const stream = await fetch(address + '/api/events', { headers: ned.headers, signal: listening.signal });
  const heard = (async () => {
    let text = '';
    for await (const chunk of stream.body) {
      text += Buffer.from(chunk).toString();
      if (text.includes('buyerMatch')) return text;
    }
    return text;
  })().catch(error => error.name);
  await api('listings/' + record.id, 'PUT', { ...home, status: 'Active' }, amy);
  assert.match(await Promise.race([heard, new Promise(resolve => setTimeout(resolve, 8000, 'silence'))]), /1 of your buyers matches a listing/);
  listening.abort();
  assert.deepEqual((await api(matching + 'contact/' + buyer.id, 'GET', undefined, ned)).matches.map(row => row.listingId), [record.id]);
  const buyers = await api(matching + 'listing/' + record.id, 'GET', undefined, amy);
  assert.deepEqual(buyers.rows.map(row => [row.name, row.near, row.agent]), [['Bella Buyer', false, 'Ned']]);
  await api(matching + 'listing/' + record.id, 'PUT', { offer: 'rent' }, ned, 403);
  // A viewing Ned held on Amy's listing: Ned's note stays private, the choices reach the update.
  const viewing = { title: 'Viewing with Bella', date: zaDay(-1), time: '10:00', duration: 30, kind: 'Viewing', status: 'Completed', listingId: record.id };
  const appointment = (await api('calendar', 'POST', viewing, ned, 201)).record;
  const feedback = updates + 'viewing/' + appointment.id;
  await api(feedback, 'PUT', { interest: 'Maybe', price: 'About right', comment: 'Bella is nervous' }, ned);
  await api(feedback, 'GET', undefined, amy, 404);
  await api(feedback, 'PUT', { interest: 'Maybe' }, rory, 403);
  const update = await api(updates + record.id, 'GET', undefined, amy);
  assert.match(update.body, /1 viewing this week\.\nWhat viewers said: 1 is still thinking about it\./);
  assert.doesNotMatch(update.greeting + update.body + update.signoff, /Bella|nervous/);
  assert.deepEqual([update.notes, update.seller.name, update.last], [[], 'Sam Seller', null], 'Amy cannot see Ned\'s appointment, so not its note');
  assert.equal((await api(updates + record.id, 'GET', undefined, pat)).notes[0].comment, 'Bella is nervous');
  await api(updates + record.id, 'GET', undefined, ned, 403);
  await api(updates + record.id, 'POST', {}, rory, 403);
  await api(updates + record.id, 'POST', { from: update.from, to: update.to }, amy);
  assert.equal((await api(updates + record.id, 'GET', undefined, amy)).last.by, 'Amy');
  await api(updates + 'settings', 'PUT', { days: 7 }, amy, 403);
  assert.equal((await api(updates + 'settings', 'GET', undefined, amy)).days, 14);
  await api(updates + 'settings', 'PUT', { days: 7 }, pat);

  const exported = await api('workspaces/' + pat.headers['X-Sylon-Workspace'] + '/export', 'GET', undefined, pat);
  assert.deepEqual([exported.features.mandates.length, exported.features.matching.length, exported.features['seller-updates'].sellerUpdates.length], [1, 1, 1]);
  await api(matching + 'contact/' + buyer.id + '/' + kept.id, 'PUT', { ...wants, paused: true }, ned);
  assert.equal((await api(matching + 'listing/' + record.id, 'GET', undefined, amy)).rows.length, 0);
  await api(matching + 'contact/' + buyer.id + '/' + kept.id, 'DELETE', undefined, ned);
}

test('each member sees and changes only what their role allows', { timeout: 180000 }, async () => {
  const fixture = await agencyServer({});
  try { await throughTheServer(fixture); } finally { await fixture.stop(); }
});

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
test('the same on PostgreSQL', { skip: !databaseURL, timeout: 240000 }, async () => {
  const namespace = 'list_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const pool = new pg.Pool({ connectionString: databaseURL });
  const fixture = await agencyServer({ DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1' });
  try {
    await throughTheServer(fixture);
    const { rows } = await pool.query('SELECT 1 FROM sylon_private.records WHERE namespace=$1 LIMIT 1', [namespace]);
    assert.equal(rows.length, 1);
  } finally {
    await fixture.stop();
    for (const table of ['state', 'store_meta', 'records', 'blobs']) await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`, [namespace]);
    await pool.end();
    await closeDatabases();
  }
});
