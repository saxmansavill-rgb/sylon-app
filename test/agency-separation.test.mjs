// Two agencies on one hosted server, each with its own connected database (separate local databases stand in for
// separate Supabase projects). The real server runs as a child process; outgoing email and Meta calls are replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
// Creating databases and connecting a local one as a team database both need a local test server.
const local = !!databaseURL && /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(databaseURL);
const signingKey = Buffer.from('fictional-webhook-signing-key');
const password = 'a long test-only password';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6N2sAAAAASUVORK5CYII=';
const pdf = Buffer.from('%PDF-1.4\nFictional Alphaville document\n%%EOF');

const preload = `
import { appendFileSync } from 'node:fs';
const real = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = String(input?.url ?? input);
  if (url === 'https://api.resend.com/emails') { appendFileSync(process.env.TEST_MAILBOX, options.body + '\\n'); return Response.json({ id: 'sent' }); }
  if (url.startsWith('https://api.resend.com/emails/receiving/')) return Response.json({ from: 'Fictional Buyer <buyer@example.test>', subject: 'Viewing enquiry', text: 'Name: Fictional Buyer\\nPhone: 0820000000\\nMessage: Is it available?' });
  if (url.startsWith('https://graph.facebook.com/')) return Response.json({ display_phone_number: '+27 00 000 0000', verified_name: 'Fictional' });
  return real(input, options);
};`;

