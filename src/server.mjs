import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { demoProvider } from './assistant.mjs';
import { openStore } from './store.mjs';
import { HttpError, listingDetails, decodePhoto, MAX_LISTING_BODY_BYTES } from './listing-details.mjs';

const port = Number(process.env.PORT ?? 4317);
const address = '127.0.0.1';
const dataDirectory = process.env.SYLON_DATA_DIR ?? fileURLToPath(new URL('../.data', import.meta.url));
const photoDirectory = join(dataDirectory, 'photos');
const store = await openStore(dataDirectory);
function snapshot() {
  const { listings, conversations, tasks } = store.snapshot();
  return {
    listings: listings.map(row => ({ ...row, ...listingDetails({}, row), photo: row.photo ?? null, version: hash(row) })),
    conversations: conversations.map(row => ({ ...row, version: hash(row) })),
    tasks: tasks.map(row => ({ ...row, version: hash(row) }))
  };
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requestLifetime = 24 * 60 * 60 * 1000;
const requestLimit = 250;
const statuses = ['Draft', 'Active', 'Under offer', 'Sold'];
const channels = ['WhatsApp', 'Email', 'Phone', 'In person', 'Other'];
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/tour.js', ['tour.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/assets/sylon-white.png', ['assets/sylon-white.png', 'image/png']],
  ['/assets/sylon-black.png', ['assets/sylon-black.png', 'image/png']],
  ['/assets/grain.svg', ['assets/grain.svg', 'image/svg+xml']]
]);

function reply(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function input(request, limit = 32_768) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Send the request as JSON.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    // Drain oversized requests without retaining their contents, so clients receive
    // a useful 413 response instead of a reset connection midway through upload.
    if (length <= limit) chunks.push(chunk);
  }
  if (length > limit) throw new HttpError(413, 'The request is too large.');
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new HttpError(400, 'The request contains invalid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Expected an object.');
  return data;
}

