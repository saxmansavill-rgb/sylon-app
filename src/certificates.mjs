// Fidelity Fund Certificates and other certificates, for members and the agency. A record of numbers and expiry
// dates with reminders; it says nothing about what anyone is allowed to do.
import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { validDate, localDay } from './overview.mjs';
import { clean } from './work.mjs';
import { daysUntil } from './feature-registry.mjs';
import { can, holdersOf, scopeOf } from './permissions.mjs';

export const name = 'certificates';
export const permissions = {
  //                         principal admin  branch  team    agent   read-only
  'certificate.view':        'agency    agency branch  team    own     agency',
  'certificate.edit':        'agency    agency branch  own     own     -',
  // The agency's own certificate is on the wall of the office: every member may see it.
  'certificate.view-agency': 'agency    agency agency  agency  agency  agency',
  'certificate.edit-agency': 'agency    agency -       -       -       -'
};
export const attachments = {
  certificate: { records: ['member'], view: 'certificate.view', edit: 'certificate.edit' },
  'agency-certificate': { records: ['agency'], view: 'certificate.view-agency', edit: 'certificate.edit-agency' }
};
export const ffcName = 'Fidelity Fund Certificate';
const expiringDays = 60, maxPerHolder = 30;

export function normalize(state) { state.certificates ??= []; }

const holderRows = (state, holder) => state.certificates.filter(row => row.holder === holder)
  .sort((a, b) => Number(b.type === 'ffc') - Number(a.type === 'ffc') || a.name.localeCompare(b.name));
export function certificateStatus(expiry, today = localDay()) {
  if (!expiry) return 'none';
  const days = daysUntil(today, expiry);
  return days < 0 ? 'expired' : days <= expiringDays ? 'expiring' : 'valid';
}
// One word for a holder: the worst of their certificates, and "not recorded" without a dated FFC.
export function holderStatus(rows, today = localDay()) {
  const all = rows.map(row => certificateStatus(row.expiry, today));
  if (all.includes('expired')) return 'expired';
  if (all.includes('expiring')) return 'expiring';
  return rows.some(row => row.type === 'ffc' && row.expiry) ? 'valid' : 'none';
}
const shown = today => ({ id, type, name: label, number, expiry }) => ({ id, type, name: label, number, expiry, status: certificateStatus(expiry, today) });

const isMember = (actor, id) => id === actor.id || actor.memberIds.includes(id);
function rights(actor, holder) {
  if (holder === 'agency') return { canView: true, canEdit: scopeOf(actor, 'certificate.edit-agency') === 'agency' };
  if (!isMember(actor, holder)) throw new HttpError(404, 'Member not found.');
  return { canView: can(actor, 'certificate.view', holdersOf.member(holder)), canEdit: can(actor, 'certificate.edit', holdersOf.member(holder)) };
}

function view(state, actor, holder) {
  const { canView, canEdit } = rights(actor, holder);
  if (!canView) throw new HttpError(403, 'You do not have access to these certificates.');
  const today = localDay(), rows = holderRows(state, holder);
  return { canEdit, status: holderStatus(rows, today), items: rows.map(shown(today)) };
}

function list(state, actor) {
  const today = localDay();
  const members = actor.agency ? actor.members.filter(member => member.role !== 'read-only' && can(actor, 'certificate.view', holdersOf.member(member.id)))
    : [{ id: actor.id, name: 'You' }];
  return { rows: [{ id: 'agency', name: 'Agency' }, ...members.map(({ id, name: label }) => ({ id, name: label }))].map(holder => {
    const rows = holderRows(state, holder.id);
    return { ...holder, status: holderStatus(rows, today), items: rows.map(shown(today)) };
  }) };
}

function read(data) {
  const type = data.type === 'ffc' ? 'ffc' : 'other';
  const expiry = clean(data.expiry, 'an expiry date', 10);
  if (expiry && (!validDate(expiry) || expiry < '2000-01-01' || expiry > '2099-12-31')) throw new HttpError(400, 'Choose a valid expiry date.');
  const number = clean(data.number, 'a certificate number', 60);
  if (!number && !expiry && type === 'ffc') throw new HttpError(400, 'Enter the certificate number or its expiry date.');
  return { type, name: type === 'ffc' ? ffcName : clean(data.name, 'the certificate name', 80, true), number, expiry };
}

export async function http({ method, parts, actor, snapshot, update, input, reply }) {
  const [section, holder, id] = parts;
  if (section === 'list' && !holder && method === 'GET') return reply(list(snapshot(), actor));
  if (section !== 'holder' || !holder) return;
  if (method === 'GET' && !id) return reply(view(snapshot(), actor, holder));
  if (!['POST', 'PUT', 'DELETE'].includes(method)) return;
  const data = method === 'DELETE' ? {} : await input();
  await update((state, person) => {
    if (!rights(person, holder).canEdit) throw new HttpError(403, 'You cannot change these certificates.');
    const row = id && state.certificates.find(entry => entry.id === id && entry.holder === holder);
    if (id && !row) throw new HttpError(404, 'Certificate not found.');
    if (method === 'DELETE' && row) state.certificates = state.certificates.filter(entry => entry !== row);
    else if (method === 'PUT' && row) Object.assign(row, read({ ...row, ...data, type: row.type }));
    else if (method === 'POST' && !id) {
      const next = read(data);
      const rows = holderRows(state, holder);
      // One Fidelity Fund Certificate each: recording it again updates it.
      const ffc = next.type === 'ffc' && rows.find(entry => entry.type === 'ffc');
      if (ffc) Object.assign(ffc, next);
      else if (rows.length >= maxPerHolder) throw new HttpError(409, 'Remove a certificate before adding another.');
      else state.certificates.push({ id: randomUUID(), holder, ...next });
    } else throw new HttpError(405, 'Method not allowed.');
  });
  reply(view(snapshot(), actor, holder), method === 'POST' ? 201 : 200);
}

export const reminders = state => state.certificates.filter(row => row.expiry).map(row => ({
  key: row.id, due: row.expiry, title: row.name + ' expires', leadDays: [60, 30, 7],
  ...(row.holder === 'agency'
    ? { recordType: 'agency', recordId: 'agency', ownerId: '', action: 'certificate.view' }
    : { recordType: 'member', recordId: row.holder, ownerId: row.holder, action: 'certificate.view', notifyManagers: 'certificate.edit' })
}));

export const exportData = (state, actor) => ({ certificates: state.certificates.filter(row =>
  row.holder === 'agency' || can(actor, 'certificate.view', holdersOf.member(row.holder))) });