async function launch(directory, namespace, platformURL) {
  const child = spawn(process.execPath, ['--import', pathToFileURL(join(directory, 'preload.mjs')).href, 'src/server.mjs'], {
    env: { ...process.env, PORT: '0', SYLON_MODE: 'pilot', SYLON_TEAM_ONBOARDING: '1', SYLON_PUBLIC_ORIGIN: 'https://sylon.example.test', SYLON_DATA_DIR: join(directory, 'data'),
      DATABASE_URL: platformURL, SYLON_DATABASE_NAMESPACE: namespace, SYLON_DATABASE_LOCAL_TEST: '1', SYLON_PILOT_ADMIN_TOKEN: 'test-operator-code-that-is-long-enough',
      SYLON_SECRET_KEY: 'test-encryption-key-that-is-long-enough', SYLON_RESEND_API_KEY: 're_fictional', SYLON_MAIL_FROM: 'Sylon <test@example.test>',
      SYLON_INBOUND_EMAIL_DOMAIN: 'in.example.test', SYLON_RESEND_WEBHOOK_SECRET: 'whsec_' + signingKey.toString('base64'), TEST_MAILBOX: join(directory, 'mail.ndjson') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let errors = ''; child.stderr.on('data', chunk => errors += chunk);
  const lines = createInterface({ input: child.stdout });
  const address = await Promise.race([
    new Promise(resolve => lines.on('line', line => { if (line.startsWith('Sylon Systems · ')) resolve(line.split(' · ')[1]); })),
    once(child, 'exit').then(([code]) => { throw new Error('Server startup ' + code + ': ' + errors); })]);
  return { address, async stop() { if (child.exitCode !== null) return; const stopped = once(child, 'exit'); child.kill('SIGTERM'); await stopped; } };
}

test('two agencies with their own databases share records inside each agency and nothing between them', { skip: !local, timeout: 180000 }, async () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  // The platform database holds accounts; each agency connects its own.
  const names = ['platform', 'alpha', 'bravo'].map(name => 'sep_' + name + '_' + suffix);
  const [platformURL, alphaURL, bravoURL] = names.map(name => { const url = new URL(databaseURL); url.pathname = '/' + name; return url.href; });
  const directory = await mkdtemp(join(tmpdir(), 'sylon-separation-'));
  const admin = new pg.Client({ connectionString: databaseURL });
  let server;
  await admin.connect();
  try {
    for (const name of names) await admin.query('CREATE DATABASE ' + name);
    await writeFile(join(directory, 'preload.mjs'), preload);
    const start = () => launch(directory, 'sep_' + suffix, platformURL);
    server = await start();

    async function send(who, path, { method = 'GET', body, headers = {}, raw } = {}) {
      const response = await fetch(server.address + path, { method, redirect: 'manual',
        headers: { ...(body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}), ...(who ? { Cookie: who.cookie } : {}), ...headers },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
      const bytes = Buffer.from(await response.arrayBuffer());
      let data; try { data = JSON.parse(bytes); } catch { data = undefined; }
      return { status: response.status, data, text: bytes.toString('utf8'), bytes, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    async function ok(who, path, options) {
      const result = await send(who, path, options);
      assert(result.status < 300, (options?.method ?? 'GET') + ' ' + path + ' ' + result.status + ' ' + result.text);
      return result.data;
    }
    const post = (who, path, body) => ok(who, path, { method: 'POST', body });
    const lastLink = async (email, key) => {
      const messages = (await readFile(join(directory, 'mail.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)).filter(message => message.to[0] === email);
      return new URLSearchParams(new URL(messages.at(-1).text.match(/https:\/\/sylon\.example\.test\/#[^\s]+/)[0]).hash.slice(1)).get(key);
    };

    async function agency(label, marker, teamURL, phoneId, appSecret) {
      const email = label + '-owner@example.test';
      await post(null, '/api/auth/register', { name: marker + ' Owner', email, requestId: 'register-' + label + '-request' });
      const verified = await send(null, '/api/auth/verify-email', { method: 'POST', body: { token: await lastLink(email, 'verify'), password } });
      assert.equal(verified.status, 200, verified.text);
      const owner = { cookie: verified.cookie, id: verified.data.account.id, workspace: verified.data.workspace.id, email };
      assert.equal((await ok(owner, '/api/onboarding')).step, 'database');
      if (label === 'alpha') {
        // A wrong password and an unreachable address are told apart, and neither saves anything.
        const wrong = new URL(teamURL); wrong.password = 'not-the-password';
        const unreachable = new URL(teamURL); unreachable.port = '1';
        for (const [url, expected] of [[wrong, /password was not accepted/], [unreachable, /could not reach/]]) {
          const refused = await send(owner, '/api/onboarding/database', { method: 'POST', body: { connectionString: url.href } });
          assert.equal(refused.status, 400, refused.text);
          assert.match(refused.data.error, expected);
          assert(!refused.text.includes(url.password));
        }
        assert.equal((await ok(owner, '/api/onboarding')).database.connected, false);
      }
      assert.equal((await post(owner, '/api/onboarding/database', { connectionString: teamURL })).database.connected, true);
      await post(owner, '/api/onboarding/team', { name: marker + ' Realty' });

      const memberEmail = label + '-agent@example.test';
      await post(owner, '/api/team-invitations', { email: memberEmail, requestId: 'invite-' + label + '-member-1' });
      const joined = await send(null, '/api/session/accept-invite', { method: 'POST', body: { token: await lastLink(memberEmail, 'invite'), name: marker + ' Agent', password } });
      assert.equal(joined.status, 200, joined.text);
      assert.equal(joined.data.workspace.id, owner.workspace);
      const member = { cookie: joined.cookie, id: joined.data.account.id, workspace: owner.workspace, email: memberEmail };
      const spare = await post(owner, '/api/team-invitations', { email: label + '-spare@example.test', requestId: 'invite-' + label + '-spare-01' });
      const spareToken = await lastLink(label + '-spare@example.test', 'invite');

      const listing = (await post(owner, '/api/listings', { title: marker + ' House', area: 'Zanzibar ' + marker, price: 1230000, status: 'Active', photo: { contentType: 'image/png', dataBase64: png } })).record;
      const person = await post(owner, '/api/people', { name: marker + ' Zanzibar Contact', ownerId: owner.id });
      const deal = await post(owner, '/api/deals', { title: marker + ' Zanzibar Deal', contactId: person.id });
      const document = (await post(owner, '/api/deals/' + deal.id + '/documents', { name: marker + '.pdf', content: pdf.toString('base64') })).document;
      const task = await post(owner, '/api/tasks', { title: marker + ' Zanzibar task', contactId: person.id, due: '2099-01-01' });
      const conversation = (await post(owner, '/api/conversations', { contact: marker + ' Zanzibar Caller', channel: 'Phone', notes: marker + ' private note', listingId: listing.id })).record;
      const appointment = (await post(owner, '/api/calendar', { title: marker + ' Zanzibar viewing', date: '2099-01-02', time: '10:00', duration: 30, kind: 'Viewing', status: 'Scheduled' })).record;
      const lead = await post(owner, '/api/leads', { externalId: 'manual-' + label, name: marker + ' Zanzibar Buyer', phone: '0821111111', message: marker + ' enquiry' });
      const source = (await post(owner, '/api/leads/settings', { action: 'save-source', kind: 'website', label: marker + ' site' })).source;
      const sourceKey = (await post(owner, '/api/leads/settings', { action: 'rotate-key', sourceId: source.id })).key;
      const template = await post(owner, '/api/templates', { name: marker + ' template', text: marker + ' Zanzibar {{contact}}' });
      const list = await post(owner, '/api/follow-up', { name: marker + ' list', filters: {} });
      await post(owner, '/api/channels/whatsapp', { phoneNumberId: phoneId, accessToken: 'fictional-access-token-for-tests', appSecret });
      await post(owner, '/api/whatsapp/connection', { action: 'connect', dedicatedWorkNumber: true, noticeAccepted: true });
      const message = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneId },
        contacts: [{ wa_id: '27820000000', profile: { name: marker + ' Zanzibar Chat' } }],
        messages: [{ id: 'wamid.' + label, from: '27820000000', timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: marker + ' WhatsApp message' } }] } }] }] });
      assert.equal((await send(null, '/webhooks/whatsapp/' + owner.workspace, { method: 'POST', raw: message, headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', appSecret).update(message).digest('hex') } })).status, 200);
      const thread = (await ok(owner, '/api/inbox')).items?.[0] ?? (await ok(owner, '/api/workspace')).whatsappThreads[0];
      assert(thread?.id, 'the WhatsApp chat arrived');
      const address = (await post(owner, '/api/channels/email', {})).email.address;
      return { owner, member, marker, message, spare, spareToken, address,
        ids: { listing: listing.id, photo: listing.photo.url, person: person.id, deal: deal.id, document: document.id, task: task.id, conversation: conversation.id,
          appointment: appointment.id, lead: lead.id, source: source.id, template: template.id, list: list.id, thread: thread.id }, sourceKey };
    }

    const a = await agency('alpha', 'Alphaville', alphaURL, '100000001', 'a'.repeat(32));
    const b = await agency('bravo', 'Bravoton', bravoURL, '100000002', 'b'.repeat(32));

    const shared = async agencyOf => {
      for (const who of [agencyOf.owner, agencyOf.member]) {
        assert.equal((await ok(who, '/api/listings/' + agencyOf.ids.listing)).row.title, agencyOf.marker + ' House');
        assert.deepEqual((await send(who, agencyOf.ids.photo)).bytes, Buffer.from(png, 'base64'));
      }
      assert.deepEqual((await send(agencyOf.owner, '/api/deals/' + agencyOf.ids.deal + '/documents/' + agencyOf.ids.document)).bytes, pdf);
    };
    await shared(a); await shared(b);

    // Everything agency A has stored, read straight from its own database. Reminders are the server's own writes.
    async function contents(url) {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        const rows = (await client.query("SELECT namespace,name,collection,id,value FROM sylon_private.records WHERE collection<>'notifications' ORDER BY 1,2,3,4")).rows;
        const blobs = (await client.query("SELECT namespace,name,md5(content) FROM sylon_private.blobs ORDER BY 1,2")).rows;
        return { rows, blobs };
      } finally { await client.end(); }
    }
    const before = await contents(alphaURL);
    assert(JSON.stringify(before).includes('Alphaville') && before.blobs.length >= 2);
    assert(!JSON.stringify(await contents(bravoURL)).includes('Alphaville'), 'each agency is in its own database');
    const agencyBefore = await ok(a.owner, '/api/agency');
    const channelsBefore = await ok(a.owner, '/api/channels');

    const x = a.ids;
    const reads = [
      '/api/session', '/api/workspace', '/api/listings', '/api/listings?q=Zanzibar', '/api/listings?agent=' + a.owner.id, '/api/listings/' + x.listing, x.photo,
      '/api/conversations?q=Zanzibar', '/api/conversations/' + x.conversation, '/api/calendar?from=2099-01-01&to=2099-01-31', '/api/calendar?from=2099-01-01&to=2099-01-31&agent=' + a.owner.id,
      '/api/calendar/' + x.appointment, '/api/calendar/' + x.appointment + '.ics', '/api/people', '/api/people?q=Zanzibar', '/api/people/' + x.person, '/api/people.csv', '/api/contact-options?q=Zanzibar',
      '/api/tasks', '/api/tasks?owner=' + a.owner.id, '/api/tasks/' + x.task, '/api/deals', '/api/deals/' + x.deal, '/api/deals/' + x.deal + '/documents/' + x.document,
      '/api/leads', '/api/leads?q=Zanzibar', '/api/leads/' + x.lead, '/api/leads/settings', '/api/inbox', '/api/inbox?q=Zanzibar', '/api/inbox/' + x.thread, '/api/whatsapp/threads/' + x.thread,
      '/api/activity', '/api/activity?q=Zanzibar', '/api/activity.csv', '/api/follow-up', '/api/follow-up?list=' + x.list, '/api/follow-up.csv', '/api/reports', '/api/reports.csv',
      '/api/recommendations', '/api/handover/' + a.member.id, '/api/catch-up', '/api/pipelines', '/api/checklists', '/api/templates', '/api/workflows', '/api/workflow-runs',
      '/api/workflow-runs?contact=' + x.person, '/api/work-alerts', '/api/contact-recap?contact=' + x.person, '/api/agency', '/api/filters', '/api/channels', '/api/team-invitations',
      '/api/onboarding', '/api/notifications/settings', '/api/assistant/usage', '/api/assistant/hosted-connection', '/api/workspaces/' + a.owner.workspace + '/export',
      '/api/workspaces/' + b.owner.workspace + '/export'
    ];
    const privateValues = [a.marker, a.owner.id, a.member.id, a.owner.email, a.address, ...Object.values(x).filter(value => !['sales'].includes(value))];
    for (const who of [b.owner, b.member]) {
      for (const path of reads) {
        const result = await send(who, path);
        assert(result.status < 500, path + ' ' + result.status);
        for (const value of privateValues) assert(!result.text.includes(value), path + ' shows another agency’s ' + value);
        // Naming the other workspace in the header never switches to it. (/api/session only describes the caller.)
        if (path !== '/api/session') assert.equal((await send(who, path, { headers: { 'X-Sylon-Workspace': a.owner.workspace } })).status, 401, path);
      }
      // The notification stream refuses another workspace's name before it opens.
      assert.equal((await send(who, '/api/events', { headers: { 'X-Sylon-Workspace': a.owner.workspace } })).status, 401);
      const answer = await send(who, '/api/assistant', { method: 'POST', body: { question: 'Summarise Zanzibar', previousSources: [x.thread] } });
      assert(!answer.text.includes(a.marker));
    }

    const writes = [
      ['PUT', '/api/listings/' + x.listing, { title: 'Taken', area: 'Taken', price: 1, status: 'Active' }],
      ['POST', '/api/listings/assign', { ids: [x.listing], agentId: b.owner.id }],
      ['POST', '/api/conversations', { contact: 'Taken', channel: 'Phone', notes: 'Taken', listingId: x.listing }],
      ['PUT', '/api/conversations/' + x.conversation, { contact: 'Taken', channel: 'Phone', notes: 'Taken' }],
      ['PUT', '/api/calendar/' + x.appointment, { title: 'Taken', date: '2099-01-03', time: '10:00', duration: 30, kind: 'Viewing', status: 'Scheduled' }],
      ['PUT', '/api/people/' + x.person, { name: 'Taken' }],
      ['POST', '/api/people/' + x.person, { action: 'archive' }],
      ['POST', '/api/people/bulk', { ids: [x.person], action: 'archive' }],
      ['POST', '/api/people/merge', { primaryId: x.person, duplicateId: b.ids.person }],
      ['POST', '/api/tasks', { title: 'Taken', contactId: x.person, due: '2099-01-01' }],
      ['PUT', '/api/tasks/' + x.task, { title: 'Taken' }],
      ['POST', '/api/tasks/' + x.task, { action: 'complete' }],
      ['POST', '/api/deals', { title: 'Taken', contactId: x.person }],
      ['PUT', '/api/deals/' + x.deal, { title: 'Taken' }],
      ['POST', '/api/deals/' + x.deal, { action: 'checklist' }],
      ['POST', '/api/deals/' + x.deal + '/documents', { name: 'taken.pdf', content: pdf.toString('base64') }],
      ['POST', '/api/leads/' + x.lead, { action: 'delete' }],
      ['POST', '/api/leads/settings', { action: 'rotate-key', sourceId: x.source }],
      ['POST', '/api/leads/preview', { sourceId: x.source }],
      ['POST', '/api/leads/whatsapp', { threadIds: [x.thread] }],
      ['POST', '/api/people', { name: 'Taken', ownerId: a.member.id }],
      ['POST', '/api/tasks', { title: 'Taken', ownerId: a.member.id, due: '2099-01-01' }],
      ['POST', '/api/calendar', { title: 'Taken', date: '2099-01-02', time: '11:00', duration: 30, kind: 'Viewing', status: 'Scheduled', listingId: x.listing }],
      ['PUT', '/api/filters', { page: 'leads', values: { agent: a.owner.id } }],
      ['POST', '/api/inbox/' + x.thread, { action: 'close' }],
      ['POST', '/api/whatsapp/threads/' + x.thread, { action: 'resolve' }],
      ['POST', '/api/recommendations/' + x.lead, { action: 'dismiss' }],
      ['POST', '/api/follow-up/' + x.list, { action: 'pin' }],
      ['POST', '/api/templates/preview', { templateId: x.template }],
      ['POST', '/api/templates', { copyId: x.template, name: 'Taken copy' }],
      ['POST', '/api/workflow-runs', { action: 'review-draft', id: x.thread }],
      ['POST', '/api/team-invitations/resend', { id: a.spare.id }],
      ['POST', '/api/team-invitations/copy', { id: a.spare.id }],
      ['POST', '/api/team-invitations/revoke', { id: a.spare.id }],
      ['POST', '/api/agency', { action: 'remove-member', accountId: a.member.id }],
      ['POST', '/api/session/workspace', { id: a.owner.workspace }],
      ['POST', '/api/session/join-agency', { token: a.spareToken }],
      ['POST', '/api/channels/whatsapp', { phoneNumberId: '100000001', accessToken: 'fictional-access-token-for-tests', appSecret: 'b'.repeat(32) }],
      ['POST', '/api/onboarding/database', { connectionString: alphaURL }],
      ['POST', '/api/pilot/accounts/' + a.owner.id + '/revoke', {}],
      ['POST', '/api/pilot/invites', { email: 'taken@example.test' }],
      ['POST', '/api/operator/drain', {}],
      ['POST', '/api/setup', { email: 'taken@example.test', name: 'Taken', agencyName: 'Taken', password }]
    ];
    for (const who of [b.owner, b.member]) {
      for (const [method, path, body] of writes) {
        const result = await send(who, path, { method, body });
        assert(result.status >= 400 && result.status < 500, method + ' ' + path + ' ' + result.status + ' ' + result.text.slice(0, 200));
        assert(!result.text.includes(a.marker), path);
        assert.equal((await send(who, path, { method, body, headers: { 'X-Sylon-Workspace': a.owner.workspace } })).status >= 400, true, path);
      }
    }
    // Without a session: lead sources and webhooks do not cross agencies.
    const form = { externalId: 'guess-1', name: 'Guess', phone: '0823333333', message: 'Guess', consent: true };
    assert.equal((await send(null, '/lead-form/' + b.owner.workspace + '/' + x.source + '/info')).status, 404);
    assert.equal((await send(null, '/lead-form/' + b.owner.workspace + '/' + x.source, { method: 'POST', body: form })).status, 404);
    assert.equal((await send(null, '/webhooks/leads/' + b.owner.workspace + '/' + x.source, { method: 'POST', body: form, headers: { Authorization: 'Bearer ' + a.sourceKey } })).status, 404);
    assert.equal((await send(null, '/webhooks/leads/' + a.owner.workspace + '/' + x.source, { method: 'POST', body: form, headers: { Authorization: 'Bearer ' + b.sourceKey } })).status, 403);
    const forged = await send(null, '/webhooks/whatsapp/' + a.owner.workspace, { method: 'POST', raw: a.message, headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', 'b'.repeat(32)).update(a.message).digest('hex') } });
    assert(forged.status >= 400 && forged.status < 500);
    // An email forwarded to B's address reaches B only.
    const body = JSON.stringify({ type: 'email.received', data: { email_id: 'fictional-email-1', to: [b.address] } });
    const stamp = String(Math.floor(Date.now() / 1000));
    assert.equal((await send(null, '/webhooks/email', { method: 'POST', raw: body, headers: { 'svix-id': 'msg_1', 'svix-timestamp': stamp,
      'svix-signature': 'v1,' + createHmac('sha256', signingKey).update('msg_1.' + stamp + '.').update(body).digest('base64') } })).status, 200);
    assert.match((await send(b.owner, '/api/leads')).text, /Fictional Buyer/);

    assert.deepEqual(await contents(alphaURL), before, 'agency A’s database is unchanged');
    assert.deepEqual(await ok(a.owner, '/api/agency'), agencyBefore);
    assert.deepEqual(await ok(a.owner, '/api/channels'), channelsBefore);

    // A restarted server with an empty disk opens both agencies from their databases.
    await server.stop();
    await rm(join(directory, 'data'), { recursive: true, force: true });
    server = await start();
    await shared(a); await shared(b);
    assert(!(await send(b.member, '/api/workspace')).text.includes(a.marker));
  } finally {
    if (server) await server.stop();
    for (const name of names) await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)').catch(() => {});
    await admin.end();
    await rm(directory, { recursive: true, force: true });
  }
});
