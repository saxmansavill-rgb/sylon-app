// Deal deadlines, commission splits and certificates (Sylon 2.6 part C). Fictional data only.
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
import '../src/features.mjs';
import { percentOf, splitShares, totalFor, vatInside, vatOn, vatParts } from '../src/commission.mjs';
import { holderStatus } from '../src/certificates.mjs';
import { reminderDigests, remindersFor } from '../src/feature-registry.mjs';
import { actorFor, scopeOf } from '../src/permissions.mjs';
import { saveDeal } from '../src/work.mjs';
import { openStore } from '../src/store.mjs';
import { closeDatabases } from '../src/postgres-storage.mjs';

const zaDay = offset => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date(Date.now() + offset * 86_400_000));
const pdf = Buffer.from('%PDF-1.4 fictional certificate').toString('base64');

// ---- Money ----

// A repeatable stream of numbers, so a failure can be run again.
function random(seed) {
  return max => { seed = (seed * 48271) % 2147483647; return seed % max; };
}

test('every split adds up to the commission exactly, with VAT included, excluded or none', () => {
  const next = random(20261222);
  for (let run = 0; run < 30_000; run++) {
    const vatMode = ['included', 'excluded', 'none', ''][next(4)];
    const rate = [0, 15000, 14000, 15500, 100000, next(100001)][next(6)];
    const price = [0, 1, 99, next(1000), next(500_000_000), 20_000_000_000 + next(1_000_000_000)][next(6)];
    const percent = [next(100001), 7500, 33333, 100000, 1][next(5)];
    const byPercent = next(2) === 1;
    const total = totalFor({ mode: byPercent ? 'percent' : 'amount', percent, vatMode, vatRate: rate }, price, price);
    const parts = vatParts(total, vatMode, rate);
    assert.ok(Number.isSafeInteger(total) && parts.exVat >= 0 && parts.vat >= 0);
    assert.equal(parts.exVat + parts.vat, total);
    // What was agreed comes back to the cent from the one stored total.
    const base = byPercent ? percentOf(price, percent) : price;
    if (vatMode === 'excluded') assert.deepEqual([parts.exVat, parts.vat], [base, vatOn(base, rate)], 'run ' + run);
    else assert.equal(total, base);

    const count = next(7);
    let room = parts.exVat, spare = 100000;
    const splits = Array.from({ length: count }, () => {
      if (next(2)) { const percent = next(spare + 1); spare -= percent; room = Math.max(0, room - percentOf(parts.exVat, percent) - 1); return { percent }; }
      const amount = next(Math.floor(room / 2) + 1); room -= amount; return { amount };
    });
    const worked = splitShares(total, vatMode, rate, splits);
    for (const key of ['exVat', 'vat', 'total']) {
      assert.equal(worked.shares.reduce((sum, share) => sum + share[key], worked.agency[key]), parts[key === 'total' ? 'total' : key], key + ' run ' + run);
    }
    // Exact arithmetic: no percentage share is ever more than one cent from the exact figure.
    const near = (cents, top, bottom) => { const gap = BigInt(cents) * bottom - top; return gap < bottom && -gap < bottom; };
    for (const [index, share] of worked.shares.entries()) {
      assert.equal(share.total, share.exVat + share.vat);
      assert.ok(Number.isSafeInteger(share.exVat) && share.exVat >= 0 && share.vat >= 0);
      const percent = splits[index].percent;
      if (percent === undefined) assert.equal(share.exVat, splits[index].amount, 'run ' + run);
      else for (const [key, of] of [['total', total], ['exVat', parts.exVat], ['vat', parts.vat]]) {
        assert.ok(near(share[key], BigInt(of) * BigInt(percent), 100000n), key + ' of a percentage share, run ' + run);
      }
    }
    assert.equal(worked.agency.total, worked.agency.exVat + worked.agency.vat);
    if (worked.fits) {
      assert.ok(worked.agency.exVat >= 0 && worked.agency.vat >= 0 && worked.agency.total >= 0, 'run ' + run);
      assert.ok(Math.abs(worked.agency.rounding) <= 1, 'rounding ' + worked.agency.rounding + ' run ' + run);
    }
  }
});

