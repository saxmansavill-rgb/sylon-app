#!/usr/bin/env node
// Times the API calls each page makes against a generated agency (scripts/generate-load-agency.mjs). It copies
// the agency's workspace.json into a temporary folder, starts a local server on it, then requests each page's
// data a few times and reports the slowest run. Nothing leaves this computer.
//
//   node scripts/time-load-agency.mjs --from <agency folder> [--storage sqlite|json] [--runs 3]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index === -1 ? fallback : args[index + 1]; };
const source = resolve(option('--from', '.data/load-agency'));
const storage = option('--storage', 'sqlite');
const runs = Number(option('--runs', 3));
const directory = await mkdtemp(join(tmpdir(), 'sylon-load-run-'));
await copyFile(join(source, 'workspace.json'), join(directory, 'workspace.json'));

const started = performance.now();
const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.mjs', import.meta.url))], {
  env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, SYLON_STORAGE: storage, SYLON_PUBLIC_ORIGIN: '' }, stdio: ['ignore', 'pipe', 'pipe']
});
let errors = ''; child.stderr.on('data', chunk => { errors += chunk; });
const address = await Promise.race([
  new Promise(resolve => createInterface({ input: child.stdout }).on('line', line => { if (line.startsWith('Sylon Systems · http')) resolve(line.split(' · ')[1]); })),
  once(child, 'exit').then(([code]) => { throw new Error('Server exited ' + code + ': ' + errors); })
]);
const startup = performance.now() - started;

async function time(path, init) {
  const start = performance.now();
  const response = await fetch(address + path, init);
  const body = await response.arrayBuffer();
  return { ms: performance.now() - start, bytes: body.byteLength, status: response.status, body };
}
const json = result => JSON.parse(Buffer.from(result.body).toString('utf8'));

// The calls each page makes when it opens (see public/*.js). The calendar asks for the week it shows and a
// week either side.
const day = offset => { const date = new Date(); date.setUTCDate(date.getUTCDate() + offset); return date.toISOString().slice(0, 10); };
const monday = -((new Date().getUTCDay() + 6) % 7);
const pages = {
  'App start (workspace)': ['/api/workspace'],
  Listings: ['/api/listings?q=&status=&limit=100'],
  'Listing search': ['/api/listings?q=cape&status=Active'],
  Leads: ['/api/leads?filter=&limit=100', '/api/leads/settings'],
  Tasks: ['/api/tasks?status=open&limit=150'],
  Deals: ['/api/deals?outcome=Open&limit=200'],
  People: ['/api/people?q=&page=1'],
  Inbox: ['/api/inbox?scope=team&folder=new&limit=100', '/api/conversations?channel=&limit=100'],
  Calendar: ['/api/calendar?from=' + day(monday - 7) + '&to=' + day(monday + 13)],
  'Follow-up lists': ['/api/follow-up?limit=150'],
  Reports: ['/api/reports?period=30'],
  Recommendations: ['/api/recommendations'],
  'Contact search (open, then type)': ['/api/contact-options?q=', '/api/contact-options?q=mo'],
  // The first message search reads every message once; later searches reuse that.
  'Message search (common word, then no match)': ['/api/inbox?scope=team&folder=open&q=backup power', '/api/inbox?scope=team&folder=open&q=swimming pool']
};
const results = [];
try {
  // Open one thread and one person too, using ids from the lists.
  const inbox = json(await time('/api/inbox?scope=team&folder=new'));
  const thread = (inbox.items ?? inbox.rows ?? [])[0];
  if (thread) pages['Inbox thread'] = ['/api/inbox/' + thread.id];
  const people = json(await time('/api/people?q=&page=1'));
  const person = (people.rows ?? people.people ?? people.items ?? [])[0];
  if (person) pages['Person'] = ['/api/people/' + person.id];
  const chat = json(await time('/api/workspace')).whatsappThreads[0];
  if (chat) pages['WhatsApp review'] = ['/api/whatsapp/threads/' + chat.id];
  for (const [page, paths] of Object.entries(pages)) {
    let worst = { ms: 0, bytes: 0, statuses: [] };
    for (let run = 0; run < runs; run++) {
      let ms = 0, bytes = 0; const statuses = [];
      for (const path of paths) { const result = await time(path); ms += result.ms; bytes += result.bytes; statuses.push(result.status); }
      if (ms > worst.ms) worst = { ms, bytes, statuses };
    }
    results.push({ page, ms: Math.round(worst.ms), kb: Math.round(worst.bytes / 1024), status: worst.statuses.join(',') });
  }
  const listing = { title: 'Load test listing', area: 'Gardens, Cape Town', price: 2500000, status: 'Draft' };
  const save = await time('/api/listings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(listing) });
  results.push({ page: 'Save a new listing', ms: Math.round(save.ms), kb: Math.round(save.bytes / 1024), status: String(save.status) });
} finally {
  child.kill('SIGTERM'); await once(child, 'exit').catch(() => {});
  await rm(directory, { recursive: true, force: true });
}
console.log(`storage ${storage}; first start (load${storage === 'sqlite' ? ' + one-time conversion' : ''}) ${Math.round(startup)} ms; slowest of ${runs} runs:`);
console.table(results);
