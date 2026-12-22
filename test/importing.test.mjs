// Importing contacts and listings from spreadsheets (docs/importing.md): reading, what is never guessed, who may, and
// hostile files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import '../src/features.mjs';
import { importContacts, readContactFile, readPhones } from '../src/contact-import.mjs';
import { importListings, readListingFile, readPrice } from '../src/listing-import.mjs';
import { maxRows, readTable } from '../src/table-import.mjs';
import { normalizePhone } from '../src/contacts.mjs';
import { actorFor } from '../src/permissions.mjs';
import { events } from '../src/matching.mjs';
import { closeDatabases } from '../src/postgres-storage.mjs';
import { decodeText, exampleFile } from '../public/import-file.js';

const me = { ...actorFor({}), id: '' };
const empty = () => ({ contacts: [], listings: [], listingOffers: [], marketingPermissions: [], doNotContact: [] });
const contacts = async (state, csv, data = {}) => importContacts(state, await readContactFile({ csv, ...data }), data, me);
const listings = async (state, csv, data = {}) => importListings(state, await readListingFile({ csv, ...data }), data, actorFor({}));
const reasons = result => result.rows.map(row => row.reason ?? row.status);

test('South African numbers are stored with +27, however a spreadsheet wrote them', () => {
  for (const value of ['821234567', '082 123 4567', '27821234567', '+27 (0)82 123 4567', '0027821234567', '(082) 123-4567']) {
    assert.equal(normalizePhone(value), '+27821234567', value);
  }
  assert.equal(normalizePhone('+44 20 7946 0958'), '+442079460958', 'another country stays');
  assert.equal(normalizePhone('612345678'), '+27612345678');
  assert.deepEqual(readPhones('082 123 4567 / 83 999 0000; n/a').phones, ['+27821234567', '+27839990000']);
  assert.deepEqual(readPhones('821234567').changes, [{ from: '821234567', to: '+27821234567', restored: true }]);
  assert.match(readPhones('2.78212E+10').problem, /spreadsheet turned/);
  assert.match(readPhones('212345678').problem, /no area code/, 'a landline without its 0 is not read as Morocco');
  assert.match(readPhones('4567890').problem, /no area code/);
  assert.match(readPhones('082 123 4567 / 083').problem, /“083” is not/, 'one bad number is not quietly dropped');
});

test('semicolons, tabs, quoted line breaks, headings by their common names and no headings at all', async () => {
  const state = empty();
  const semicolon = await contacts(state, '\ufeffFirst Name;Surname;Cell;E-mail;Notes\r\nThandi;"Mokoena";821234567;THANDI@example.test;"Two\r\nlines; here"\r\n', { commit: true });
  assert.equal(semicolon.added, 1);
  assert.deepEqual([state.contacts[0].name, state.contacts[0].phones, state.contacts[0].emails, state.contacts[0].notes, state.contacts[0].source, state.contacts[0].ownerId],
    ['Thandi Mokoena', ['+27821234567'], ['thandi@example.test'], 'Two\nlines; here', 'Imported', '']);
  const tabs = await contacts(state, 'Name\tMobile\tTel\nSipho "Big" Dube\t083 000 0001\t011 000 0002', { commit: true });
  assert.deepEqual([tabs.added, state.contacts[1].name, state.contacts[1].phones], [1, 'Sipho "Big" Dube', ['+27830000001', '+27110000002']]);
  const bare = await readContactFile({ csv: 'Lerato,084 000 0003\nMia,084 000 0004' });
  assert.deepEqual([bare.table.headings, bare.table.header, bare.table.rows.length], [false, ['Column A', 'Column B'], 2]);
  const chosen = importContacts(state, await readContactFile({ csv: 'Lerato,084 000 0003', columns: { name: 0, phone: 1 } }), {}, me);
  assert.equal(chosen.counts.ready, 1);
  assert.equal((await readContactFile({ csv: 'sep=;\nName;Cell\nA;0820000000' })).table.delimiter, ';');
});

