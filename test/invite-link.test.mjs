// The way back when an email never arrives, in a real browser against the real hosted server: a new owner can send
// the verification again or change the address, and an owner can show an invited person's private link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { launch } from './hosted-server.mjs';
import { openChrome } from '../scripts/headless-chrome.mjs';

const databaseURL = process.env.SYLON_TEST_DATABASE_URL;
const local = !!databaseURL && /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(databaseURL);

// The service answers for its public https address only, so this passes the browser's local requests on to it.
async function open(address) {
  const target = new URL(address);
  const proxy = http.createServer((request, response) => {
    const headers = { ...request.headers, host: target.host }; delete headers.origin;
    const passed = http.request({ host: target.hostname, port: target.port, path: request.url, method: request.method, headers }, answer => {
      const sent = { ...answer.headers }; delete sent['strict-transport-security'];
      if (sent['content-security-policy']) sent['content-security-policy'] = sent['content-security-policy'].replace(/;?\s*upgrade-insecure-requests/, '');
      response.writeHead(answer.statusCode, sent); answer.pipe(response);
    }).on('error', () => response.destroy());
    response.on('close', () => passed.destroy()); // the page's live updates end with the page
    request.pipe(passed);
  }).listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  return { url: 'http://127.0.0.1:' + proxy.address().port + '/', close() { proxy.closeAllConnections(); proxy.close(); } };
}

test('a missing email can be sent again, and an invitation link shown', { skip: !local, timeout: 120000 }, async t => {
  let chrome;
  try { chrome = await openChrome(); }
  catch (error) { if (!/was not found/.test(error.message)) throw error; return t.skip('Google Chrome is not installed.'); }
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12), platform = 'invite_platform_' + suffix, records = 'invite_team_' + suffix;
  const urlFor = database => { const url = new URL(databaseURL); url.pathname = '/' + database; return url.href; };
  const directory = await mkdtemp(join(tmpdir(), 'sylon-invite-link-'));
  const admin = new pg.Client({ connectionString: databaseURL });
  let server, site;
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE ' + platform);
    await admin.query('CREATE DATABASE ' + records);
    server = await launch(directory, 'invite_' + suffix, urlFor(platform));
    site = await open(server.address);
    const mail = async email => (await readFile(join(directory, 'mail.ndjson'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(message => message.to[0] === email);
    const token = async (email, key) => new URLSearchParams(new URL((await mail(email)).at(-1).text.match(/https:\/\/sylon\.example\.test\/#[^\s]+/)[0]).hash.slice(1)).get(key);
    const page = await chrome.page({ width: 1280, height: 900 });
    await page.goto(site.url);
    // Runs in the page: waits for something to be true, and finds a button a person could press.
    const helpers = `const until = async check => { for (let i = 0; i < 400; i++) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 25)); } throw new Error('Waited too long for ' + check); };
      const press = label => [...document.querySelectorAll('button')].find(item => item.textContent === label && item.checkVisibility() && !item.disabled);
      const post = async (path, data) => { const { account } = await (await fetch('/api/session')).json();
        const answer = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(account?.workspaceId ? { 'X-Sylon-Workspace': account.workspaceId } : {}) }, body: JSON.stringify(data) });
        if (!answer.ok) throw new Error(path + ' ' + answer.status + ' ' + await answer.text()); return answer.json(); };`;
    const run = body => page.evaluate('(async () => { ' + helpers + body + ' })()');

    const first = await run(`const form = await until(() => document.querySelector('#onboarding form'));
      form.elements.name.value = 'Fictional Owner'; form.elements.email.value = 'wrong@example.test'; form.requestSubmit();
      await until(() => press('Resend verification email')); const formShown = form.checkVisibility();
      press('Use a different email').click();
      const again = await until(() => { const next = document.querySelector('#onboarding form'); return next !== form && next.checkVisibility() && next; });
      const early = Boolean(press('Resend verification email'));
      again.elements.name.value = 'Fictional Owner'; again.elements.email.value = 'owner@example.test'; again.requestSubmit();
      await until(() => press('Resend verification email')); return { formShown, early };`);
    assert.deepEqual(first, { formShown: false, early: false });
    assert.equal((await mail('wrong@example.test')).length, 1);
    assert.equal((await mail('owner@example.test')).length, 1);

    await run(`await post('auth/verify-email', { token: ${JSON.stringify(await token('owner@example.test', 'verify'))}, password: 'a long test-only password' });
      await post('onboarding/database', { connectionString: ${JSON.stringify(urlFor(records))} });
      await post('onboarding/team', { name: 'Fictional Realty' });
      await post('team-invitations', { email: 'agent@example.test', role: 'agent', requestId: 'invite-link-request-01' });`);
    await page.call('Page.reload'); await new Promise(resolve => setTimeout(resolve, 1000));
    const shown = await run(`await until(() => !document.getElementById('agency-nav').hidden); document.getElementById('agency-nav').click();
      await until(() => document.querySelector('#agency-invites li')?.checkVisibility());
      const link = document.getElementById('agency-link'); const before = document.getElementById('agency-link-label').hidden;
      const show = [...document.querySelectorAll('#agency-invites button')].find(item => item.textContent === 'Show invite link'); show.click();
      await until(() => link.value); return { before, hidden: document.getElementById('agency-link-label').hidden, value: link.value, note: document.getElementById('agency-feedback').textContent };`);
    assert.equal(shown.before, true); assert.equal(shown.hidden, false);
    assert.match(shown.note, /^Share this link privately with agent@example\.test\.$/);
    const invite = new URLSearchParams(new URL(shown.value).hash.slice(1)).get('invite');
    assert.equal(invite, await token('agent@example.test', 'invite'), 'the same invitation, not a second one');
    assert.equal((await mail('agent@example.test')).length, 1, 'showing the link sends nothing');
  } finally {
    await chrome.close(); site?.close(); await server?.stop();
    for (const name of [platform, records]) await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)');
    await admin.end(); await rm(directory, { recursive: true, force: true });
  }
});
