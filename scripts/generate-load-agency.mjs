#!/usr/bin/env node
// Builds a large fictional agency for load tests: by default about 20,000 contacts, 200,000 WhatsApp messages and
// 1,000 listings. It runs the local seed script once, then copies its records with fresh ids (keeping every link
// between them inside each copy) and pads the WhatsApp threads with older messages. Everything is made up.
//
//   node scripts/generate-load-agency.mjs --dir <empty folder>     writes <folder>/workspace.json
//   options: --copies 134  --messages 200000  --listings 1000  --seed 2026
//
// Start a server on the folder (demo: SYLON_DATA_DIR=<folder> node src/server.mjs; add SYLON_STORAGE=sqlite for
// the desktop layout) and it loads, or converts, that workspace.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index === -1 ? fallback : args[index + 1]; };
if (!args.includes('--dir')) { console.error('Give an output folder: --dir <folder>'); process.exit(1); }
const directory = resolve(option('--dir'));
const copies = Number(option('--copies', 134));
const messageTarget = Number(option('--messages', 200000));
const listingTarget = Number(option('--listings', 1000));
const file = join(directory, 'workspace.json');
if (await access(file).then(() => true, () => false)) { console.error(file + ' already exists.'); process.exit(1); }

const scratch = await mkdtemp(join(tmpdir(), 'sylon-load-seed-'));
let base;
try {
  execFileSync(process.execPath, [fileURLToPath(new URL('./seed-local-data.mjs', import.meta.url)), '--dir', scratch, '--seed', option('--seed', '2026')], { stdio: 'ignore' });
  base = JSON.parse(await readFile(join(scratch, 'workspace.json'), 'utf8'));
} finally { await rm(scratch, { recursive: true, force: true }); }

const isRecords = value => Array.isArray(value) && value.length > 0 && value.every(item => item && typeof item === 'object' && typeof item.id === 'string');
// Settings lists (pipelines, lead sources, templates, workflows, goals) are kept once.
const collections = ['listings', 'contacts', 'leads', 'conversations', 'whatsappThreads', 'calendar', 'tasks', 'deals', 'activity'].filter(key => isRecords(base[key]));
const ids = new Set();
for (const key of collections) for (const row of base[key]) ids.add(row.id);
for (const thread of base.whatsappThreads) for (const message of thread.messages) ids.add(message.id);
const listingCopies = Math.max(1, Math.round(listingTarget / base.listings.length));
const listingIds = new Set(base.listings.map(row => row.id));

// Copy k of a value: every string that is a record id becomes that record's id in copy k. Listings are copied
// fewer times, so the other records of copy k link to listing copy k % listingCopies.
function remap(value, k) {
  if (typeof value === 'string' && ids.has(value)) {
    const copy = listingIds.has(value) ? k % listingCopies : k;
    return copy === 0 ? value : value + '-k' + copy;
  }
  if (Array.isArray(value)) return value.map(item => remap(item, k));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item, k)]));
  return value;
}

// Copies spread over a year in whole weeks (so weekdays stay), as a real agency's diary would be, instead of
// piling every copy's appointments and follow-ups onto the seed's few dates.
const dated = { calendar: ['date'], conversations: ['followUp'], tasks: ['due'] };
function shift(value, days) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const workspace = structuredClone(base);
for (const key of collections) {
  const count = key === 'listings' ? listingCopies : copies;
  workspace[key] = [];
  for (let k = 0; k < count; k++) {
    const days = k ? ((k * 7) % 52 - 26) * 7 : 0;
    for (const row of base[key]) {
      const copy = remap(row, k);
      for (const field of dated[key] ?? []) copy[field] = shift(copy[field], days);
      workspace[key].push(copy);
    }
  }
}

// Pad threads with older fictional messages until the total reaches the target.
const lines = ['Is it still available?', 'Can we view on Saturday morning?', 'What are the levies?', 'Thanks, I will send the documents.',
  'Is the price negotiable?', 'Does it have backup power?', 'We would like to make an offer.', 'Please call me after five.'];
let total = workspace.whatsappThreads.reduce((sum, thread) => sum + thread.messages.length, 0);
const extra = Math.max(0, messageTarget - total);
const perThread = Math.floor(extra / workspace.whatsappThreads.length);
let remainder = extra - perThread * workspace.whatsappThreads.length;
workspace.whatsappThreads.forEach((thread, t) => {
  const count = perThread + (remainder-- > 0 ? 1 : 0);
  const first = Date.parse(thread.messages[0]?.at ?? new Date().toISOString());
  const older = Array.from({ length: count }, (_, m) => ({
    id: `wamid.load${t}x${m}`, at: new Date(first - (count - m) * 3600000).toISOString(), text: lines[(t + m) % lines.length],
    type: 'text', direction: m % 2 ? 'outgoing' : 'incoming'
  }));
  thread.messages = [...older, ...thread.messages];
});
total = workspace.whatsappThreads.reduce((sum, thread) => sum + thread.messages.length, 0);

await writeFile(file, JSON.stringify(workspace) + '\n', { mode: 0o600 });
const counts = Object.fromEntries(collections.map(key => [key, workspace[key].length]));
console.log(JSON.stringify({ file, megabytes: +(JSON.stringify(workspace).length / 1048576).toFixed(1), whatsappMessages: total, ...counts }));
