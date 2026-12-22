// Commission splits, VAT and statements. A record of what was agreed, not tax advice.
//
// One source of truth: deal.commission is the whole commission the client pays, in cents, including VAT where VAT
// applies. The deal form, Reports and exports keep reading it. state.dealCommissions adds only how it was agreed
// (amount or percentage, VAT, splits, status); it never stores the total or a percentage share's amount.
//
// The VAT working (checkable with a calculator), every figure rounded to the cent:
//   E = commission excluding VAT, V = VAT, G = E + V = deal.commission.
//   VAT added on top ("excluded"):  the amount agreed (or price x percent) is E; V = E x rate, half up.
//   VAT included:                   the amount agreed (or price x percent) is G; V = G x rate / (100% + rate), half up.
//   No VAT, or not recorded:        V = 0.
//   VAT is worked out once, on the whole commission. For "excluded" the two formulas agree to the cent, so E is
//   always recovered from G.
// Shares. A percentage share is that percentage of the commission; a fixed share is that many cents of E and carries
// the same proportion of the VAT. So a share of p% has, exactly, G x p of the total, E x p excluding VAT and V x p
// VAT. Each figure is rounded to the cent, to the nearest one unless that would stop the columns adding up, and is
// never a whole cent away from exact: where the exact figure is a round one, that is what shows. Every share has
// excluding VAT + VAT = total, and the shares with the agency's add up to E, V and G. Where a cent has to move, it
// moves on the agency's share when it can.
//
// Once a commission is split or no longer Expected, only someone who may change the split changes the amount or VAT.
// Leaving Expected also keeps the figures of that day (row.settled: total and VAT). Shares and statements use them,
// so a later change to the price or commission never rewrites what was invoiced or paid; it is shown instead.
//
// Percentages and rates are whole thousandths of a percent: 7.5% is 7500.
import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { validDate, localDay } from './overview.mjs';
import { clean } from './work.mjs';
import { canSeeRecord, featureSettings, findRecord, saveFeatureSettings } from './feature-registry.mjs';
import { can, holdersOf, scopeOf } from './permissions.mjs';

export const name = 'commission';
export const permissions = {
  //                 principal admin  branch  team  agent  read-only
  // Whose shares someone sees. Anyone who can open a deal still sees its total commission.
  'commission.view': 'agency    agency branch  own   own    agency',
  'commission.edit': 'agency    agency branch  -     -      -'
};
export const vatModes = ['included', 'excluded', 'none'];
export const statuses = ['Expected', 'Invoiced', 'Paid'];
const whole = 100000, defaultRate = 15000, maxSplits = 12, maxCents = 100_000_000_000_000;

// ---- Money. BigInt inside, so large sales times a percentage never lose a cent. ----

const half = (top, bottom) => Number((2n * top + bottom) / (2n * bottom));
export const percentOf = (cents, percent) => half(BigInt(cents) * BigInt(percent), BigInt(whole));
export const vatOn = (exVat, rate) => percentOf(exVat, rate);
export const vatInside = (total, rate) => half(BigInt(total) * BigInt(rate), BigInt(whole + rate));

// What deal.commission becomes for an agreed amount or percentage.
export function totalFor({ mode, percent, vatMode, vatRate }, price, amount) {
  const base = mode === 'percent' ? percentOf(price, percent) : amount;
  return vatMode === 'excluded' ? base + vatOn(base, vatRate) : base;
}

export function vatParts(total, vatMode, vatRate) {
  const vat = vatMode === 'included' || vatMode === 'excluded' ? vatInside(total, vatRate) : 0;
  return { exVat: total - vat, vat, total };
}

// An exact figure, top / bottom cents: the cents on either side of it and the nearest (half up).
function cents(top, bottom) {
  let floor = top / bottom;
  if (top % bottom < 0n) floor -= 1n;
  const over = Number(top - floor * bottom) / Number(bottom);
  return { floor: Number(floor), sides: over ? [0, 1] : [0], over, nearest: Number(floor) + (over >= 0.5 ? 1 : 0) };
}