test('the preview saves nothing, says why per row, and the same file twice adds nothing', async () => {
  const state = empty();
  state.contacts.push({ id: 'old', name: 'Old', phones: ['+27820000009'], emails: [] });
  const csv = 'Name,Phone,Email,Type\nAnna,0820000001,,buyer\nAnna again,082 000 0001,,\nOld,820000009,,\nNo details,,,\nBad,12,,\nOdd,0820000002,,Investor\n,0820000003,,';
  const preview = await contacts(state, csv);
  assert.deepEqual(preview.counts, { ready: 1, duplicate: 2, invalid: 4 });
  assert.deepEqual(reasons(preview).slice(1, 4), ['Same phone or email as row 2.', 'Already in Sylon.', 'There is no phone number or email address.']);
  assert.match(preview.rows[5].reason, /Type “Investor” is not one of Buyer/);
  assert.equal(state.contacts.length, 1, 'a preview saves nothing');
  assert.equal((await contacts(state, csv, { commit: true })).added, 1);
  assert.equal((await contacts(state, csv, { commit: true })).added, 0);
  assert.equal(state.contacts.length, 2);
  // The rows to fix come back with their reasons, and can be imported once corrected.
  assert.match(preview.fix, /"Name","Phone","Email","Type","Problem"/);
  const corrected = preview.fix.replace('"12"', '"083 000 0009"').replace('"Investor"', '"Seller"');
  const again = await contacts(state, corrected, { commit: true });
  assert.deepEqual([again.added, again.counts.invalid], [2, 2]);
});