function field(data, key, label, max, optional = false) {
  const value = data[key] === undefined && optional ? '' : data[key];
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw new HttpError(400, label + ' must ' + (optional ? 'be at most ' : 'contain 1 to ') + max + ' characters.');
  }
  return value.trim();
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function recordFor(collection, data, workspace, id) {
  if (collection === 'listings') {
    const { price, status } = data;
    if (!Number.isSafeInteger(price) || price < 0 || price > 1_000_000_000_000) {
      throw new HttpError(400, 'Price must be a whole rand amount from 0 to 1 trillion.');
    }
    if (!statuses.includes(status)) throw new HttpError(400, 'Choose a listing status.');
    const previous = workspace.listings.find(row => row.id === id);
    return { id, title: field(data, 'title', 'Property', 120), area: field(data, 'area', 'Area', 120), price, status,
      ...listingDetails(data, previous), photo: previous?.photo ?? null };
  }

  if (collection === 'tasks') {
    const previous = workspace.tasks.find(row => row.id === id);
    const kind = data.kind;
    if (!['OTP', 'Lease', 'Approval', 'Other'].includes(kind)) throw new HttpError(400, 'Choose a task type.');
    const status = data.status ?? previous?.status ?? 'pending';
    if (!['pending', 'completed'].includes(status)) throw new HttpError(400, 'Choose a valid task status.');
    const listingId = field(data, 'listingId', 'Listing', 80, true);
    if (listingId && !workspace.listings.some(row => row.id === listingId)) throw new HttpError(400, 'Choose a listing from your workspace.');
    const dueDate = field(data, 'dueDate', 'Due date', 10, true);
    if (dueDate && !validDate(dueDate)) throw new HttpError(400, 'Choose a valid due date.');
    let documentUrl = field(data, 'documentUrl', 'Document link', 2048, true);
    if (documentUrl) {
      let url;
      try { url = new URL(documentUrl); } catch { throw new HttpError(400, 'Enter a valid HTTPS document link.'); }
      if (url.protocol !== 'https:' || url.username || url.password) throw new HttpError(400, 'Enter a valid HTTPS document link without credentials.');
      documentUrl = url.href;
    }
    return { id, title: field(data, 'title', 'Task', 160), kind, listingId,
      contact: field(data, 'contact', 'Contact', 100, true), reason: field(data, 'reason', 'Context', 4000), dueDate, documentUrl, status,
      completedAt: status === 'completed' ? previous?.completedAt ?? new Date().toISOString() : null };
  }

  const { channel } = data;
  if (!channels.includes(channel)) throw new HttpError(400, 'Choose a conversation channel.');
  const listingId = field(data, 'listingId', 'Listing', 80, true);
  if (listingId && !workspace.listings.some(row => row.id === listingId)) {
    throw new HttpError(400, 'Choose a listing from your workspace.');
  }
  const followUp = field(data, 'followUp', 'Follow-up date', 10, true);
  if (followUp && !validDate(followUp)) throw new HttpError(400, 'Choose a valid follow-up date.');
  return {
    id, contact: field(data, 'contact', 'Contact', 100), channel, listingId,
    notes: field(data, 'notes', 'Notes', 4000),
    nextAction: field(data, 'nextAction', 'Next step', 180, true),
    followUp, updatedAt: new Date().toISOString()
  };
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  try {
    const localPort = server.address().port;
    const hosts = [address + ':' + localPort, 'localhost:' + localPort];
    const host = request.headers.host;
    if (!hosts.includes(host) || (request.headers.origin && request.headers.origin !== 'http://' + host)) {
      throw new HttpError(403, 'Open Sylon from this Mac.');
    }
    const method = request.method;
    const { pathname } = new URL(request.url, 'http://' + host);

    if (method === 'GET' && assets.has(pathname)) {
      const [filename, contentType] = assets.get(pathname);
      const bytes = await readFile(new URL('../public/' + filename, import.meta.url));
      response.writeHead(200, { 'Content-Type': contentType });
      return response.end(bytes);
    }
    if (method === 'GET' && pathname.startsWith('/photos/')) {
      const photo = store.snapshot().listings.find(row => row.photo?.url === pathname)?.photo;
      if (!photo || !/^\/photos\/[a-f0-9-]{36}$/.test(pathname)) throw new HttpError(404, 'Photo not found.');
      let bytes;
      try { bytes = await readFile(join(photoDirectory, pathname.slice('/photos/'.length))); }
      catch (error) { if (error.code === 'ENOENT') throw new HttpError(404, 'Photo not found.'); throw error; }
      response.writeHead(200, { 'Content-Type': photo.contentType, 'Content-Length': bytes.length });
      return response.end(bytes);
    }
    if (method === 'GET' && pathname === '/api/workspace') return reply(response, 200, snapshot());
    if (method === 'POST' && pathname === '/api/assistant') {
      const question = field(await input(request), 'question', 'Question', 500);
      const answer = await demoProvider.answer({ question, workspace: store.snapshot() });
      return reply(response, 200, { answer, mode: 'demo' });
    }

    const route = pathname.match(/^\/api\/(listings|conversations|tasks)(?:\/([\w-]+))?$/);
    if (route && ((method === 'POST' && !route[2]) || (method === 'PUT' && route[2]))) {
      const [, collection, existingId] = route;
      const key = request.headers['idempotency-key'];
      const match = request.headers['if-match'];
      if (key !== undefined && !/^[\w-]{16,100}$/.test(key)) throw new HttpError(400, 'Invalid idempotency key.');
      if (match !== undefined && (!existingId || !/^"[a-f0-9]{64}"$/.test(match))) throw new HttpError(400, 'Invalid record version.');
      const data = await input(request, collection === 'listings' ? MAX_LISTING_BODY_BYTES : 32_768);
      const signature = key && hash([method, pathname, match, data]);
      let savedVersion;
      let newPhotoPath;
      let previousPhoto;
      try {
        await store.update(async next => {
          const now = Date.now();
          const requests = key ? (next.requests ?? []).filter(entry => now - entry.at < requestLifetime) : [];
          const replay = requests.find(entry => entry.key === key);
          if (replay) {
            if (replay.signature !== signature) throw new HttpError(409, 'This save key was already used for a different change.');
            savedVersion = replay.version;
            return false;
          }
          const records = next[collection];
          const index = existingId ? records.findIndex(row => row.id === existingId) : -1;
          if (existingId && index < 0) throw new HttpError(404, 'This record could not be found.');
          if (match && match !== '"' + hash(records[index]) + '"') {
            throw new HttpError(412, 'This record changed elsewhere. Review its latest version before trying again.');
          }
          const record = recordFor(collection, data, next, existingId ?? randomUUID());
          if (collection === 'listings' && data.photo !== undefined) {
            previousPhoto = record.photo;
            record.photo = null;
            if (data.photo !== null) {
              const photoBytes = decodePhoto(data.photo);
              await mkdir(photoDirectory, { recursive: true });
              const filename = randomUUID();
              newPhotoPath = join(photoDirectory, filename);
              await writeFile(newPhotoPath, photoBytes, { flag: 'wx', mode: 0o600 });
              record.photo = { url: '/photos/' + filename, contentType: data.photo.contentType, sizeBytes: photoBytes.length };
            }
          }
          if (index >= 0) records.splice(index, 1);
          if (collection === 'conversations' || index < 0) records.unshift(record);
          else records.splice(index, 0, record);
          savedVersion = hash(record);
          if (key) next.requests = [...requests, { key, signature, version: savedVersion, at: now }].slice(-requestLimit);
        });
      } catch (error) {
        if (newPhotoPath) await rm(newPhotoPath, { force: true }).catch(() => {});
        throw error;
      }
      // Never remove the old image until both the new file and record are saved.
      if (previousPhoto && /^\/photos\/[a-f0-9-]{36}$/.test(previousPhoto.url)) {
        await rm(join(photoDirectory, previousPhoto.url.slice('/photos/'.length)), { force: true }).catch(() => {});
      }
      return reply(response, existingId ? 200 : 201, { ...snapshot(), savedVersion });
    }
    throw new HttpError(404, 'That page could not be found.');
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    reply(response, error.status ?? 500, { error: error.status ? error.message : 'Something went wrong. Try again.' });
  }
});

server.listen(port, address, () => console.log('Sylon Systems · http://' + address + ':' + server.address().port));