// Chooses the side every figure rounds to. rows: the exact figures of each share, the agency's last. Such a choice
// always exists for a table with two columns (excluding VAT and VAT) and their total; this finds the closest one.
function roundShares(rows, exVat, vat) {
  const wantX = exVat - rows.reduce((sum, row) => sum + row.exVat.floor, 0);
  const wantV = vat - rows.reduce((sum, row) => sum + row.vat.floor, 0);
  let states = new Map([['0 0', { x: 0, v: 0, cost: 0, picks: [] }]]);
  rows.forEach((row, index) => {
    const agency = index === rows.length - 1;
    const next = new Map();
    for (const state of states.values()) for (const dx of row.exVat.sides) for (const dv of row.vat.sides) {
      const figures = { exVat: row.exVat.floor + dx, vat: row.vat.floor + dv };
      figures.total = figures.exVat + figures.vat;
      const dt = figures.total - row.total.floor;
      const x = state.x + dx, v = state.v + dv;
      if (!row.total.sides.includes(dt) || x > wantX || v > wantV) continue;
      let cost = 100 * Math.abs(dt - row.total.over) + 10 * Math.abs(dv - row.vat.over) + Math.abs(dx - row.exVat.over);
      // The agency takes the cent when someone has to, but is never left below nothing by the rounding.
      if (agency) cost = cost / 1000 + (Math.min(figures.exVat, figures.vat) < 0 ? 1e9 : 0);
      const key = x + ' ' + v;
      if (!next.has(key) || state.cost + cost < next.get(key).cost) next.set(key, { x, v, cost: state.cost + cost, picks: [...state.picks, figures] });
    }
    states = next;
  });
  return states.get(wantX + ' ' + wantV).picks;
}

// splits: [{ percent } or { amount }]. Returns a share per split and the agency's remainder. A share is "adjusted", and
// the agency has "rounding" cents, when a figure is not the one a calculator would round to.
export function splitShares(total, vatMode, vatRate, splits) {
  const parts = vatParts(total, vatMode, vatRate);
  const E = BigInt(parts.exVat), V = BigInt(parts.vat), G = BigInt(total), one = BigInt(whole);
  // Each share excluding VAT, in thousandth-percent units of a cent, so that nothing is rounded before the end.
  const exact = splits.map(split => split.percent !== undefined ? E * BigInt(split.percent) : BigInt(split.amount) * one);
  exact.push(E * one - exact.reduce((sum, value) => sum + value, 0n));
  const rows = exact.map((value, index) => {
    // With nothing excluding VAT (at most a cent of commission) any VAT is the agency's.
    const rest = index === exact.length - 1 ? V : 0n;
    return { exVat: cents(value, one), vat: E ? cents(value * V, E * one) : cents(rest, 1n),
      total: E ? cents(value * G, E * one) : cents(value + rest * one, one) };
  });
  const shares = roundShares(rows, parts.exVat, parts.vat).map((share, index) => ({ ...share,
    adjusted: ['exVat', 'vat', 'total'].some(key => share[key] !== rows[index][key].nearest) }));
  const { adjusted, ...agency } = shares.pop();
  agency.rounding = agency.total - rows.at(-1).total.nearest;
  const percents = splits.reduce((value, split) => value + (split.percent ?? 0), 0);
  const fits = agency.exVat >= 0 && agency.vat >= 0 && percents <= whole;
  return { ...parts, shares, agency, fits };
}

// ---- State ----

export function normalize(state) { state.dealCommissions ??= []; }

const rowFor = (state, dealId) => state.dealCommissions.find(row => row.id === dealId);
export function commissionSettings(state) {
  const saved = featureSettings(state, name);
  return { vatRegistered: saved.vatRegistered === true, vatRate: saved.vatRate ?? defaultRate, defaults: saved.defaults ?? {} };
}

