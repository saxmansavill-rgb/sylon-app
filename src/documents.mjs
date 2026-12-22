import { createHash, randomUUID } from 'node:crypto';
import { readBlob, writeBlob, removeBlob } from './blob-storage.mjs';
import { HttpError } from './listing-details.mjs';
import { canReadWork, clean, workRow } from './work.mjs';
import { holdersOf, must } from './permissions.mjs';

const maxSize = 2 * 1024 * 1024;

function pdf(data) {
  if (typeof data.content !== 'string' || data.content.length > Math.ceil(maxSize / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data.content)) throw new HttpError(400, 'Choose a PDF up to 2 MB.');
  const bytes = Buffer.from(data.content, 'base64');
  if (bytes.length > maxSize || bytes.toString('base64') !== data.content || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new HttpError(400, 'Choose a PDF up to 2 MB.');
  }
  return bytes;
}

function audit(state, document, dealId, actor, action) {
  state.documentAudit.push({ documentId: document.id, dealId, actorId: actor.id, action, at: new Date().toISOString() });
}

export function dealDocuments(state, id) {
  return (state.deals.find(row => row.id === id)?.documents ?? []).map(({ id, name, size, uploadedAt }) => ({ id, name, size, uploadedAt }));
}

export function createDocumentHttp({ input, reply }) {
  return async function documentHttp(request, response, pathname, { store, documentDirectory, getActor, scopedUpdate, verifyScope }) {
    const route = pathname.match(/^\/api\/deals\/([\w-]+)\/documents(?:\/([a-f0-9-]{36}))?$/);
    if (!route) return false;
    const [, dealId, id] = route;
    if (request.method === 'GET' && id) {
      let document;
      let bytes;
      await scopedUpdate(async state => {
        const actor = getActor();
        const deal = state.deals.find(row => row.id === dealId);
        const review = state.tasks.some(row => row.kind === 'Document review' && row.dealId === dealId && row.documentId === id &&
          !row.completedAt && canReadWork(row, actor));
        if (!deal || (!canReadWork(deal, actor, 'deal.view') && !review)) throw new HttpError(404, 'Document not found.');
        document = deal.documents?.find(row => row.id === id);
        if (!document) throw new HttpError(404, 'Document not found.');
        // PDFs (2 MiB at most) are always sent by the server, also from file storage: the download keeps its
        // attachment and sandbox headers, and the desktop window, which refuses redirects off the workspace, can save it.
        try { bytes = await readBlob(documentDirectory, id); }
        catch (error) { if (error.code === 'ENOENT') throw new HttpError(404, 'Document not found.'); throw error; }
        verifyScope();
        audit(state, document, dealId, actor, 'downloaded');
      });
      verifyScope();
      const filename = encodeURIComponent(document.name).replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16));
      response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
        'Content-Length': bytes.length, 'Content-Security-Policy': "default-src 'none'; sandbox" });
      response.end(bytes);
      return true;
    }
    if (request.method !== 'POST' || id) throw new HttpError(405, 'Method not allowed.');
    const data = await input(request, 2_850_000);
    const name = clean(data.name, 'a PDF filename', 120, true);
    if (!name.toLowerCase().endsWith('.pdf') || /[\\/\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, 'Choose a valid PDF filename.');
    const bytes = pdf(data);
    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !/^[\w-]{16,100}$/.test(key))) throw new HttpError(400, 'Invalid upload identifier.');
    const digest = createHash('sha256').update(bytes).digest('hex');
    let replay = false;
    let document;
    let newPath;
    try {
      await scopedUpdate(async state => {
        const actor = getActor();
        const deal = workRow(state.deals, dealId, actor, 'Deal');
        must(actor, 'deal.edit', holdersOf.work(deal), 'You can view this deal but not add documents to it.');
        const documents = deal.documents ??= [];
        const previous = key && documents.find(row => row.key === key && row.actorId === actor.id);
        if (previous) {
          if (previous.name !== name || previous.digest !== digest) throw new HttpError(409, 'This upload identifier was already used.');
          document = previous;
          replay = true;
          return false;
        }
        if (documents.length >= 10) throw new HttpError(409, 'This deal has reached its document limit.');
        document = { id: randomUUID(), name, size: bytes.length, uploadedAt: new Date().toISOString(), key, digest, actorId: actor.id };
        await writeBlob(documentDirectory, document.id, bytes, 'application/pdf');
        newPath = document.id;
        verifyScope();
        documents.push(document);
        audit(state, document, dealId, actor, 'uploaded');
      });
    } catch (error) {
      if (newPath) await removeBlob(documentDirectory,newPath).catch(() => {});
      throw error;
    }
    const { id: documentId, size, uploadedAt } = document;
    reply(response, replay ? 200 : 201, { document: { id: documentId, name, size, uploadedAt } });
    return true;
  };
}
