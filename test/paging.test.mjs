import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { localDay } from '../src/overview.mjs';

async function launch(directory) {
  const server = spawn(process.execPath, ['src/server.mjs'], {
    env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'inherit']
  });
  const address = await Promise.race([
    once(createInterface({ input: server.stdout }), 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  async function call(path, method = 'GET', body, status = method === 'POST' && !path.includes('/') ? 201 : 200) {
    const response = await fetch(address + '/api/' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    assert.equal(response.status, status, method + ' ' + path);
    return response.json();
  }
  return { call, async stop() { const stopped = once(server, 'exit'); server.kill(); await stopped; } };
}

const day = offset => { const date = new Date(); date.setDate(date.getDate() + offset); return localDay(date); };
const at = minutes => new Date(Date.UTC(2026, 10, 1) + minutes * 60_000).toISOString();

// A fictional agency with more of everything than one page shows.
function fixture() {
  const conversations = Array.from({ length: 250 }, (_, index) => ({
    id: 'conversation-' + String(index).padStart(3, '0'), contact: 'Logged Contact ' + index, channel: index % 2 ? 'Email' : 'Phone',
    notes: index === 7 ? 'Asked about the rooftop garden' : 'Fictional note', nextAction: 'Call back',
    followUp: index < 120 ? day(-1 - (index % 30)) : index < 130 ? day(0) : index < 150 ? day(5) : '',
    listingId: '', updatedAt: at(index), createdAt: at(index)
  }));
  const whatsappThreads = Array.from({ length: 140 }, (_, index) => ({
    id: 'chat-' + String(index).padStart(3, '0'), phoneId: 'fixture', sender: '2782' + String(1000000 + index), contact: 'Chat Buyer ' + index, listingId: '',
    handoff: index < 130 ? { status: 'waiting', urgent: index === 129, openedAt: at(index), title: 'Needs an agent', reason: 'Fictional question', messageId: 'chat-' + index + '-m29' }
      : index < 135 ? { status: 'owned', manual: true, openedAt: at(index) } : null,
    messages: Array.from({ length: index === 0 ? 230 : 30 }, (_, m) => ({ id: 'chat-' + index + '-m' + m, direction: m % 2 ? 'sylon' : 'incoming',
      text: index === 50 && m === 12 ? 'Is the café near the rooftop garden?' : 'Message ' + m, at: at(index * 300 + m) }))
  }));
  const listings = Array.from({ length: 130 }, (_, index) => ({
    id: 'listing-' + String(index).padStart(3, '0'), title: index + ' Fixture Street', area: index % 2 ? 'Sea Point, Cape Town' : 'Parkhurst, Johannesburg',
    price: 1000000 + index, status: index % 10 ? 'Active' : 'Draft', description: index === 42 ? 'North-facing flat with a rooftop garden.' : '', photo: null
  }));
  const calendar = [
    ...Array.from({ length: 3 }, (_, index) => ({ id: 'today-' + index, title: 'Viewing today ' + index, date: day(0), time: '1' + index + ':00', duration: 30, kind: 'Viewing', status: 'Scheduled' })),
    ...Array.from({ length: 40 }, (_, index) => ({ id: 'later-' + index, title: 'Viewing later ' + index, date: day(10 + index), time: '09:00', duration: 30, kind: 'Viewing', status: 'Scheduled' }))
  ];
  return { listings, conversations, whatsappThreads, calendar };
}

test('the workspace stays bounded and long lists come a page at a time', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-paging-'));
  let server;
  try {
    await writeFile(join(directory, 'workspace.json'), JSON.stringify(fixture()));
    server = await launch(directory);
    const { call } = server;

    // The workspace: the 100 most urgent chats with their latest 20 messages, today's appointments, the first 100 follow-ups.
    const workspace = await call('workspace');
    assert.equal(workspace.people, undefined);
    assert.equal(workspace.attentionTotal, 130);
    assert.equal(workspace.whatsappThreads.length, 100);
    assert.equal(workspace.whatsappThreads[0].id, 'chat-129', 'urgent handoffs come first');
    assert.equal(workspace.whatsappThreads[1].id, 'chat-000', 'then the longest waiting');
    assert.deepEqual(workspace.whatsappThreads[1].messages.map(row => row.id), Array.from({ length: 20 }, (_, m) => 'chat-0-m' + (210 + m)));
    assert.equal(workspace.whatsappThreads[1].earlierMessages, 210);
    assert.ok(workspace.whatsappThreads.every(row => !row.handoff.manual));
    assert.deepEqual(workspace.calendar.map(row => row.id).sort(), ['today-0', 'today-1', 'today-2']);
    assert.equal(workspace.conversationTotal, 250);
    assert.equal(workspace.overview.followUps.length, 100);
    assert.equal(workspace.overview.followUpTotal, 150);
    assert.equal(workspace.overview.dueTotal, 130);
    assert.deepEqual(workspace.conversations.map(row => row.id), workspace.overview.followUps.map(row => row.conversationId));
    assert.ok(workspace.conversations.every(row => /^[a-f0-9]{64}$/.test(row.version)));

    // A chat the workspace does not carry is read on its own, its latest 100 messages first.
    const chat = await call('whatsapp/threads/chat-000');
    assert.equal(chat.thread.messages.length, 100);
    assert.equal(chat.thread.earlierMessages, 130);
    assert.equal((await call('whatsapp/threads/chat-139')).thread.handoff, null);
    await call('whatsapp/threads/missing', 'GET', undefined, 404);
    const changed = await call('whatsapp/threads/chat-139', 'POST', { action: 'pause' });
    assert.equal(changed.thread.id, 'chat-139');
    assert.equal(changed.thread.paused, true);

    // The inbox transcript pages backwards from the latest message.
    const latest = await call('inbox/chat-000');
    assert.equal(latest.messages.length, 100);
    assert.equal(latest.firstMessage, 130);
    assert.equal(latest.totalMessages, 230);
    const earlier = await call('inbox/chat-000?before=' + latest.firstMessage);
    assert.equal(earlier.firstMessage, 30);
    assert.equal(earlier.messages.at(-1).id, 'chat-0-m129');
    assert.equal((await call('inbox/chat-000?before=30')).messages[0].id, 'chat-0-m0');

    // WhatsApp inbox and logged conversations: 100 a page, with totals.
    const inbox = await call('inbox?scope=team&folder=open');
    assert.equal(inbox.items.length, 100);
    assert.equal(inbox.total, 140);
    assert.equal(inbox.pageSize, 100);
    assert.equal((await call('inbox?scope=team&folder=open&offset=100')).items.length, 40);
    assert.equal((await call('inbox?scope=team&folder=open&limit=200')).items.length, 140);
    await call('inbox?scope=team&folder=open&offset=-1', 'GET', undefined, 400);

    const logged = await call('conversations');
    assert.equal(logged.rows.length, 100);
    assert.equal(logged.total, 250);
    assert.deepEqual([...new Set(logged.rows.map(row => row.followUpPriority))], ['overdue'], 'overdue follow-ups first');
    const rest = await call('conversations?offset=100&limit=100');
    assert.deepEqual(rest.rows.slice(18, 23).map(row => row.followUpPriority), ['overdue', 'overdue', 'today', 'today', 'today']);
    assert.equal((await call('conversations?channel=Email')).total, 125);
    assert.deepEqual((await call('conversations?q=rooftop')).rows.map(row => row.id), ['conversation-007']);
    assert.equal((await call('conversations/conversation-200')).row.contact, 'Logged Contact 200');
    await call('conversations/missing', 'GET', undefined, 404);

    // The calendar asks for a date range.
    const range = await call('calendar?from=' + day(10) + '&to=' + day(19));
    assert.equal(range.rows.length, 10);
    assert.equal(range.truncated, false);
    assert.deepEqual((await call('calendar?from=' + day(5) + '&to=' + day(5))).followUps.length, 20);
    await call('calendar?from=' + day(0) + '&to=' + day(90), 'GET', undefined, 400);
    await call('calendar?from=nope&to=' + day(1), 'GET', undefined, 400);
    assert.equal((await call('calendar/later-3')).row.title, 'Viewing later 3');

    // Full-text search: listings, chats with their messages, and logged conversations.
    const listingPage = await call('listings');
    assert.equal(listingPage.rows.length, 100);
    assert.equal(listingPage.total, 130);
    assert.ok(listingPage.rows.every(row => /^[a-f0-9]{64}$/.test(row.version)));
    assert.equal((await call('listings?offset=100')).rows[0].id, 'listing-100');
    assert.equal((await call('listings?status=Draft')).total, 13);
    assert.equal((await call('listings?q=sea point&status=Draft')).total, 0, 'Draft listings are the even ones, in Parkhurst');
    assert.equal((await call('listings?q=CAPE')).total, 65);
    assert.deepEqual((await call('listings?q=rooftop north')).rows.map(row => row.id), ['listing-042']);
    await call('listings?status=Sold-ish', 'GET', undefined, 400);
    const found = await call('inbox?scope=team&folder=open&q=cafe garden');
    assert.deepEqual(found.items.map(row => [row.id, row.match.id]), [['chat-050', 'chat-50-m12']]);
    assert.equal(found.items[0].match.text, 'Is the café near the rooftop garden?');
    assert.deepEqual((await call('inbox?scope=team&folder=open&q=27821000050')).items.map(row => row.id), ['chat-050']);
    const named = await call('inbox?scope=team&folder=open&q=chat buyer 13');
    assert.deepEqual(named.items.map(row => row.id).sort(), ['chat-013', ...Array.from({ length: 10 }, (_, index) => 'chat-13' + index)]);
    assert.ok(named.items.every(row => !row.match));
    assert.deepEqual((await call('conversations?q=garden asked')).rows.map(row => row.id), ['conversation-007']);
    assert.equal((await call('conversations?q=roof')).total, 1, 'word starts match');
    assert.equal((await call('conversations?q=oof')).total, 0);

    // Saving returns the saved record even when the workspace does not list it.
    const created = await call('conversations', 'POST', { contact: 'Undated Contact', channel: 'Email', notes: 'Fictional', followUp: '', nextAction: '' });
    assert.equal(created.record.contact, 'Undated Contact');
    assert.equal(created.savedVersion, created.record.version);
    assert.ok(!created.conversations.some(row => row.id === created.record.id));
    assert.equal(created.conversationTotal, 251);

    // Tasks and contacts: pages and searched choices.
    for (const title of ['First task', 'Second task', 'Third task']) await call('tasks', 'POST', { title, due: day(1), kind: 'Call', priority: 'Normal' }, 200);
    const tasks = await call('tasks?status=open&offset=1&limit=1');
    assert.equal(tasks.rows.length, 1);
    assert.equal(tasks.total, 3);
    assert.equal(tasks.offset, 1);
    assert.equal(tasks.pageSize, 150);
    for (let index = 0; index < 30; index++) await call('people', 'POST', { name: 'Picker Person ' + String(index).padStart(2, '0') });
    const names = (await call('contact-options?q=')).items.map(row => row.name);
    assert.equal(names.length, 25);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
    const first = await call('contact-options?q=picker');
    assert.equal(first.items.length, 25);
    assert.deepEqual(first.items.slice(0, 2).map(row => row.name), ['Picker Person 00', 'Picker Person 01']);
    assert.deepEqual((await call('contact-options?q=person 2')).items.map(row => row.name), Array.from({ length: 10 }, (_, index) => 'Picker Person 2' + index));
    await call('people', 'POST', { name: 'Thandiwe Mokoena', phones: ['+27 82 555 0101'], emails: ['thandi@example.test'], tags: ['Seller'] });
    assert.deepEqual((await call('contact-options?q=thandi seller')).items.map(row => row.name), ['Thandiwe Mokoena']);
    assert.deepEqual((await call('contact-options?q=082 555')).items.map(row => row.name), ['Thandiwe Mokoena']);
    assert.deepEqual((await call('contact-options?q=example')).items.map(row => row.name), ['Thandiwe Mokoena']);
    assert.deepEqual((await call('people?q=mokoena')).items.map(row => row.name), ['Thandiwe Mokoena']);
    const ids = first.items.slice(3, 5).map(row => row.id);
    assert.deepEqual((await call('contact-options?ids=' + ids.join(','))).items.map(row => row.id), ids);
  } finally {
    await server?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