// Why this person may not change the amount or VAT, or ''.
function lockReason(state, actor, deal) {
  const row = rowFor(state, deal.id);
  if (!row || (!row.splits.length && row.status === 'Expected')) return '';
  if (can(actor, 'commission.edit', holdersOf.work(deal)) && seesAll(state, actor, deal, row)) return '';
  return 'Only a manager can change the commission amount or VAT now, because it is ' +
    (row.status === 'Expected' ? 'split.' : 'marked ' + row.status.toLowerCase() + '.');
}
export const fieldLocks = (state, recordType, record, actor) => {
  const reason = recordType === 'deal' ? lockReason(state, actor, record) : '';
  return reason ? { commission: reason } : {};
};

// The total and VAT the shares are worked out on: those of the day it was invoiced or paid, else today's.
const figuresOf = (deal, row) => row?.settled ?? { total: deal.commission, vatMode: row?.vatMode ?? '', vatRate: row?.vatRate ?? 0 };
const changedSince = (deal, row) => Boolean(row?.settled) && (row.settled.total !== deal.commission || row.settled.vatMode !== row.vatMode ||
  (row.vatMode !== 'none' && row.settled.vatRate !== row.vatRate));

// Called by saveDeal: a percentage follows the price. A commission typed on the deal form wins, and the terms become
// that fixed amount, so nothing typed is ever replaced without saying so.
export function commissionOnSave(state, { previous, data, value, actor }) {
  const row = previous && rowFor(state, previous.id);
  if (!row) return undefined;
  const typed = data.commission !== undefined && data.commission !== previous.commission;
  const locked = typed ? lockReason(state, actor, previous) : '';
  if (locked) throw new HttpError(403, locked);
  if (row.mode !== 'percent') return undefined;
  if (typed) {
    row.mode = 'amount';
    delete row.percent;
    changed(row, actor, 'Commission typed on the deal');
    return undefined;
  }
  return value === previous.value ? undefined : totalFor(row, value);
}

function ensureRow(state, deal) {
  if (!rowFor(state, deal.id)) {
    state.dealCommissions.push({ id: deal.id, rev: 0, mode: 'amount', vatMode: '', vatRate: commissionSettings(state).vatRate,
      splits: [], status: 'Expected', statusOn: '', history: [] });
  }
  // Read back, so that later changes are made to the row the save tracks.
  return rowFor(state, deal.id);
}

function changed(row, actor, action) {
  row.rev += 1;
  row.history = [...row.history, { action, by: actor.id, at: new Date().toISOString() }].slice(-30);
}

// ---- Who sees what ----

const nameOf = (actor, split) => actor.members.find(member => member.id === split.memberId)?.name
  ?? (split.memberId === 'local' ? 'You' : split.name);
// Someone who has left keeps their share: their branch is remembered on it, so that branch's manager still reaches it.
function holdersFor(state, actor, memberId) {
  if (actor.memberIds.includes(memberId) || memberId === actor.id) return holdersOf.member(memberId);
  const split = state.dealCommissions.flatMap(row => row.splits).findLast(entry => entry.memberId === memberId);
  return { members: [memberId], branchId: split?.branchId ?? '' };
}
const seesMember = (state, actor, memberId) => can(actor, 'commission.view', holdersFor(state, actor, memberId));

// The whole split, outside parties and the agency's share included: agency-wide viewers, or a branch manager whose
// branch holds the deal and everyone on the split.
function seesAll(state, actor, deal, row) {
  const scope = scopeOf(actor, 'commission.view');
  if (scope === 'agency') return true;
  if (scope === 'own' || scope === 'none') return false;
  return can(actor, 'commission.view', holdersOf.work(deal)) &&
    (row?.splits ?? []).every(split => split.kind !== 'member' || seesMember(state, actor, split.memberId));
}