test('hostile files: formulas, markup, huge cells, thousands of columns, stray quotes and too many rows', async () => {
  const state = empty();
  const formulas = await contacts(state, 'Name,Phone,Notes,Tags\n"=HYPERLINK(""http://x.test"")",0820000001,@SUM(A1),+cmd\n<img src=x onerror=alert(1)>,0820000002,-2+3,\n12,x\u202e,,', { commit: true });
  assert.equal(formulas.added, 2);
  const { contactsCsv } = await import('../src/contacts.mjs');
  const exported = contactsCsv(state.contacts);
  assert.match(exported, /"'=HYPERLINK/, 'a formula is guarded when exported again');
  assert.doesNotMatch(exported, /(^|,)"[=+\-@]/m);
  // And the guard comes off when that export is imported again.
  assert.equal((await contacts(state, exported)).counts.duplicate, 2);
  const huge = await contacts(state, 'Name,Phone\n' + 'x'.repeat(100_000) + ',0820000003\n' + 'a@'.repeat(1000) + ',' + '1 '.repeat(5000));
  assert.deepEqual(huge.counts, { ready: 0, duplicate: 0, invalid: 2 });
  assert.ok(JSON.stringify(huge.rows).length < 1000, 'a huge cell is not echoed back');
  await assert.rejects(readTable(Array(3000).fill('a').join(',') + '\n1'), /too many columns/);
  await assert.rejects(readTable(Array(300).fill('a').join(',') + '\n1'), /too many columns/);
  await assert.rejects(readTable('Name\n' + 'a\n'.repeat(maxRows + 1)), /2 000 rows/);
  await assert.rejects(readTable('a'.repeat(2_000_001)), /too large/);
  await assert.rejects(readTable('PK\u0000\u0000'), /not a text file/);
  await assert.rejects(readTable('Name,Phone\n\n'), /no rows/);
  await assert.rejects(readContactFile({ csv: 'Name,Phone\nA,1', columns: { name: 7 } }), /Choose columns/);
  // A stray quote stays text; it never swallows the rows below it.
  const stray = await readTable('Name,Phone\n"Al,0820000001\nBo,0820000002\n"6" pipe,3');
  assert.deepEqual(stray.rows.map(row => row.cells), [['"Al', '0820000001'], ['Bo', '0820000002'], ['"6" pipe', '3']]);
  // Each of these took quadratic time or worse when read carelessly.
  const start = performance.now();
  await readTable('a\n' + '"'.repeat(1_900_000));
  await assert.rejects(readTable('a,b\n"x' + ',""a'.repeat(400_000)), /columns/);
  await contacts(state, 'Name,Phone,Email\nA,0820000001,' + 'a@' + 'a.'.repeat(900) + ' ');
  assert.ok(performance.now() - start < 3000);
});

test('2 000 contacts are read and added quickly', async () => {
  const state = empty();
  const csv = 'Name,Cell\n' + Array.from({ length: maxRows }, (_, index) => 'Person ' + index + ',08' + (20000000 + index)).join('\n');
  const start = performance.now();
  assert.equal((await contacts(state, csv, { commit: true })).added, 2000);
  assert.ok(performance.now() - start < 3000);
});

test('who may import: the principal, admins and someone working alone', async () => {
  const members = [['pat', 'principal'], ['ada', 'admin'], ['bea', 'branch-manager'], ['lee', 'team-leader'], ['amy', 'agent'], ['rory', 'read-only']]
    .map(([id, role]) => ({ id, role, name: id }));
  const contactFile = await readContactFile({ csv: 'Name,Cell\nA,0820000001' });
  const listingFile = await readListingFile({ csv: 'Title,Suburb,Price\nA,B,R1m' });
  for (const { id, role } of members) {
    const actor = actorFor({ id, role, agency: true, members });
    for (const [run, file] of [[importContacts, contactFile], [importListings, listingFile]]) {
      if (role === 'principal' || role === 'admin') assert.equal(run(empty(), file, { commit: true }, actor).added, 1, role);
      else assert.throws(() => run(empty(), file, { commit: true }, actor), { status: 403 }, role);
    }
  }
});

test('prices are read, and anything unclear is shown instead of guessed', () => {
  const read = { 'R 1 250 000': 1_250_000, '1,250,000': 1_250_000, 'R1.25m': 1_250_000, 'R1,25m': 1_250_000, 'R 1.25 million': 1_250_000,
    '1.250.000': 1_250_000, 'R1 250 000,00': 1_250_000, '1250000.00': 1_250_000, 'ZAR 950k': 950_000, 'R2 450 000,-': 2_450_000, 'R18 500': 18_500 };
  for (const [value, price] of Object.entries(read)) assert.equal(readPrice(value).price, price, value);
  assert.deepEqual(readPrice('R18 500 per month'), { price: 18500, monthly: true });
  assert.deepEqual(readPrice('R800 pm'), { price: 800, monthly: true });
  for (const value of ['', 'POA', '1.250', '950', '1 25', '12,50,000', '1,250m', '1.250k', 'R1m - R1.2m', 'from R900 000', '1.25E+06', '-5', '1250000.50', 'R2 000 000 000 000']) {
    assert.ok(readPrice(value).problem, value);
  }
});

test('no cell of either import can hold the server up, and odd words are not a status', async () => {
  const fills = [' ', '\t', '1', '1 ', '1,', '1.', '.', 'a', 'a ', '-', "'", '"" ', '0 0', 'R ', 'm²', 'bed ', 'www.', 'a@', 'a.', '\u00a0'];
  for (const [read, headings, sample] of [[listings, ['Title', 'Suburb', 'City', 'Price', 'For sale or to let', 'Status', 'Beds', 'Baths', 'Size', 'Description', 'Link'], ['1 Oak', 'Gardens', '', 'R1m', '', '', '', '', '', '', '']],
    [contacts, ['Name', 'First name', 'Surname', 'Phone', 'Email', 'Type', 'Stage', 'Source', 'Tags', 'Notes'], ['Al', '', '', '0820000001', '', '', '', '', '', '']]]) {
    for (let column = 0; column < headings.length; column++) {
      const rows = fills.map(fill => sample.map((value, index) => index === column ? '1' + fill.repeat(19_990 / fill.length) + 'x' : value).join('|'));
      const start = performance.now();
      await read(empty(), 'sep=;\n' + [headings.join('|'), ...rows].join('\n').replaceAll(';', '.').replaceAll('|', ';'));
      assert.ok(performance.now() - start < 400, headings[column] + ' took ' + Math.round(performance.now() - start) + ' ms');
    }
  }
  const odd = await listings(empty(), 'Title,Suburb,Price,Status,For sale or to let\nA,Gardens,R1m,constructor,\nB,Gardens,R1m,,constructor');
  assert.deepEqual(odd.counts, { ready: 0, duplicate: 0, invalid: 2 });
});

test('listings: sale or letting, status, sizes, links and duplicates', async () => {
  const state = empty();
  state.listings.push({ id: 'old', title: '1 Old Road', area: 'Gardens, Cape Town', price: 1, status: 'Active', property24Url: 'https://www.property24.com/x/9' });
  const csv = ['Address;Suburb;City;Price;Type;Status;Beds;Baths;Size;Description;Link',
    '2 Oak;Gardens;Cape Town;R2,5m;For sale;Active;3 beds;2,5;1 200 m²;Sunny;www.property24.com/x/1',
    '3 Elm;Gardens;;R 18 500 pm;;;;;;;https://privateproperty.co.za/a',
    'Changed name;Gardens;;R2m;;;;;;;http://property24.com/x/9/',
    '1 old road;Gardens;Cape Town;R2m;;;;;;;',
    '2 Oak;Gardens;Cape Town;R2,5m;;;;;;;',
    '4 Ash;Gardens;;R1m;;Gone;;;;;', '5 Fir;Gardens;;R1m;;;two;;;;', '6 Yew;;;R1m;;;;;;;', '7 Bay;Gardens;;R1m;;;;;;;javascript:alert(1)',
    '8 Box;Gardens;;R9 500 pm;For sale;;;;;;'].join('\n');
  const file = await readListingFile({ csv, columns: { offer: 4 } });
  const result = importListings(state, file, { commit: true }, actorFor({}));
  assert.deepEqual(reasons(result), ['ready', 'ready', 'Already in Sylon.', 'Already in Sylon.', 'The same property as row 2.',
    'Status “Gone” is not one of Draft, Active, Under offer, Sold.', 'Bedrooms “two” is not a number.', 'There is no suburb or area.',
    'Link “javascript:alert(1)” is not a web address.', 'The row says both for sale and to let.']);
  const [oak, elm] = state.listings;
  assert.deepEqual([oak.title, oak.area, oak.price, oak.status, oak.bedrooms, oak.bathrooms, oak.sizeM2, oak.property24Url, oak.ownerId],
    ['2 Oak', 'Gardens, Cape Town', 2_500_000, 'Active', 3, 2.5, 1200, 'https://www.property24.com/x/1', 'local']);
  assert.deepEqual([elm.status, elm.property24Url, elm.description], ['Draft', null, 'Portal link: https://privateproperty.co.za/a']);
  assert.deepEqual(state.listingOffers.map(row => row.offer), ['buy', 'rent']);
  assert.equal((await listings(state, csv, { commit: true, columns: { offer: 4 } })).added, 0);
  // Two units with their own links are two listings, and so are a sale and a letting.
  const units = await listings(empty(), 'Title,Suburb,Price,For sale or to let,Link\nThe Gables,Sea Point,R1m,,https://www.property24.com/a\nThe Gables,Sea Point,R1m,,https://www.property24.com/b\nOak,Town,R1m,For sale,\nOak,Town,R9 000,To let,');
  assert.equal(units.counts.ready, 4);
});

test('an import of many listings does not notify agents listing by listing', () => {
  const listing = index => ({ id: 'l' + index, title: 'L', area: 'Gardens', price: 1_000_000, status: 'Active' });
  const state = { listings: [], listingOffers: [], mandates: [], contacts: [{ id: 'c', name: 'C', ownerId: 'amy', phones: [], emails: [] }],
    buyerSearches: [{ id: 's', contactId: 'c', deal: 'buy', areas: [], types: [], priceMinCents: null, priceMaxCents: null, bedrooms: null, bathrooms: null }] };
  const roster = { members: [{ id: 'amy' }] };
  const added = count => events(state, { ...state, listings: Array.from({ length: count }, (_, index) => listing(index)) }, roster);
  assert.equal(added(2).length, 2);
  assert.equal(added(50).length, 0);
});

test('files are read as UTF-8, UTF-16 or Windows-1252, a workbook is refused, and the examples import cleanly', async () => {
  assert.equal(decodeText(Buffer.from('\ufeffName\nZoë')).replace('\ufeff', ''), 'Name\nZoë');
  assert.equal(decodeText(Buffer.from('Name\nZo\xeb', 'latin1')), 'Name\nZoë');
  assert.equal(decodeText(Buffer.from('\ufeffName\nZoë', 'utf16le')), 'Name\nZoë');
  assert.throws(() => decodeText(Buffer.from('PK\x03\x04')), /Excel workbook/);
  assert.throws(() => decodeText(new Uint8Array(2_500_001)), /too large/);
  for (const delimiter of [',', ';']) {
    assert.deepEqual((await contacts(empty(), exampleFile('contacts', delimiter))).counts, { ready: 2, duplicate: 0, invalid: 0 });
    assert.deepEqual((await listings(empty(), exampleFile('listings', delimiter))).counts, { ready: 2, duplicate: 0, invalid: 0 });
  }
});

// ---- Through the server, as an agency. ----

async function agencyServer(env) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-importing-'));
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
  await api('agency', 'POST', { action: 'create', name: 'Fictional Import Realty' }, pat, 201);
  pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
  const branchId = (await api('agency', 'GET', undefined, pat)).agency.branches[0].id;
  const invite = async (name, role) => accept((await api('agency/invites', 'POST', { email: name.toLowerCase() + '@example.test', role, branchId }, pat, 201)).token, name);
  return { api, address, pat, amy: await invite('Amy', 'agent'), ada: await invite('Ada', 'admin'), bea: await invite('Bea', 'branch-manager'), rory: await invite('Rory', 'read-only'),
    async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; await rm(directory, { recursive: true, force: true }); } };
}