test('generated commissions up to the largest allowed deal stay whole, positive and exact', () => {
  const next = random(20270101);
  const largest = 100_000_000_000_000;
  for (let run = 0; run < 5_000; run++) {
    const rate = [0, 15000, 100000, next(100001)][next(4)];
    const vatMode = ['included', 'excluded', 'none'][next(3)];
    const total = [largest, largest - 1, largest - next(1_000_000), next(largest % 2147483647)][next(4)];
    let spare = 100000;
    const splits = Array.from({ length: next(13) }, (_, index) => {
      const percent = index === 11 ? spare : next(spare + 1);
      spare -= percent;
      return { percent };
    });
    const worked = splitShares(total, vatMode, rate, splits);
    assert.ok(worked.fits, 'run ' + run);
    for (const row of [...worked.shares, worked.agency]) {
      for (const key of ['exVat', 'vat', 'total']) assert.ok(Number.isSafeInteger(row[key]) && row[key] >= 0, key + ' run ' + run);
      assert.equal(row.exVat + row.vat, row.total, 'run ' + run);
    }
    for (const key of ['exVat', 'vat', 'total']) {
      assert.equal([...worked.shares, worked.agency].reduce((sum, row) => sum + BigInt(row[key]), 0n), BigInt(worked[key]), key + ' run ' + run);
    }
  }
  const price = totalFor({ mode: 'percent', percent: 100000, vatMode: 'excluded', vatRate: 100000 }, largest);
  assert.ok(Number.isSafeInteger(price) && price === 2 * largest);
});

test('40% of a VAT-inclusive commission is the round figure an agent expects', () => {
  for (const [total, expected] of [
    [12_000_000, { exVat: 4_173_913, vat: 626_087, total: 4_800_000 }],
    [10_000_000, { exVat: 3_478_261, vat: 521_739, total: 4_000_000 }]
  ]) {
    const worked = splitShares(total, 'included', 15000, [{ percent: 40000 }]);
    assert.deepEqual(worked.shares, [{ ...expected, adjusted: false }]);
    assert.equal(worked.agency.total, total - expected.total);
  }
  // VAT added on top: the round figure excluding VAT stays round.
  assert.deepEqual(splitShares(11_500_000, 'excluded', 15000, [{ percent: 40000 }]).shares,
    [{ exVat: 4_000_000, vat: 600_000, total: 4_600_000, adjusted: false }]);
});

test('three-way splits and fixed amounts keep every column adding up', () => {
  const three = [{ percent: 33333 }, { percent: 33333 }, { percent: 33334 }];
  const worked = splitShares(12_000_000, 'included', 15000, three);
  assert.deepEqual(worked.shares.map(share => share.total), [3_999_960, 3_999_960, 4_000_080]);
  assert.deepEqual([worked.agency.exVat, worked.agency.vat, worked.fits], [0, 0, true]);
  // A fixed amount and the percentage left over do not add up to more than the commission because of a fraction.
  const rest = splitShares(12_000_000, 'included', 15000, [{ percent: 40000 }, { amount: 6_260_870 }]);
  assert.deepEqual([rest.fits, rest.agency.total], [true, 0]);
  assert.equal(splitShares(12_000_000, 'included', 15000, [{ percent: 40000 }, { amount: 6_260_871 }]).fits, false);
});

test('the VAT working matches a calculator', () => {
  assert.equal(totalFor({ mode: 'percent', percent: 7500, vatMode: 'excluded', vatRate: 15000 }, 150_000_000), 12_937_500);
  assert.deepEqual(vatParts(12_937_500, 'excluded', 15000), { exVat: 11_250_000, vat: 1_687_500, total: 12_937_500 });
  assert.equal(vatInside(11_500, 15000), 1_500);
  const third = splitShares(100, 'none', 0, [{ percent: 33333 }, { percent: 33333 }, { percent: 33334 }]);
  assert.deepEqual([third.shares.map(share => share.exVat), third.agency.exVat, third.agency.rounding], [[33, 33, 34], 0, 0]);
  assert.equal(splitShares(100, 'none', 0, [{ amount: 101 }]).fits, false);
  assert.equal(splitShares(100, 'none', 0, [{ amount: 101 }]).agency.total, -1);
});