function dealOf(state, actor, dealId) {
  const found = findRecord(state, actor, 'deal', dealId);
  if (!canSeeRecord(actor, found)) throw new HttpError(404, 'Deal not found.');
  return { deal: found.record, holders: found.holders, canEditTerms: can(actor, 'deal.edit', found.holders) };
}

function rights(state, actor, dealId) {
  const { deal, holders, canEditTerms } = dealOf(state, actor, dealId);
  const row = rowFor(state, dealId);
  const full = seesAll(state, actor, deal, row);
  const manages = full && can(actor, 'commission.edit', holders);
  const lockedBecause = canEditTerms ? lockReason(state, actor, deal) : '';
  return { deal, row, full, canEditTerms: canEditTerms && !lockedBecause, lockedBecause, canEditSplit: manages, canEditStatus: manages };
}

function dealView(state, actor, dealId) {
  const { deal, row, full, ...may } = rights(state, actor, dealId);
  const settings = commissionSettings(state);
  const vatMode = row?.vatMode ?? '';
  const vatRate = vatMode ? row.vatRate : settings.vatRate;
  const splits = row?.splits ?? [];
  const figures = figuresOf(deal, row);
  const worked = splitShares(figures.total, figures.vatMode, figures.vatRate, splits);
  const current = vatParts(deal.commission, vatMode, vatRate);
  const shares = splits.map((split, index) => ({ kind: split.kind, memberId: split.memberId ?? '', name: nameOf(actor, split),
    ...(split.percent !== undefined ? { percent: split.percent } : { amount: split.amount }), ...worked.shares[index] }))
    .filter(share => full || (share.kind === 'member' && seesMember(state, actor, share.memberId)));
  // Saying a split no longer fits would let someone work out a colleague's fixed share by changing the commission,
  // so only those who see the whole split are told, or someone whose own share alone is too big.
  const problem = !splits.length ? ''
    : full ? (worked.fits ? '' : 'The shares are more than the commission now. Change the split.')
      : shares.some(share => share.exVat > worked.exVat) ? 'This share is more than the commission now. Ask a manager to check the split.' : '';
  const members = may.canEditSplit ? actor.members.filter(member => member.role !== 'read-only' && seesMember(state, actor, member.id))
    .map(member => ({ id: member.id, name: member.name, percent: settings.defaults[member.id] ?? 0 })) : [];
  return {
    ...may, full, rev: row?.rev ?? 0, price: deal.value, mode: row?.mode ?? 'amount', percent: row?.percent ?? 0,
    // What the shares are worked out on; `current` is the deal today, which differs once it changes after settlement.
    total: figures.total, vatMode: figures.vatMode, vatRate: figures.vatMode ? figures.vatRate : vatRate, exVat: worked.exVat, vat: worked.vat,
    current: { ...current, vatMode, vatRate }, suggestedVatMode: settings.vatRegistered ? 'included' : 'none',
    status: row?.status ?? 'Expected', statusOn: row?.statusOn ?? '',
    changedSince: changedSince(deal, row) ? row.settled.as : '',
    isSplit: splits.length > 0, shares, problem, members, solo: !actor.agency,
    agency: full && splits.length ? worked.agency : null,
    history: full ? (row?.history ?? []).slice(-6).reverse().map(entry => ({ action: entry.action, at: entry.at,
      byName: actor.members.find(member => member.id === entry.by)?.name ?? (entry.by === actor.id ? 'You' : 'A former member') })) : []
  };
}

// ---- Changes ----

function integer(value, max, message, min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new HttpError(400, message);
  return value;
}

function checkRevision(row, data) {
  if ((row?.rev ?? 0) !== data.rev) throw new HttpError(412, 'The commission on this deal changed. Reload before saving.');
}