async function throughTheServer({ api, pat, amy, ada, bea, rory }) {
  const csv = 'First name;Surname;Cell\nThandi;Mokoena;821234567\nNo;Number;';
  const listingCsv = 'Title,Suburb,Price,For sale or to let,Status\n9 Fictional Way,Gardens,R1.25m,To let,Active';
  for (const who of [amy, bea, rory]) {
    for (const body of [{ csv, inspect: true }, { csv }, { csv, commit: true }]) await api('people/import', 'POST', body, who, 403);
    await api('listings/import', 'POST', { csv: listingCsv, commit: true }, who, 403);
  }
  const inspected = await api('people/import', 'POST', { csv, inspect: true }, pat);
  assert.deepEqual([inspected.columns.firstName, inspected.columns.surname, inspected.columns.phone, inspected.rowCount], [0, 1, 2, 2]);
  await api('features/marketing/add', 'POST', { values: '082 123 4567' }, pat);
  const preview = await api('people/import', 'POST', { csv }, pat);
  assert.deepEqual([preview.counts.ready, preview.counts.invalid, preview.doNotContact, preview.added], [1, 1, 1, 0]);
  assert.equal((await api('people', 'GET', undefined, pat)).total, 0);
  assert.equal((await api('people/import', 'POST', { csv, commit: true }, ada)).added, 1);
  assert.equal((await api('people/import', 'POST', { csv, commit: true }, pat)).added, 0);
  const [saved] = (await api('people', 'GET', undefined, rory)).items;
  assert.equal(saved.ownerId, ada.id);
  assert.equal((await api('contact-flags?ids=' + saved.id, 'GET', undefined, pat)).flags[saved.id][0].id, 'do-not-contact');

  assert.equal((await api('listings/import', 'POST', { csv: listingCsv, commit: true }, pat)).added, 1);
  assert.equal((await api('listings/import', 'POST', { csv: listingCsv, commit: true }, pat)).added, 0);
  const [listing] = (await api('listings', 'GET', undefined, amy)).rows;
  assert.deepEqual([listing.title, listing.price, listing.ownerId, listing.canEdit], ['9 Fictional Way', 1_250_000, pat.id, false]);
  assert.equal((await api('features/matching/listing/' + listing.id, 'GET', undefined, pat)).offer, 'rent');

  // A full file, past the size of an ordinary request.
  const big = 'Name,Cell,Notes\n' + Array.from({ length: 2000 }, (_, index) => 'Fictional ' + index + ',07' + (30000000 + index) + ',' + 'n'.repeat(400)).join('\n');
  const start = performance.now();
  assert.equal((await api('people/import', 'POST', { csv: big, commit: true }, pat)).added, 2000);
  console.log('2 000 contacts saved in ' + Math.round(performance.now() - start) + ' ms');
  assert.equal((await api('people', 'GET', undefined, pat)).total, 2001);
  await api('people/import', 'POST', { csv: 'x'.repeat(5_000_000) }, pat, 413);
  await api('people/import', 'POST', { csv: 'x'.repeat(5_000_000) }, amy, 403);
}

test('an agency imports contacts and listings by role', { timeout: 120000 }, async () => {
  const fixture = await agencyServer({});
  try { await throughTheServer(fixture); } finally { await fixture.stop(); }
});

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
test('the same on PostgreSQL', { skip: !databaseURL, timeout: 240000 }, async () => {
  const namespace = 'imp_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const pool = new pg.Pool({ connectionString: databaseURL });
  const fixture = await agencyServer({ DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1' });
  try {
    await throughTheServer(fixture);
  } finally {
    await fixture.stop();
    for (const table of ['state', 'store_meta', 'records', 'blobs']) await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`, [namespace]);
    await pool.end();
    await closeDatabases();
  }
});
