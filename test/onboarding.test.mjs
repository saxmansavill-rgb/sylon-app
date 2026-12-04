import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { openAccounts } from '../src/accounts.mjs';
import { openOnboarding } from '../src/onboarding.mjs';
import { createOnboardingMailer } from '../src/onboarding-mail.mjs';

const env = { SYLON_TEAM_ONBOARDING: '1', SYLON_SECRET_KEY: 'test-only-master-key-that-is-long-enough',
  SYLON_MAC_INSTALLER_URL: 'https://downloads.example.test/Sylon.dmg', SYLON_WINDOWS_INSTALLER_URL: 'https://downloads.example.test/Sylon.exe' };
const password = 'a long test-only password';
const database = 'postgresql://sylon:test-private-password@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
const cookieRequest = value => ({ headers: { cookie: value?.split(';')[0] } });
const proofFrom = message => new URL(message.text.match(/https:\/\/sylon\.example\.test\/#[^\s]+/)[0]).hash;
const fragmentValue = (message, key) => new URLSearchParams(proofFrom(message).slice(1)).get(key);

async function fixture(run, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-onboarding-'));
  try {
    const accounts = await openAccounts(directory, { adminToken: 'test-only-operator-token-at-least-32-characters', secure: true, onboardingEnabled: true });
    const owner = await accounts.bootstrap({ email: 'owner@example.test', name: 'Owner', agencyName: 'Example agency', password });
    const request = cookieRequest(accounts.sessionCookie(owner.token));
    const delivered = [];
    const connected = new Set(); const ais = new Set();
    const settings = { directory, accounts, origin: new URL('https://sylon.example.test'), env: { ...env, ...options.env },
      verifyDatabase: async id => { connected.add(id); }, rollbackDatabase: async id => { connected.delete(id); },
      aiStatus: async id => ({ connected: ais.has(id), enabled: ais.has(id), model: 'gpt-6-luna' }),
      configureAI: async id => { ais.add(id); },
      mailTransport: async message => { delivered.push(message); return { accepted: true, id: 'test-mail' }; }, ...options };
    const onboarding = await openOnboarding(settings);
    const api = async (path, data, actor = request) => {
      const url = new URL(path, settings.origin);
      const result = { headers: {}, status: null, body: null };
      const response = { setHeader(name, value) { result.headers[name] = value; },
        writeHead(status, headers) { result.status = status; Object.assign(result.headers, headers); }, end(body) { result.html = body; } };
      const handled = await onboarding.handle({ request: actor, response, method: data === undefined ? 'GET' : 'POST', pathname: url.pathname,
        searchParams: url.searchParams, input: async () => data, reply(_response, status, body) { result.status = status; result.body = body; } });
      assert.equal(handled, true, path); return result;
    };
    const finish = async () => {
      await api('/api/onboarding/database', { connectionString: database });
      await api('/api/onboarding/ai', { action: 'connect', apiKey: 'test-key' });
      await api('/api/onboarding/team', { name: 'The shared team' });
    };
    await run({ directory, accounts, owner, request, delivered, connected, ais, onboarding, api, settings, finish });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('owner onboarding verifies dependencies, saves encrypted connections and resumes across restart', async () => fixture(async f => {
  assert.equal((await f.api('/api/onboarding')).body.step, 'database');
  await assert.rejects(f.api('/api/onboarding/team', { name: 'Too early' }), error => error.status === 409);
  await f.api('/api/onboarding/database', { connectionString: database });
  const raw = await readFile(join(f.directory, 'onboarding.json'), 'utf8');
  assert.ok(!raw.includes(database)); assert.ok(!raw.includes('test-private-password'));
  assert.equal(f.onboarding.databaseForWorkspace(f.owner.info.workspace.id).connectionString, database);
  assert.equal((await f.api('/api/onboarding')).body.step, 'ai');
  await f.api('/api/onboarding/ai', { action: 'connect', apiKey: 'test-key' });
  const reopened = await openOnboarding(f.settings);
  assert.equal((await reopened.status(f.request)).step, 'team');
  await f.api('/api/onboarding/team', { name: 'My team' });
  assert.equal(f.accounts.session(f.request).onboarding.required, false);
  const signedIn = await f.accounts.signIn({ email: 'owner@example.test', password });
  assert.equal(signedIn.info.workspace.id, f.owner.info.workspace.id);
  assert.equal(signedIn.info.workspace.name, 'My team');
  assert.equal(signedIn.info.workspaces.length, 1);
}));

test('email registration verifies the mailbox before storing a password and rejects replay', async () => fixture(async f => {
  const registration = await f.api('/api/auth/register', { name: 'New owner', email: 'new@example.test', requestId: 'registration-request-1' });
  assert.equal(registration.status, 202); assert.equal(f.delivered.length, 1);
  assert.equal(f.delivered[0].to, 'new@example.test');
  assert.ok(!JSON.stringify(registration).includes('#verify='));
  const token = fragmentValue(f.delivered[0], 'verify');
  assert.ok(token); assert.ok(!(await readFile(join(f.directory, 'onboarding.json'), 'utf8')).includes(token));
  await assert.rejects(f.accounts.signIn({ email: 'new@example.test', password }), error => error.status === 401);
  const accepted = await f.api('/api/auth/verify-email', { token, password });
  assert.equal(accepted.body.account.email, 'new@example.test');
  assert.equal(accepted.body.onboarding.required, true);
  assert.ok(accepted.headers['Set-Cookie'].includes('HttpOnly'));
  await assert.rejects(f.api('/api/auth/verify-email', { token, password }), error => error.status === 400);
  assert.ok(!(await readFile(join(f.directory, 'accounts.json'), 'utf8')).includes(password));
}));

test('team invitations send stable links once, join the right team and skip owner setup', async () => fixture(async f => {
  await f.finish();
  const created = await f.api('/api/team-invitations', { email: 'member@example.test', role: 'agent', requestId: 'invitation-request-1' });
  const again = await f.api('/api/team-invitations', { email: 'member@example.test', role: 'agent', requestId: 'invitation-request-1' });
  assert.equal(created.body.id, again.body.id); assert.equal(f.delivered.length, 1);
  assert.ok(f.delivered[0].text.includes('https://downloads.example.test/Sylon.dmg'));
  assert.ok(f.delivered[0].text.includes('https://downloads.example.test/Sylon.exe'));
  const token = fragmentValue(f.delivered[0], 'invite');
  const accepted = await f.accounts.accept({ token, name: 'Member', password });
  assert.equal(accepted.info.workspace.id, f.owner.info.workspace.id);
  assert.equal(accepted.info.workspace.role, 'agent');
  assert.equal(accepted.info.onboarding.required, false);
  assert.equal(accepted.info.workspaces.length, 1);
  assert.equal((await f.api('/api/team-invitations')).body.invitations[0].delivery, 'no longer active');
  const member = cookieRequest(f.accounts.sessionCookie(accepted.token));
  await assert.rejects(f.api('/api/onboarding/database', { connectionString: database }, member), error => error.status === 403);
  await assert.rejects(f.api('/api/team-invitations', { email: 'other@example.test' }, member), error => error.status === 403);
  const signedIn = await f.accounts.signIn({ email: 'member@example.test', password });
  assert.equal(signedIn.info.workspace.id, f.owner.info.workspace.id);
  await assert.rejects(f.accounts.accept({ token, name: 'Again', password }), error => error.status === 400);
}));

test('wrong recipients cannot redeem invites and revocation immediately invalidates copied links', async () => fixture(async f => {
  await f.finish();
  const invitation = await f.api('/api/team-invitations', { email: 'intended@example.test', requestId: 'invitation-request-2' });
  const copied = await f.api('/api/team-invitations/copy', { id: invitation.body.id });
  const token = new URLSearchParams(new URL(copied.body.url).hash.slice(1)).get('invite');
  await assert.rejects(f.accounts.join(f.request, token), error => error.status === 400);
  await f.api('/api/team-invitations/revoke', { id: invitation.body.id });
  await assert.rejects(f.accounts.accept({ token, name: 'Recipient', password }), error => error.status === 400);
  assert.equal((await f.api('/api/team-invitations')).body.invitations[0].delivery, 'revoked');
}));

test('a failed email is not reported as sent and ordinary retries cannot duplicate an uncertain delivery', async () => fixture(async f => {
  await f.finish();
  await assert.rejects(f.api('/api/team-invitations', { email: 'member@example.test', requestId: 'invitation-request-3' }), error => error.status === 503 && !error.message.includes('private'));
  await assert.rejects(f.api('/api/team-invitations', { email: 'member@example.test', requestId: 'invitation-request-3' }), error => error.status === 409);
  assert.equal((await f.api('/api/team-invitations')).body.invitations[0].delivery, 'uncertain');
}, { mailTransport: async () => { throw new Error('private SMTP credential'); } }));

test('missing sender configuration blocks public registration and offers honest invite links', async () => fixture(async f => {
  await assert.rejects(f.api('/api/auth/register', { name: 'New', email: 'new@example.test' }), error => error.status === 503);
  await f.finish();
  const invitation = await f.api('/api/team-invitations', { email: 'member@example.test' });
  assert.equal(invitation.body.delivery, 'not-configured');
  assert.equal(invitation.body.copyAvailable, true);
}, { mailTransport: undefined }));

test('Google state, nonce and verified identity protect web sign-in and a replay is rejected', async () => {
  let nonce;
  await fixture(async f => {
    const started = await f.api('/api/auth/google/start', {});
    const url = new URL(started.body.url); nonce = url.searchParams.get('nonce');
    const browser = cookieRequest(started.headers['Set-Cookie']);
    const callback = '/api/auth/google/callback?state=' + url.searchParams.get('state') + '&code=test-code';
    await assert.rejects(f.api(callback, undefined, { headers: {} }), error => error.status === 400);
    const result = await f.api(callback, undefined, browser);
    assert.equal(result.status, 302); assert.equal(result.headers.Location, '/');
    const login = cookieRequest(result.headers['Set-Cookie'][0]);
    assert.equal(f.accounts.session(login).account.email, 'googleuser@gmail.com');
    assert.equal(f.accounts.session(login).onboarding.required, true);
    await assert.rejects(f.api(callback, undefined, browser), error => error.status === 400);
  }, {
    env: { ...env, SYLON_GOOGLE_CLIENT_ID: 'test-google-client', SYLON_GOOGLE_CLIENT_SECRET: 'test-only-secret' },
    fetchResponse: async (url, options) => { assert.equal(url, 'https://oauth2.googleapis.com/token'); assert.equal(options.redirect, 'error'); return Response.json({ id_token: 'verified-token' }); },
    verifyGoogleIdentity: async () => ({ sub: 'google-subject', aud: 'test-google-client', iss: 'https://accounts.google.com', email: 'googleuser@gmail.com', email_verified: true, name: 'Google user', exp: Date.now() / 1000 + 300, nonce })
  });
});

test('native Google handoff requires the private verifier and releases one session once', async () => {
  let nonce;
  await fixture(async f => {
    const verifier = 'A'.repeat(43), challenge = createHash('sha256').update(verifier).digest('base64url');
    const started = await f.api('/api/auth/desktop/start', { challenge });
    const flowId = started.body.flowId;
    assert.equal((await f.api('/api/auth/desktop/exchange', { flowId, verifier })).status, 202);
    await assert.rejects(f.api('/api/auth/desktop/exchange', { flowId, verifier: 'B'.repeat(43) }), error => error.status === 401);
    const google = await f.api('/api/auth/google/start?desktop=' + flowId);
    const url = new URL(google.headers.Location); nonce = url.searchParams.get('nonce');
    await f.api('/api/auth/google/callback?state=' + url.searchParams.get('state') + '&code=test-code', undefined, cookieRequest(google.headers['Set-Cookie']));
    const result = await f.api('/api/auth/desktop/exchange', { flowId, verifier });
    assert.equal(result.status, 200); assert.ok(result.headers['Set-Cookie'].includes('HttpOnly'));
    assert.equal(result.body.token, undefined);
    await assert.rejects(f.api('/api/auth/desktop/exchange', { flowId, verifier }), error => error.status === 401);
  }, {
    env: { ...env, SYLON_GOOGLE_CLIENT_ID: 'test-google-client', SYLON_GOOGLE_CLIENT_SECRET: 'test-only-secret' },
    fetchResponse: async () => Response.json({ id_token: 'verified-token' }),
    verifyGoogleIdentity: async () => ({ sub: 'native-subject', aud: 'test-google-client', iss: 'https://accounts.google.com', email: 'native@gmail.com', email_verified: true, exp: Date.now() / 1000 + 300, nonce })
  });
});

test('Gmail API verifies the exact sender over HTTPS before sending and caches no client secret in output', async () => {
  const calls = [];
  const mailer = createOnboardingMailer({ env: { SYLON_SMTP_USER: 'sylonsystems@gmail.com',
    SYLON_GMAIL_CLIENT_ID: 'sender-client', SYLON_GMAIL_CLIENT_SECRET: 'sender-private-secret', SYLON_GMAIL_REFRESH_TOKEN: 'sender-private-refresh' },
    fetchResponse: async (url, options) => {
      calls.push({ url, options }); assert.equal(options.redirect, 'error');
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'private-access-token', expires_in: 3600,
        scope: 'openid email https://www.googleapis.com/auth/gmail.send' });
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        assert.equal(options.headers.Authorization, 'Bearer private-access-token');
        return Response.json({ email: 'sylonsystems@gmail.com', email_verified: true });
      }
      assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
      const raw = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString('utf8');
      assert.match(raw, /From: Sylon Systems <sylonsystems@gmail.com>/);
      assert.match(raw, /To: <member@example.test>/);
      assert.ok(!raw.includes('sender-private-secret'));
      return Response.json({ id: 'google-message-id' });
    }
  });
  const sent = await mailer.send({ to: 'member@example.test', subject: 'Join Sylon', text: 'A private invitation.', id: 'test-request-1' });
  assert.deepEqual(sent, { id: 'google-message-id', accepted: true });
  assert.ok(!JSON.stringify(sent).includes('private'));
  await mailer.send({ to: 'member@example.test', subject: 'Join Sylon', text: 'Another invitation.', id: 'test-request-2' });
  assert.equal(calls.filter(row => row.url === 'https://oauth2.googleapis.com/token').length, 1);
});

test('Gmail API refuses a token for another sender and never calls the send endpoint', async () => {
  let sent = false;
  const mailer = createOnboardingMailer({ env: { SYLON_GMAIL_CLIENT_ID: 'client', SYLON_GMAIL_CLIENT_SECRET: 'private-secret', SYLON_GMAIL_REFRESH_TOKEN: 'private-refresh' },
    fetchResponse: async url => {
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'private-token', expires_in: 3600, scope: 'https://www.googleapis.com/auth/gmail.send' });
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ email: 'another@gmail.com', email_verified: true });
      sent = true; return Response.json({ id: 'must-not-send' });
    }
  });
  await assert.rejects(mailer.send({ to: 'member@example.test', subject: 'Join', text: 'Private link', id: 'test-identity' }), error => error.status === 503 && !error.message.includes('private-secret'));
  assert.equal(sent, false);
});