function saveTerms(state, actor, dealId, data) {
  const { deal, row: existing, canEditTerms, lockedBecause } = rights(state, actor, dealId);
  if (!canEditTerms) throw new HttpError(403, lockedBecause || 'You can view this deal but not change it.');
  checkRevision(existing, data);
  if (!['amount', 'percent'].includes(data.mode)) throw new HttpError(400, 'Choose an amount or a percentage.');
  if (!vatModes.includes(data.vatMode)) throw new HttpError(400, 'Choose how VAT applies.');
  const terms = {
    mode: data.mode, vatMode: data.vatMode,
    vatRate: data.vatMode === 'none' ? commissionSettings(state).vatRate : integer(data.vatRate, whole, 'Enter a VAT rate from 0 to 100%.'),
    ...(data.mode === 'percent' ? { percent: integer(data.percent, whole, 'Enter a percentage from 0 to 100.') } : {})
  };
  const amount = data.mode === 'amount' ? integer(data.amount, maxCents, 'Enter a valid commission amount.') : 0;
  const total = totalFor(terms, deal.value, amount);
  if (total > deal.value) throw new HttpError(400, 'Commission cannot exceed the deal value.');
  const row = ensureRow(state, deal);
  delete row.percent;
  Object.assign(row, terms);
  if (deal.commission !== total) {
    deal.commission = total;
    deal.updatedAt = new Date().toISOString();
  }
  changed(row, actor, 'Commission changed');
}

function saveSplit(state, actor, dealId, data) {
  const { deal, row: existing, canEditSplit } = rights(state, actor, dealId);
  if (!canEditSplit) throw new HttpError(403, 'You cannot change the split on this deal.');
  checkRevision(existing, data);
  if (!Array.isArray(data.splits) || data.splits.length > maxSplits) throw new HttpError(400, 'Choose up to ' + maxSplits + ' shares.');
  const before = existing?.splits ?? [];
  const seen = new Set();
  const splits = data.splits.map(entry => {
    const byPercent = entry?.percent !== undefined;
    const share = byPercent ? { percent: integer(entry.percent, whole, 'Enter a share above 0 and up to 100%.', 1) }
      : { amount: integer(entry?.amount, maxCents, 'Enter a share amount above zero.', 1) };
    if (entry.kind === 'outside') return { id: randomUUID(), kind: 'outside', name: clean(entry.name, 'who the share is for', 80, true), ...share };
    const known = before.find(split => split.memberId === entry.memberId);
    const member = actor.members.find(row => row.id === entry.memberId) ?? (!actor.agency && entry.memberId === actor.id ? { id: actor.id } : null);
    if (entry.kind !== 'member' || (!member && !known) || seen.has(entry.memberId) || !seesMember(state, actor, entry.memberId)) {
      throw new HttpError(400, 'Choose each person once, from the people you manage.');
    }
    seen.add(entry.memberId);
    return { id: known?.id ?? randomUUID(), kind: 'member', memberId: entry.memberId, name: member?.name ?? known?.name ?? '',
      branchId: member?.branchId ?? known?.branchId ?? '', ...share };
  });
  const row = ensureRow(state, deal);
  // A split needs to say how VAT applies. An older deal keeps the same total.
  if (!row.vatMode) row.vatMode = commissionSettings(state).vatRegistered ? 'included' : 'none';
  if (row.settled && !row.settled.vatMode) Object.assign(row, { settled: { ...row.settled, vatMode: row.vatMode, vatRate: row.vatRate } });
  const figures = figuresOf(deal, row);
  if (splits.length && !splitShares(figures.total, figures.vatMode, figures.vatRate, splits).fits) {
    throw new HttpError(400, 'The shares add up to more than the commission excluding VAT.');
  }
  row.splits = splits;
  changed(row, actor, 'Split changed');
}

