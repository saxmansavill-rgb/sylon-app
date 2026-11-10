import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { demoProvider } from './assistant.mjs';
import { openStore } from './store.mjs';

const port = Number(process.env.PORT ?? 4317);
const address = '127.0.0.1';
const store = await openStore(process.env.SYLON_DATA_DIR ?? fileURLToPath(new URL('../.data', import.meta.url)));
const statuses = ['Draft', 'Active', 'Under offer', 'Sold'];
const channels = ['WhatsApp', 'Email', 'Phone', 'In person', 'Other'];
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/assets/sylon-white.png', ['assets/sylon-white.png', 'image/png']],
  ['/assets/grain.svg', ['assets/grain.svg', 'image/svg+xml']]
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function input(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Send the request as JSON.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 32_768) {
      request.resume();
      throw new HttpError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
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
    return { id, title: field(data, 'title', 'Property', 120), area: field(data, 'area', 'Area', 120), price, status };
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
  response.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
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
    if (method === 'GET' && pathname === '/api/workspace') return reply(response, 200, store.snapshot());
    if (method === 'POST' && pathname === '/api/assistant') {
      const question = field(await input(request), 'question', 'Question', 500);
      const answer = await demoProvider.answer({ question, workspace: store.snapshot() });
      return reply(response, 200, { answer, mode: 'demo' });
    }

    const route = pathname.match(/^\/api\/(listings|conversations)(?:\/([\w-]+))?$/);
    if (route && ((method === 'POST' && !route[2]) || (method === 'PUT' && route[2]))) {
      const [, collection, existingId] = route;
      const data = await input(request);
      const workspace = await store.update(next => {
        const records = next[collection];
        const index = existingId ? records.findIndex(row => row.id === existingId) : -1;
        if (existingId && index < 0) throw new HttpError(404, 'This record could not be found.');
        const record = recordFor(collection, data, next, existingId ?? randomUUID());
        if (index >= 0) records.splice(index, 1);
        if (collection === 'conversations' || index < 0) records.unshift(record);
        else records.splice(index, 0, record);
      });
      return reply(response, existingId ? 200 : 201, workspace);
    }
    throw new HttpError(404, 'That page could not be found.');
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    reply(response, error.status ?? 500, { error: error.status ? error.message : 'Something went wrong. Try again.' });
  }
});

server.listen(port, address, () => console.log('Sylon Systems · http://' + address + ':' + server.address().port));