test('account and invite emails reject header/address-list expressions without sending', async () => fixture(async f => {
  await f.finish();
  for (const email of ['a,b@example.test', 'Name <a@example.test>', 'a@example.test\r\nBcc: other@example.test', 'a..b@example.test']) {
    await assert.rejects(f.api('/api/auth/register', { name: 'Invalid', email }), error => error.status === 400);
    await assert.rejects(f.api('/api/team-invitations', { email }), error => error.status === 400);
  }
  assert.equal(f.delivered.length, 0);
}));

test('Google subject retains account ownership after an email change without merging another account', async () => fixture(async f => {
  const first = await f.accounts.verifiedAccount({ email: 'first@gmail.com', name: 'Google owner', googleSubject: 'stable-google-subject' });
  const changed = await f.accounts.verifiedAccount({ email: 'changed@gmail.com', name: 'Google owner', googleSubject: 'stable-google-subject' });
  assert.equal(changed.info.account.id, first.info.account.id);
  assert.equal(changed.info.workspace.id, first.info.workspace.id);
  assert.equal(changed.info.account.email, 'changed@gmail.com');
  await assert.rejects(f.accounts.verifiedAccount({ email: 'owner@example.test', name: 'Conflict', googleSubject: 'stable-google-subject' }), error => error.status === 403);
}));

test('uncertain registration email requires explicit resend while normal retry stays idempotent', async () => {
  let attempts = 0;
  await fixture(async f => {
    const data = { name: 'New owner', email: 'new@example.test', requestId: 'uncertain-registration-1' };
    await assert.rejects(f.api('/api/auth/register', data), error => error.status === 503);
    await assert.rejects(f.api('/api/auth/register', data), error => error.status === 409);
    assert.equal(attempts, 1);
    assert.equal((await f.api('/api/auth/register', { ...data, resend: true })).status, 202);
    assert.equal((await f.api('/api/auth/register', data)).status, 202);
    assert.equal(attempts, 2);
  }, { mailTransport: async () => { attempts++; if (attempts === 1) throw new Error('Lost acknowledgement'); return { accepted: true, id: 'recovered' }; } });
});