function saveStatus(state, actor, dealId, data) {
  const { deal, row: existing, canEditStatus } = rights(state, actor, dealId);
  if (!canEditStatus) throw new HttpError(403, 'You cannot change the commission status on this deal.');
  checkRevision(existing, data);
  if (!statuses.includes(data.status)) throw new HttpError(400, 'Choose Expected, Invoiced or Paid.');
  const on = data.on || (data.status === 'Expected' ? '' : localDay());
  if (on && !validDate(on)) throw new HttpError(400, 'Choose a valid date.');
  const row = ensureRow(state, deal);
  Object.assign(row, { status: data.status, statusOn: on });
  // Invoiced then Paid keeps the figures first settled; setting Expected again lets them follow the deal.
  if (data.status === 'Expected') delete row.settled;
  else if (!row.settled) row.settled = { total: deal.commission, vatMode: row.vatMode, vatRate: row.vatRate, as: data.status };
  changed(row, actor, 'Marked ' + data.status.toLowerCase());
}

// ---- Statements ----

// The day a deal counts in a period: when it was paid or invoiced, else when it is expected to close.
const statementDay = (deal, row) => row?.statusOn || deal.expectedClose || localDay(new Date(deal.closedAt || deal.createdAt || Date.now()));

// People whose statement this person may open: those in reach today, and those who left but still hold a share.
export function statementMembers(state, actor) {
  const people = new Map(actor.agency ? actor.members.filter(member => member.role !== 'read-only' || member.id === actor.id).map(member => [member.id, { name: member.name, former: false }])
    : [[actor.id, { name: 'You', former: false }]]);
  for (const split of state.dealCommissions.flatMap(row => row.splits)) {
    if (split.kind === 'member' && !people.has(split.memberId) && !actor.memberIds.includes(split.memberId) && actor.agency) {
      people.set(split.memberId, { name: split.name, former: true });
    }
  }
  return [...people].filter(([id]) => id === actor.id || seesMember(state, actor, id)).map(([id, row]) => ({ id, ...row }));
}

export function statement(state, actor, { member = actor.id, from, to }) {
  if (!validDate(from) || !validDate(to) || from > to) throw new HttpError(400, 'Choose a period.');
  const person = statementMembers(state, actor).find(row => row.id === member);
  if (!person) throw new HttpError(403, 'You can only open statements for yourself and the people you manage.');
  const rows = [], unsplit = [];
  const totals = Object.fromEntries(statuses.map(status => [status, { exVat: 0, vat: 0, total: 0 }]));
  for (const deal of state.deals) {
    const row = rowFor(state, deal.id);
    const status = row?.status ?? 'Expected';
    if (status !== 'Paid' && ['Lost', 'Archived'].includes(deal.outcome)) continue;
    const day = statementDay(deal, row);
    if (day < from || day > to) continue;
    const splits = row?.splits ?? [];
    const figures = figuresOf(deal, row);
    const worked = splitShares(figures.total, figures.vatMode, figures.vatRate, splits);
    let share;
    // Working alone you are the agency: your share is everything that is not someone else's.
    if (!actor.agency) share = { exVat: worked.agency.exVat, vat: worked.agency.vat, total: worked.agency.total };
    else if (splits.length) share = worked.shares[splits.findIndex(split => split.memberId === member)];
    else if (deal.ownerId === member && can(actor, 'deal.view', holdersOf.work(deal))) {
      unsplit.push({ dealId: deal.id, title: deal.title, day, status, commission: figures.total });
      continue;
    }
    if (!share || (!figures.total && !share.total)) continue;
    const all = seesAll(state, actor, deal, row);
    rows.push({ dealId: deal.id, title: deal.title, day, status, commission: figures.total, vatRecorded: Boolean(figures.vatMode), ...share,
      note: [changedSince(deal, row) ? 'Deal changed since it was marked ' + row.settled.as.toLowerCase() : '',
        all && !worked.fits ? 'Check this split' : ''].filter(Boolean).join('. ') });
    for (const key of ['exVat', 'vat', 'total']) totals[status][key] += share[key];
  }
  const byDay = (a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title);
  return { member: person, from, to, rows: rows.sort(byDay), unsplit: unsplit.sort(byDay), totals };
}