test('a percentage follows the price, a typed figure wins and fixed shares are never rewritten', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-deals-'));
  try {
    const store = await openStore(directory, { demo: false });
    const local = actorFor();
    await store.update(state => {
      state.contacts = [{ id: 'c', name: 'Fictional buyer', phones: [], emails: [], ownerId: '' }];
      state.deals = [{ id: 'd', title: 'Old deal', contactId: 'c', pipelineId: 'sales', stage: 'Offer', outcome: 'Open', ownerId: 'local', value: 100_000_000, commission: 5_000_000, history: [], createdAt: '2026-01-05T08:00:00Z' }];
      state.dealCommissions = [{ id: 'd', rev: 1, mode: 'percent', percent: 5000, vatMode: 'none', vatRate: 15000, splits: [{ kind: 'outside', name: 'Referral', amount: 4_000_000 }], status: 'Expected', statusOn: '', history: [] }];
    });
    const save = data => store.update(state => { saveDeal(state, data, local, state.deals[0]); });
    await save({ value: 60_000_000, commission: 5_000_000 });
    let state = store.snapshot();
    assert.deepEqual([state.deals[0].commission, state.dealCommissions[0].mode, state.dealCommissions[0].splits[0].amount], [3_000_000, 'percent', 4_000_000]);
    await save({ commission: 4_500_000 });
    state = store.snapshot();
    assert.deepEqual([state.deals[0].commission, state.dealCommissions[0].mode], [4_500_000, 'amount']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// ---- Old data ----

test('a 2.5 workspace opens unchanged, with empty collections and unsplit commission', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-old-'));
  const deal = { id: 'd', title: 'Fictional 2.5 deal', contactId: 'c', pipelineId: 'sales', stage: 'Offer', outcome: 'Won', ownerId: 'local', value: 250_000_000, commission: 12_500_000, history: [], createdAt: '2026-01-01T00:00:00Z' };
  try {
    await writeFile(join(directory, 'workspace.json'), JSON.stringify({ listings: [], conversations: [], deals: [deal] }));
    const store = await openStore(directory, { demo: false });
    const state = store.snapshot();
    assert.deepEqual([state.dealDates, state.dealCommissions, state.certificates], [[], [], []]);
    assert.deepEqual(state.deals[0], deal);
    assert.deepEqual(remindersFor(state, actorFor()), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('certificate words and permission rows', () => {
  const ffc = expiry => ({ type: 'ffc', expiry });
  assert.deepEqual([holderStatus([], '2026-12-01'), holderStatus([ffc('')], '2026-12-01'), holderStatus([ffc('2027-12-31')], '2026-12-01'),
    holderStatus([ffc('2027-01-30')], '2026-12-01'), holderStatus([ffc('2027-12-31'), { type: 'other', expiry: '2026-11-30' }], '2026-12-01'), holderStatus([ffc('2026-12-01')], '2026-12-01')],
  ['none', 'none', 'valid', 'expiring', 'expired', 'expiring']);
  const agent = actorFor({ id: 'a', role: 'agent', agency: true, members: [{ id: 'a', role: 'agent' }] });
  assert.equal(scopeOf(agent, 'commission.view'), 'own');
  assert.equal(scopeOf(agent, 'commission.edit'), 'none');
});

// ---- Through the server ----

async function launch(directory, env) {
  const server = spawn(process.execPath, ['src/server.mjs'],
    { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, OPENAI_API_KEY: '', SYLON_PILOT_WHATSAPP_FILE: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const output = createInterface({ input: server.stdout });
  const address = await Promise.race([
    once(output, 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  return { address, async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; } };
}

async function client(env) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-deals-'));
  const server = await launch(directory, env);
  const call = (path, method = 'GET', body, who) => fetch(server.address + '/api/' + path, { method,
    headers: { ...who?.headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const api = async (path, method, body, who, code = 200) => {
    const response = await call(path, method, body, who);
    assert.equal(response.status, code, (method ?? 'GET') + ' ' + path + ' as ' + (who?.name ?? 'local') + ': ' + await response.clone().text());
    return response.json();
  };
  return { directory, call, api, address: server.address, async stop() { await server.stop(); await rm(directory, { recursive: true, force: true }); } };
}

async function agency(env = {}) {
  const operator = randomUUID() + randomUUID();
  const fixture = await client({ SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, ...env });
  const { api, call } = fixture;
  const accept = async (token, name) => {
    const response = await call('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
    assert.equal(response.status, 200, await response.clone().text());
    const { account, workspace } = await response.json();
    return { id: account.id, name, headers: { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': workspace.id } };
  };
  const pat = await accept((await api('pilot/invites', 'POST', { email: 'pat@example.test' }, { headers: { Authorization: 'Bearer ' + operator } }, 201)).token, 'Pat');
  await api('agency', 'POST', { action: 'create', name: 'Fictional Deals Realty' }, pat, 201);
  pat.headers['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { headers: { Cookie: pat.headers.Cookie } })).workspace.id;
  const north = (await api('agency', 'GET', undefined, pat)).agency.branches[0].id;
  await api('agency', 'POST', { action: 'save-branch', name: 'South' }, pat);
  const south = (await api('agency', 'GET', undefined, pat)).agency.branches.find(row => row.name === 'South').id;
  const join_ = async (name, role, branchId = north) => accept((await api('agency/invites', 'POST', { email: name.toLowerCase() + '@example.test', role, branchId }, pat, 201)).token, name);
  const people = { pat, bea: await join_('Bea', 'branch-manager'), tom: await join_('Tom', 'team-leader'), amy: await join_('Amy', 'agent'),
    ned: await join_('Ned', 'agent'), rory: await join_('Rory', 'read-only'), sue: await join_('Sue', 'agent', south) };
  await api('agency', 'POST', { action: 'save-team', name: 'Alpha', branchId: north, memberIds: [people.tom.id, people.amy.id] }, pat);
  return { ...fixture, ...people };
}

// Figures that appear nowhere else, so finding one in a reply means a colleague's share leaked.
const amyShare = 3_000_000, nedShare = 1_234_567, nedText = /1234567|12345\.67|14197\.52|1419752|185185/;

test('two agents on one deal never see each other\'s share', { timeout: 180000 }, async () => {
  const fixture = await agency();
  const { api, call, pat, bea, tom, amy, ned, rory, sue } = fixture;
  try {
    const person = await api('people', 'POST', { name: 'Fictional Buyer' }, amy, 201);
    const { id } = await api('deals', 'POST', { title: 'Shared deal', contactId: person.id, value: 200_000_000, commission: 10_000_000, stage: 'Offer' }, amy);
    const path = 'features/commission/deal/' + id;
    let view = await api(path, 'GET', undefined, amy);
    assert.deepEqual([view.total, view.isSplit, view.shares, view.agency, view.canEditSplit], [10_000_000, false, [], null, false]);
    await api('features/commission/settings', 'PUT', { vatRegistered: true, vatRate: 15000 }, pat);
    await api('features/commission/settings', 'PUT', { vatRegistered: true, vatRate: 15000 }, bea, 403);
    await api('features/commission/settings', 'PUT', { memberId: amy.id, percent: 50000 }, bea);
    await api('features/commission/settings', 'PUT', { memberId: sue.id, percent: 50000 }, bea, 403);
    assert.deepEqual((await api('features/commission/settings', 'GET', undefined, ned)).members.map(row => row.name), ['Ned']);

    const splits = [{ kind: 'member', memberId: amy.id, amount: amyShare }, { kind: 'member', memberId: ned.id, amount: nedShare }];
    view = await api(path, 'GET', undefined, pat);
    for (const who of [amy, tom]) await api(path + '/split', 'PUT', { rev: view.rev, splits }, who, 403);
    await api(path + '/split', 'PUT', { rev: view.rev, splits }, rory, 403);
    await api(path + '/status', 'PUT', { rev: view.rev, status: 'Paid' }, amy, 403);
    view = await api(path + '/split', 'PUT', { rev: view.rev, splits }, bea);
    assert.equal(view.vatMode, 'included');
    assert.equal(view.total, 10_000_000, 'an older deal keeps its total');
    assert.equal(view.shares.length, 2);
    assert.equal(view.shares.reduce((sum, share) => sum + share.total, view.agency.total), view.total);
    await api(path + '/split', 'PUT', { rev: view.rev - 1, splits }, bea, 412);
    await api(path + '/split', 'PUT', { rev: view.rev, splits: [{ kind: 'member', memberId: amy.id, percent: 100000 }, { kind: 'member', memberId: ned.id, percent: 1 }] }, pat, 400);

    for (const who of [pat, bea, rory]) {
      const seen = await api(path, 'GET', undefined, who);
      assert.deepEqual([seen.full, seen.shares.length, seen.total], [true, 2, 10_000_000]);
    }
    const mine = await api(path, 'GET', undefined, amy);
    assert.deepEqual([mine.full, mine.shares.map(share => share.name), mine.agency, mine.history, mine.members, mine.total], [false, ['Amy'], null, [], [], 10_000_000]);
    const leader = await api(path, 'GET', undefined, tom);
    assert.deepEqual([leader.full, leader.shares, leader.agency], [false, [], null]);
    await api(path, 'GET', undefined, ned, 404);

    // Everywhere else Amy or Tom can look.
    const everywhere = ['deals', 'deals/' + id, 'workspace', 'reports', 'reminders', path, 'features/commission/settings', 'features/commission/statement',
      'features/commission/statement.csv', 'reports.csv', 'activity', 'search?q=Shared', 'features/deal-dates/deal/' + id];
    for (const who of [amy, tom]) {
      for (const entry of everywhere) {
        const response = await call(entry, 'GET', undefined, who);
        assert.doesNotMatch(await response.text(), nedText, entry + ' as ' + who.name);
      }
      assert.equal((await call('features/commission/statement?member=' + ned.id, 'GET', undefined, who)).status, 403);
      assert.equal((await call('features/commission/statement.csv?member=' + ned.id, 'GET', undefined, who)).status, 403);
    }
    // The split is made, so Amy can no longer change what it is worked out on, and is told why beforehand.
    assert.deepEqual([mine.canEditTerms, mine.lockedBecause], [false, 'Only a manager can change the commission amount or VAT now, because it is split.']);
    await api(path + '/terms', 'PUT', { rev: mine.rev, mode: 'amount', amount: 3_000_000, vatMode: 'none', vatRate: 15000 }, amy, 403);
    // Lowering the commission says nothing about whether a colleague's fixed share still fits.
    let rev = mine.rev;
    for (const amount of [8_000_000, 3_000_000]) {
      rev = (await api(path + '/terms', 'PUT', { rev, mode: 'amount', amount, vatMode: 'included', vatRate: 15000 }, pat)).rev;
      assert.equal((await api(path, 'GET', undefined, amy)).problem, amount === 3_000_000 ? 'This share is more than the commission now. Ask a manager to check the split.' : '');
    }
    rev = (await api(path + '/terms', 'PUT', { rev, mode: 'amount', amount: 4_500_000, vatMode: 'included', vatRate: 15000 }, pat)).rev;
    assert.equal((await api(path, 'GET', undefined, amy)).problem, '', 'both shares together are too big, but Amy is not told');
    assert.match((await api(path, 'GET', undefined, pat)).problem, /more than the commission/);
    await api(path + '/terms', 'PUT', { rev, mode: 'amount', amount: 10_000_000, vatMode: 'included', vatRate: 15000 }, pat);

    // The second agent cannot open the deal but has their own statement, without Amy's share.
    const theirs = await api('features/commission/statement', 'GET', undefined, ned);
    assert.deepEqual([theirs.member.name, theirs.members.length, theirs.rows.map(row => [row.title, row.exVat, row.commission])],
      ['Ned', 1, [['Shared deal', nedShare, 10_000_000]]]);
    assert.doesNotMatch(JSON.stringify(theirs), /3000000|3450000/);
    const csv = await (await call('features/commission/statement.csv', 'GET', undefined, ned)).text();
    assert.match(csv, /"Shared deal","Expected","100000\.00","12345\.67"/);
    assert.doesNotMatch(csv, /30000\.00|34500\.00/);
    for (const who of [pat, bea, rory]) {
      const report = await api('features/commission/statement?member=' + ned.id, 'GET', undefined, who);
      assert.equal(report.rows[0].exVat, nedShare);
    }
    assert.deepEqual((await api('features/commission/statement', 'GET', undefined, rory)).rows, [], 'a read-only member opens the page without an error');
    assert.equal((await api('reports', 'GET', undefined, amy)).deals[0].commission, 10_000_000, 'Reports use the same total');

    // A branch manager does not see shares of another branch's member, nor the rest that would give them away.
    let full = await api(path, 'GET', undefined, pat);
    full = await api(path + '/split', 'PUT', { rev: full.rev, splits: [...splits, { kind: 'member', memberId: sue.id, percent: 10000 },
      { kind: 'outside', name: 'Fictional Referrals', percent: 5000 }] }, pat);
    const partial = await api(path, 'GET', undefined, bea);
    assert.deepEqual([partial.full, partial.agency, partial.canEditSplit, partial.shares.map(share => share.name).sort()], [false, null, false, ['Amy', 'Ned']]);
    await api(path + '/split', 'PUT', { rev: partial.rev, splits }, bea, 403);

    // Paid, then the commission changes.
    const status = await api(path + '/status', 'PUT', { rev: full.rev, status: 'Paid', on: zaDay(0) }, bea, 403);
    assert.ok(status.error);
    let paid = await api(path + '/status', 'PUT', { rev: full.rev, status: 'Paid', on: zaDay(0) }, pat);
    assert.deepEqual([paid.status, paid.statusOn, paid.changedSince], ['Paid', zaDay(0), '']);
    paid = await api(path + '/terms', 'PUT', { rev: paid.rev, mode: 'percent', percent: 7500, vatMode: 'excluded', vatRate: 15000 }, pat);
    assert.deepEqual([paid.current.total, paid.current.exVat, paid.current.vat], [17_250_000, 15_000_000, 2_250_000]);
    assert.deepEqual([paid.total, paid.changedSince], [10_000_000, 'Paid']);
    // The deal form keeps the same figure and a new price moves it.
    const deal = (await api('deals/' + id, 'GET', undefined, amy)).row;
    assert.equal(deal.commission, 17_250_000);
    await api('deals/' + id, 'PUT', { value: 300_000_000, commission: deal.commission }, amy);
    assert.equal((await api(path, 'GET', undefined, pat)).current.total, 25_875_000);

    // Someone who leaves keeps their share and statement, which their branch's managers can still open.
    await api('agency', 'POST', { action: 'remove-member', id: ned.id }, pat);
    for (const who of [pat, bea, rory]) {
      const kept = await api('features/commission/statement?member=' + ned.id, 'GET', undefined, who);
      assert.deepEqual([kept.member.name, kept.member.former, kept.rows[0].exVat], ['Ned', true, nedShare]);
    }
    await api('features/commission/statement?member=' + ned.id, 'GET', undefined, amy, 403);
    const after = await api(path, 'GET', undefined, bea);
    assert.ok(after.shares.some(share => share.name === 'Ned'));
  } finally { await fixture.stop(); }
});

test('a split or settled commission is changed by managers only, and settled figures stay', { timeout: 180000 }, async () => {
  const fixture = await agency();
  const { api, pat, amy } = fixture;
  try {
    const person = await api('people', 'POST', { name: 'Fictional Buyer' }, amy, 201);
    const { id } = await api('deals', 'POST', { title: 'Settled sale', contactId: person.id, value: 200_000_000, commission: 11_500_000 }, amy);
    const path = 'features/commission/deal/' + id;
    const terms = (rev, extra) => ({ rev, mode: 'amount', amount: 11_500_000, vatMode: 'included', vatRate: 15000, ...extra });
    // Before a split the agent sets the terms, and the deal form changes them.
    let view = await api(path + '/terms', 'PUT', terms(0), amy);
    assert.deepEqual((await api('deals/' + id, 'GET', undefined, amy)).locks, {});
    view = await api(path + '/split', 'PUT', { rev: view.rev, splits: [{ kind: 'member', memberId: amy.id, percent: 40000 }, { kind: 'outside', name: 'Referral', percent: 20000 }] }, pat);

    // Split: Amy can neither switch VAT off nor type another commission.
    const why = 'Only a manager can change the commission amount or VAT now, because it is split.';
    await api(path + '/terms', 'PUT', terms(view.rev, { vatMode: 'none' }), amy, 403);
    await api('deals/' + id, 'PUT', { commission: 12_000_000 }, amy, 403);
    assert.equal((await api('deals/' + id, 'GET', undefined, amy)).locks.commission, why);
    await api('deals/' + id, 'PUT', { title: 'Settled sale, renamed', commission: 11_500_000 }, amy);
    assert.deepEqual((await api('deals/' + id, 'GET', undefined, pat)).locks, {});

    view = await api(path + '/status', 'PUT', { rev: view.rev, status: 'Paid', on: zaDay(0) }, pat);
    const settled = view.shares.map(share => [share.exVat, share.vat, share.total]);
    assert.deepEqual(settled, [[4_000_000, 600_000, 4_600_000], [2_000_000, 300_000, 2_300_000]]);
    const statement = async () => (await api('features/commission/statement', 'GET', undefined, amy)).rows[0];
    const before = await statement();

    // A VAT change alone, by a manager, is shown and changes nothing that was settled.
    view = await api(path + '/terms', 'PUT', terms(view.rev, { vatMode: 'none' }), pat);
    assert.deepEqual([view.changedSince, view.total, view.vat, view.current.vat], ['Paid', 11_500_000, 1_500_000, 0]);
    assert.deepEqual(view.shares.map(share => [share.exVat, share.vat, share.total]), settled);
    view = await api(path + '/terms', 'PUT', terms(view.rev, { amount: 20_000_000 }), pat);
    assert.deepEqual(view.shares.map(share => [share.exVat, share.vat, share.total]), settled);
    // So does a new price or commission from anyone who may still edit the deal.
    await api('deals/' + id, 'PUT', { value: 300_000_000 }, amy);
    await api('deals/' + id, 'PUT', { commission: 25_000_000 }, pat);
    const after = await statement();
    assert.deepEqual([after.commission, after.exVat, after.vat, after.total], [before.commission, before.exVat, before.vat, before.total]);
    assert.equal(after.note, 'Deal changed since it was marked paid');

    // Expected again lets the figures follow the deal.
    view = await api(path, 'GET', undefined, pat);
    view = await api(path + '/status', 'PUT', { rev: view.rev, status: 'Expected', on: '' }, pat);
    assert.deepEqual([view.changedSince, view.total], ['', 25_000_000]);

    // Unsplit but invoiced is locked for the agent too.
    view = await api(path + '/split', 'PUT', { rev: view.rev, splits: [] }, pat);
    view = await api(path + '/status', 'PUT', { rev: view.rev, status: 'Invoiced', on: zaDay(0) }, pat);
    await api(path + '/terms', 'PUT', terms(view.rev), amy, 403);
    assert.match((await api('deals/' + id, 'GET', undefined, amy)).locks.commission, /marked invoiced/);
  } finally { await fixture.stop(); }
});

test('deadlines and certificates follow reach, and remind', { timeout: 180000 }, async () => {
  const fixture = await agency();
  const { api, call, pat, bea, tom, amy, ned, rory, sue } = fixture;
  try {
    const person = await api('people', 'POST', { name: 'Fictional Buyer' }, amy, 201);
    const { id } = await api('deals', 'POST', { title: 'Amy sale', contactId: person.id }, amy);
    const path = 'features/deal-dates/deal/' + id;
    let view = await api(path, 'GET', undefined, amy);
    assert.deepEqual([view.items, view.set, view.suggestions.map(row => row.kind)],
      [[], 'sale', ['Deposit', 'Bond approval', 'Compliance certificates', 'Rates clearance', 'Transfer']]);
    view = await api(path, 'POST', { items: view.suggestions.slice(0, 2) }, amy, 201);
    assert.equal(view.openConditions, 2);
    // Without due dates the dates stay in the usual order, not the alphabet's.
    assert.deepEqual(view.items.map(row => row.kind), ['Deposit', 'Bond approval']);
    const bond = view.items.find(row => row.kind === 'Bond approval');
    await api(path + '/' + bond.id, 'PUT', { due: zaDay(2) }, amy);
    await api(path, 'GET', undefined, ned, 404);
    await api(path, 'POST', { items: [{ kind: 'x' }] }, ned, 404);
    await api(path, 'POST', { items: [{ kind: 'x' }] }, rory, 403);
    assert.equal((await api(path, 'GET', undefined, rory)).canEdit, false);
    assert.equal((await api(path, 'GET', undefined, tom)).canEdit, true);
    await api(path + '/' + bond.id, 'PUT', { due: '2026-02-30' }, amy, 400);
    assert.deepEqual((await api('deals', 'GET', undefined, amy)).rows[0].cardLines.map(line => line.replace(/ \d.*$/, '')), ['Next: Bond approval', '2 conditions open']);
    assert.deepEqual((await api('reminders', 'GET', undefined, amy)).rows.map(row => [row.title, row.days]), [['Bond approval due', 2]]);
    assert.equal((await api('reminders', 'GET', undefined, ned)).rows.length, 0);
    view = await api(path + '/' + bond.id, 'PUT', { doneOn: zaDay(0) }, amy);
    assert.equal(view.openConditions, 1);
    assert.equal((await api('reminders', 'GET', undefined, amy)).rows.length, 0);
    await api('features/deal-dates/settings', 'PUT', { sets: { sale: [{ kind: 'Occupation' }], rental: [] } }, bea, 403);
    await api('features/deal-dates/settings', 'PUT', { sets: { sale: [{ kind: 'Occupation' }], rental: [] } }, pat);
    assert.deepEqual((await api(path, 'GET', undefined, amy)).suggestions.map(row => row.kind), ['Occupation']);

    // Certificates.
    const own = 'features/certificates/holder/' + amy.id;
    await api(own, 'POST', { type: 'ffc', number: 'FFC-FICTIONAL-1', expiry: zaDay(20) }, amy, 201);
    const added = await api(own, 'POST', { type: 'ffc', number: 'FFC-FICTIONAL-2', expiry: zaDay(30) }, amy, 201);
    assert.deepEqual([added.items.length, added.items[0].number, added.status], [1, 'FFC-FICTIONAL-2', 'expiring']);
    await api(own, 'GET', undefined, ned, 403);
    await api(own, 'POST', { type: 'other', name: 'x' }, ned, 403);
    await api(own, 'POST', { type: 'other', name: 'x' }, rory, 403);
    assert.equal((await api(own, 'GET', undefined, tom)).canEdit, false);
    assert.equal((await api(own, 'GET', undefined, bea)).canEdit, true);
    await api(own, 'GET', undefined, sue, 403);
    await api('features/certificates/holder/' + sue.id, 'GET', undefined, bea, 403);
    await api('features/certificates/holder/agency', 'POST', { type: 'ffc', expiry: zaDay(400) }, bea, 403);
    await api('features/certificates/holder/agency', 'POST', { type: 'ffc', expiry: zaDay(400) }, pat, 201);
    assert.equal((await api('features/certificates/holder/agency', 'GET', undefined, ned)).canEdit, false);
    const names = async who => (await api('features/certificates/list', 'GET', undefined, who)).rows.map(row => row.name).sort();
    assert.deepEqual(await names(ned), ['Agency', 'Ned']);
    assert.deepEqual(await names(tom), ['Agency', 'Amy', 'Tom']);
    assert.ok(!(await names(bea)).includes('Sue'));
    assert.ok((await names(rory)).includes('Sue'));
    const file = await api('attachments/member/' + amy.id, 'POST', { purpose: 'certificate', name: 'ffc.pdf', content: pdf }, amy, 201);
    await api('attachments/' + file.attachment.id, 'GET', undefined, ned, 403);
    assert.equal((await call('attachments/' + file.attachment.id, 'GET', undefined, bea)).status, 200);
    const reminded = async who => (await api('reminders', 'GET', undefined, who)).rows.filter(row => row.recordType === 'member').length;
    assert.deepEqual([await reminded(amy), await reminded(bea), await reminded(pat), await reminded(ned)], [1, 1, 1, 0]);
  } finally { await fixture.stop(); }
});

test('certificate reminders reach the member and their manager on each lead day, once', async () => {
  const members = [{ id: 'pat', role: 'principal', branchId: 'n' }, { id: 'amy', role: 'agent', branchId: 'n' }, { id: 'ned', role: 'agent', branchId: 'n' }];
  const roster = { members, teams: [], branches: [] };
  const state = { contacts: [], listings: [], deals: [], calendar: [], dealDates: [], dealCommissions: [], reminderLog: [],
    certificates: [{ id: 'one', holder: 'amy', type: 'ffc', name: 'Fidelity Fund Certificate', expiry: '2027-03-02' }] };
  const managers = (list, action) => action === 'task.edit' ? ['pat'] : ['pat'];
  const due = today => {
    const digests = reminderDigests(state, roster, today, managers);
    state.reminderLog.push(...digests.flatMap(row => row.fresh.map(({ id, stage }) => ({ id, stage, at: today }))));
    return digests.map(row => row.memberId).sort();
  };
  assert.deepEqual(due('2026-12-01'), []);
  assert.deepEqual(due('2027-01-01'), ['amy', 'pat'], '60 days');
  assert.deepEqual(due('2027-01-02'), []);
  assert.deepEqual(due('2027-01-31'), ['amy', 'pat'], '30 days');
  assert.deepEqual(due('2027-02-23'), ['amy', 'pat'], '7 days');
  assert.deepEqual(due('2027-03-02'), ['amy', 'pat'], 'the day');
});

test('working alone: certificates, a referral and a statement', { timeout: 120000 }, async () => {
  const fixture = await client({ SYLON_MODE: 'demo' });
  const { api } = fixture;
  try {
    await api('features/certificates/holder/local', 'POST', { type: 'ffc', expiry: zaDay(5) }, undefined, 201);
    const rows = (await api('reminders')).rows;
    assert.deepEqual(rows.map(row => [row.title, row.recordName]), [['Fidelity Fund Certificate expires', 'You']]);
    assert.deepEqual((await api('features/certificates/list')).rows.map(row => row.name), ['Agency', 'You']);
    const person = await api('people', 'POST', { name: 'Fictional Buyer' }, undefined, 201);
    const { id } = await api('deals', 'POST', { title: 'Solo sale', contactId: person.id, value: 100_000_000, commission: 5_000_000, expectedClose: zaDay(0) });
    const path = 'features/commission/deal/' + id;
    let statement = await api('features/commission/statement');
    assert.deepEqual([statement.rows[0].total, statement.unsplit], [5_000_000, []]);
    const view = await api(path + '/split', 'PUT', { rev: 0, splits: [{ kind: 'outside', name: 'Fictional referrer', percent: 25000 }] });
    assert.equal(view.agency.total, 3_750_000);
    statement = await api('features/commission/statement');
    assert.equal(statement.totals.Expected.total, 3_750_000);
    // Giving themselves a share works too, and is shown as theirs.
    const own = await api(path + '/split', 'PUT', { rev: view.rev, splits: [{ kind: 'member', memberId: 'local', percent: 40000 }] });
    assert.deepEqual(own.shares.map(share => [share.name, share.total]), [['You', 2_000_000]]);
  } finally { await fixture.stop(); }
});

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
test('on PostgreSQL the new rows are saved and read back', { skip: !databaseURL, timeout: 180000 }, async () => {
  const namespace = 'deals_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const pool = new pg.Pool({ connectionString: databaseURL });
  const fixture = await agency({ DATABASE_URL: databaseURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1' });
  const { api, pat, amy } = fixture;
  try {
    const person = await api('people', 'POST', { name: 'Fictional Buyer' }, amy, 201);
    const { id } = await api('deals', 'POST', { title: 'Stored sale', contactId: person.id, value: 100_000_000, commission: 5_000_000 }, amy);
    await api('features/deal-dates/deal/' + id, 'POST', { items: [{ kind: 'Transfer', due: zaDay(7) }] }, amy, 201);
    await api('features/commission/deal/' + id + '/split', 'PUT', { rev: 0, splits: [{ kind: 'member', memberId: amy.id, percent: 50000 }] }, pat);
    await api('features/certificates/holder/' + amy.id, 'POST', { type: 'ffc', expiry: zaDay(100) }, amy, 201);
    const view = await api('features/commission/deal/' + id, 'GET', undefined, pat);
    assert.deepEqual([view.shares[0].total, view.history.length], [2_500_000, 1]);
    assert.equal((await api('features/deal-dates/deal/' + id, 'GET', undefined, amy)).items.length, 1);
    assert.equal((await api('features/certificates/holder/' + amy.id, 'GET', undefined, pat)).items.length, 1);
  } finally {
    await fixture.stop();
    for (const table of ['state', 'store_meta', 'records', 'blobs']) await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`, [namespace]);
    await pool.end();
    await closeDatabases();
  }
});
