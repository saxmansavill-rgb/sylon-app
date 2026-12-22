// PDF, JPEG or PNG attachments on a contact, listing, deal, member or the agency. Bytes are stored like deal PDFs
// (blob-storage.mjs, in the workspace's documents folder), so hosted file storage and backups cover them. A feature
// names each attachment's purpose and the permission actions to check (feature-registry.mjs). Deal PDFs are separate
// (documents.mjs).
import { createHash, randomUUID } from 'node:crypto';
import { readBlob, writeBlob, removeBlob } from './blob-storage.mjs';
import { HttpError } from './listing-details.mjs';
import { clean } from './work.mjs';
import { localDay } from './overview.mjs';
import { attachmentPurpose, canSeeRecord, findRecord, registeredFeatures } from './feature-registry.mjs';
import { can } from './permissions.mjs';

export const maxAttachmentBytes = 5 * 1024 * 1024;
const maxPerRecord = 20;
const types = [
  { type: 'application/pdf', extensions: ['pdf'], start: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { type: 'image/jpeg', extensions: ['jpg', 'jpeg'], start: [0xff, 0xd8, 0xff] },
  { type: 'image/png', extensions: ['png'], start: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }
];
const refusal = 'Choose a PDF, JPEG or PNG up to 5 MB.';

// On the hosted service each agency has a total for these files, so one agency cannot fill the storage everyone
// shares. 0 means no total: a workspace on its own computer has only its own disk to fill.
export const spaceLimit = (env = process.env) => env.SYLON_MODE === 'pilot' ? (Number(env.SYLON_AGENCY_FILE_SPACE_MB) || 300) * 1024 * 1024 : 0;
const spaceUsed = rows => rows.reduce((total, row) => total + row.size, 0);
const megabytes = bytes => Math.round(bytes / 1024 / 1024);
const nearlyFull = 0.8;

// Shown beside file lists to the people who manage the agency.
function spaceWarning(state, actor) {
  const limit = spaceLimit(), used = spaceUsed(state.attachments ?? []);
  if (!limit || used < limit * nearlyFull || !can(actor, 'work.settings')) return '';
  return 'File space is ' + Math.floor(used / limit * 100) + '% full (' + megabytes(used) + ' of ' + megabytes(limit) +
    ' MB). Remove files you no longer need, or ask Sylon support for more space.';
}

// The same for someone who has not opened a file list: one reminder, dated the day the space passed 80%.
export function spaceReminders(state) {
  const limit = spaceLimit();
  if (!limit) return [];
  let used = 0;
  const crossed = [...state.attachments ?? []].sort((a, b) => a.addedAt.localeCompare(b.addedAt)).find(row => (used += row.size) >= limit * nearlyFull);
  return crossed ? [{ key: 'file-space', recordType: 'agency', recordId: 'agency', ownerId: '', title: 'File space is nearly full',
    due: localDay(new Date(crossed.addedAt)), leadDays: [0], action: 'work.settings', page: 'agency' }] : [];
}

// Whether a stored row names a file of an allowed type, with a name that matches it (a restored backup is checked).
export const allowedFile = row => typeof row?.name === 'string' && row.name.length <= 120 && !/[\\/\u0000-\u001f\u007f]/.test(row.name) &&
  Boolean(types.find(entry => entry.type === row.type)?.extensions.includes(row.name.split('.').pop().toLowerCase()));

// The type comes from the bytes, never from what the browser said.
export function readAttachment(content) {
  if (typeof content !== 'string' || content.length > Math.ceil(maxAttachmentBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) {
    throw new HttpError(400, refusal);
  }
  const bytes = Buffer.from(content, 'base64');
  const found = types.find(row => bytes.subarray(0, row.start.length).equals(Buffer.from(row.start)));
  if (!found || bytes.length > maxAttachmentBytes || bytes.toString('base64') !== content) throw new HttpError(400, refusal);
  return { bytes, ...found };
}

// For features: the rows on a record, newest last.
export const attachmentsFor = (state, recordType, recordId, purpose) => (state.attachments ?? [])
  .filter(row => row.recordType === recordType && row.recordId === recordId && (!purpose || row.purpose === purpose));

const nameOf = (actor, id) => actor.members.find(row => row.id === id)?.name ?? (id === actor.id ? 'You' : 'A former member');
export const attachmentView = (row, actor) => ({ id: row.id, recordType: row.recordType, recordId: row.recordId, purpose: row.purpose,
  name: row.name, type: row.type, size: row.size, addedAt: row.addedAt, addedBy: row.addedBy, addedByName: nameOf(actor, row.addedBy) });

// Whether this person may see or change attachments of one purpose on one record. A record out of sight answers 404.
function access(state, actor, recordType, recordId, purposeId) {
  const purpose = attachmentPurpose(purposeId);
  if (!purpose || !purpose.records.includes(recordType)) throw new HttpError(400, 'Choose what this attachment is for.');
  const found = findRecord(state, actor, recordType, recordId);
  if (!canSeeRecord(actor, found)) throw new HttpError(404, 'Attachment not found.');
  const holders = purpose.holders?.(state, found.record, actor) ?? found.holders;
  if (!can(actor, purpose.view, holders)) throw new HttpError(403, 'You do not have access to these files.');
  return { purpose, found, canAdd: actor.role !== 'read-only' && can(actor, purpose.edit, holders) && !found.record.mergedInto };
}

function audit(state, row, actor, action) {
  state.attachmentAudit.push({ id: randomUUID(), attachmentId: row.id, recordType: row.recordType, recordId: row.recordId,
    purpose: row.purpose, actorId: actor.id, action, at: new Date().toISOString() });
}

// Moves a merged contact's files to the one kept, and removes a deleted record's. Returns the file ids to delete once
// the change is saved.
export function changeAttachments(state, { recordType, recordId, reason, into, actor }) {
  const rows = attachmentsFor(state, recordType, recordId);
  if (!rows.length) return [];
  if (reason === 'merge') {
    for (const row of rows) {
      audit(state, row, actor, 'moved');
      row.recordId = into;
    }
    for (const entry of state.attachmentAudit) {
      if (entry.recordType === recordType && entry.recordId === recordId) entry.recordId = into;
    }
    return [];
  }
  if (reason !== 'delete') return [];
  for (const row of rows) audit(state, row, actor, 'removed');
  state.attachments = state.attachments.filter(row => !rows.includes(row));
  return rows.map(row => row.id);
}

// What happens to a record's files and feature rows when it is archived, restored, merged or deleted.
export function recordChanged(state, change) {
  const removed = changeAttachments(state, change);
  for (const feature of registeredFeatures()) feature.recordChanged?.(state, change);
  return removed;
}

// Workspace export: names and dates like the deal PDF list, never the files, and nothing sensitive.
export const exportedAttachments = (state, actor) => (state.attachments ?? [])
  .filter(row => attachmentPurpose(row.purpose) && !attachmentPurpose(row.purpose).sensitive)
  .map(row => attachmentView(row, actor));

export function createAttachmentHttp({ input, reply }) {
  return async function attachmentHttp(request, response, pathname, query, { store, documentDirectory, getActor, scopedUpdate, verifyScope }) {
    const record = pathname.match(/^\/api\/attachments\/(contact|listing|deal|member|agency)\/([\w-]{1,80})$/);
    const file = pathname.match(/^\/api\/attachments\/([a-f0-9-]{36})$/);
    if (!record && !file) return false;

    if (record) {
      const [, recordType, recordId] = record;
      if (request.method === 'GET') {
        const state = store.snapshot();
        const actor = getActor();
        const purpose = query.get('purpose');
        const { canAdd } = access(state, actor, recordType, recordId, purpose);
        reply(response, 200, { canAdd, warning: spaceWarning(state, actor), items: attachmentsFor(state, recordType, recordId, purpose).map(row => attachmentView(row, actor)),
          history: (state.attachmentAudit ?? []).filter(row => row.recordType === recordType && row.recordId === recordId && row.purpose === purpose)
            .slice(-20).reverse().map(({ action, actorId, at }) => ({ action, at, byName: nameOf(actor, actorId) })) });
        return true;
      }
      if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      const data = await input(request, 7_100_000);
      const { bytes, type, extensions } = readAttachment(data.content);
      let name = clean(data.name, 'a filename', 120, true);
      if (/[\\/\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, 'Choose a valid filename.');
      if (!extensions.includes(name.split('.').pop().toLowerCase())) name = name.slice(0, 110) + '.' + extensions[0];
      const key = request.headers['idempotency-key'];
      if (key !== undefined && (typeof key !== 'string' || !/^[\w-]{16,100}$/.test(key))) throw new HttpError(400, 'Invalid upload identifier.');
      const digest = createHash('sha256').update(bytes).digest('hex');
      let row;
      let replay = false;
      let written;
      let view;
      try {
        await scopedUpdate(async state => {
          const actor = getActor();
          const { canAdd } = access(state, actor, recordType, recordId, data.purpose);
          if (!canAdd) throw new HttpError(403, 'You can view these files but not add to them.');
          const rows = attachmentsFor(state, recordType, recordId, data.purpose);
          row = key && rows.find(entry => entry.key === key && entry.addedBy === actor.id);
          if (row) {
            if (row.digest !== digest) throw new HttpError(409, 'This upload identifier was already used.');
            replay = true;
            view = attachmentView(row, actor);
            return false;
          }
          if (rows.length >= maxPerRecord) throw new HttpError(409, 'Remove a file before adding another. There is a limit of ' + maxPerRecord + '.');
          const limit = spaceLimit();
          if (limit && spaceUsed(state.attachments) + bytes.length > limit) {
            throw new HttpError(409, 'The file space is full (' + megabytes(limit) + ' MB). Remove files you no longer need, then try again, or ask Sylon support for more space.');
          }
          row = { id: randomUUID(), recordType, recordId, purpose: data.purpose, name, type, size: bytes.length, digest, ...(key ? { key } : {}),
            addedBy: actor.id, addedAt: new Date().toISOString() };
          await writeBlob(documentDirectory, row.id, bytes, type);
          written = row.id;
          verifyScope();
          state.attachments.push(row);
          audit(state, row, actor, 'added');
          view = attachmentView(row, actor);
        });
      } catch (error) {
        if (written) await removeBlob(documentDirectory, written).catch(() => {});
        throw error;
      }
      reply(response, replay ? 200 : 201, { attachment: view, warning: spaceWarning(store.snapshot(), getActor()) });
      return true;
    }

    const id = file[1];
    if (request.method === 'GET') {
      let row;
      let bytes;
      await scopedUpdate(async state => {
        const actor = getActor();
        row = state.attachments.find(entry => entry.id === id);
        if (!row) throw new HttpError(404, 'Attachment not found.');
        access(state, actor, row.recordType, row.recordId, row.purpose);
        // Always sent by the server, also from file storage, so the download keeps these headers.
        try { bytes = await readBlob(documentDirectory, id); }
        catch (error) { if (error.code === 'ENOENT') throw new HttpError(404, 'Attachment not found.'); throw error; }
        verifyScope();
        audit(state, row, actor, 'opened');
      });
      verifyScope();
      const filename = encodeURIComponent(row.name).replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16));
      response.writeHead(200, { 'Content-Type': row.type, 'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
        'Content-Length': bytes.length, 'Content-Security-Policy': "default-src 'none'; sandbox" });
      response.end(bytes);
      return true;
    }
    if (request.method !== 'DELETE') throw new HttpError(405, 'Method not allowed.');
    await scopedUpdate(state => {
      const actor = getActor();
      const row = state.attachments.find(entry => entry.id === id);
      if (!row) throw new HttpError(404, 'Attachment not found.');
      const { canAdd } = access(state, actor, row.recordType, row.recordId, row.purpose);
      if (!canAdd) throw new HttpError(403, 'You can view this file but not remove it.');
      audit(state, row, actor, 'removed');
      state.attachments = state.attachments.filter(entry => entry.id !== id);
    });
    await removeBlob(documentDirectory, id).catch(() => {});
    reply(response, 200, { removed: true });
    return true;
  };
}