const rands = cents => (cents < 0 ? '-' : '') + Math.floor(Math.abs(cents) / 100) + '.' + String(Math.abs(cents) % 100).padStart(2, '0');
export const statementCsv = data => [
  ['date', 'deal', 'status', 'commission_total', 'share_excl_vat', 'vat_on_share', 'share_incl_vat', 'note'],
  ...data.rows.map(row => [row.day, row.title, row.status, rands(row.commission), rands(row.exVat), rands(row.vat), rands(row.total), row.note]),
  ...data.unsplit.map(row => [row.day, row.title, row.status, rands(row.commission), '', '', '', 'Not split'])
];

// ---- Settings ----

function settingsView(state, actor) {
  const { vatRegistered, vatRate, defaults } = commissionSettings(state);
  return { vatRegistered, vatRate, canEdit: can(actor, 'work.settings'),
    members: actor.agency ? actor.members.filter(member => member.role !== 'read-only' && seesMember(state, actor, member.id))
      .map(member => ({ id: member.id, name: member.name, percent: defaults[member.id] ?? 0,
        canEdit: can(actor, 'commission.edit', holdersOf.member(member.id)) })) : [] };
}

function saveSettings(state, actor, data) {
  if (data.memberId !== undefined) {
    if (!actor.memberIds.includes(data.memberId) || !can(actor, 'commission.edit', holdersOf.member(data.memberId))) {
      throw new HttpError(403, 'You cannot change this default share.');
    }
    const defaults = { ...commissionSettings(state).defaults, [data.memberId]: integer(data.percent, whole, 'Enter a share from 0 to 100%.') };
    if (!data.percent) delete defaults[data.memberId];
    saveFeatureSettings(state, name, { defaults });
    return;
  }
  if (!can(actor, 'work.settings')) throw new HttpError(403, 'Agency management access required.');
  if (typeof data.vatRegistered !== 'boolean') throw new HttpError(400, 'Say whether the agency is VAT registered.');
  saveFeatureSettings(state, name, { vatRegistered: data.vatRegistered, vatRate: integer(data.vatRate, whole, 'Enter a VAT rate from 0 to 100%.') });
}

export async function http({ method, parts, query, actor, snapshot, update, input, reply, csv }) {
  const [section, dealId, action] = parts;
  if (section === 'settings' && !dealId) {
    if (method === 'GET') return reply(settingsView(snapshot(), actor));
    if (method !== 'PUT') return;
    const data = await input();
    await update((state, person) => saveSettings(state, person, data));
    return reply(settingsView(snapshot(), actor));
  }
  if ((section === 'statement' || section === 'statement.csv') && method === 'GET') {
    const state = snapshot();
    const year = localDay().slice(0, 4);
    const data = statement(state, actor, { member: query.get('member') || actor.id,
      from: query.get('from') || year + '-01-01', to: query.get('to') || Number(year) + 1 + '-12-31' });
    if (section === 'statement.csv') return csv('sylon-statement-' + data.from + '-to-' + data.to + '.csv', statementCsv(data));
    return reply({ ...data, members: statementMembers(state, actor) });
  }
  if (section !== 'deal' || !dealId) return;
  if (method === 'GET' && !action) return reply(dealView(snapshot(), actor, dealId));
  const saves = { terms: saveTerms, split: saveSplit, status: saveStatus };
  if (method !== 'PUT' || !Object.hasOwn(saves, action ?? '')) return;
  const save = saves[action];
  const data = await input();
  await update((state, person) => save(state, person, dealId, data));
  reply(dealView(snapshot(), actor, dealId));
}

export function recordChanged(state, { recordType, recordId, reason }) {
  if (recordType === 'deal' && reason === 'delete') state.dealCommissions = state.dealCommissions.filter(row => row.id !== recordId);
}

// The workspace export is for agency-wide managers; splits are left out for anyone who cannot see them all.
export const exportData = (state, actor) => ({ deals: scopeOf(actor, 'commission.view') === 'agency'
  ? state.dealCommissions.map(({ history, ...row }) => row) : [] });
