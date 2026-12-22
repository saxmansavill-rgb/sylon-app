import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { openAccounts } from '../src/accounts.mjs';
import { openOnboarding } from '../src/onboarding.mjs';
import { createOnboardingMailer } from '../src/onboarding-mail.mjs';
import { mailProblem } from '../src/mail-problems.mjs';
import { openJsonStore } from '../src/store.mjs';
import { secretBox } from '../src/onboarding-secrets.mjs';
import { readStored, readStoredText } from './stored-state.mjs';
import { googleDesktopSignIn } from '../desktop/google-login.mjs';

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
    const connected = new Set();
    const settings = { directory, accounts, origin: new URL('https://sylon.example.test'), env: { ...env, ...options.env },
      verifyDatabase: async id => { connected.add(id); }, rollbackDatabase: async id => { connected.delete(id); },
      mailTransport: async message => { delivered.push(message); return { accepted: true, id: 'test-mail' }; }, ...options };
    let onboarding = await openOnboarding(settings);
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
      await api('/api/onboarding/team', { name: 'The shared team' });
    };
    await run({ directory, accounts, owner, request, delivered, connected, onboarding, api, settings, finish, reload: async () => { onboarding = await openOnboarding(settings); } });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('owner onboarding verifies dependencies, saves encrypted connections and resumes across restart', async () => fixture(async f => {
  assert.equal((await f.api('/api/onboarding')).body.step, 'database');
  await assert.rejects(f.api('/api/onboarding/team', { name: 'Too early' }), error => error.status === 409);
  await f.api('/api/onboarding/database', { connectionString: database });
  const raw = await readStoredText(f.directory, 'onboarding');
  assert.ok(!raw.includes(database)); assert.ok(!raw.includes('test-private-password'));
  assert.equal(f.onboarding.databaseForWorkspace(f.owner.info.workspace.id).connectionString, database);
  assert.equal((await f.api('/api/onboarding')).body.step, 'team');
  assert.deepEqual((await f.api('/api/onboarding')).body.ai, { optional: true, choices: ['none', 'local', 'key'] });
  // API keys are set in Configure your AI (/api/assistant/hosted-connection), not during onboarding.
  await assert.rejects(f.api('/api/onboarding/ai', { action: 'connect', apiKey: 'not-an-onboarding-route' }), { code: 'ERR_ASSERTION' });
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
  assert.ok(token); assert.ok(!(await readStoredText(f.directory, 'onboarding')).includes(token));
  await assert.rejects(f.accounts.signIn({ email: 'new@example.test', password }), error => error.status === 401);
  const accepted = await f.api('/api/auth/verify-email', { token, password });
  assert.equal(accepted.body.account.email, 'new@example.test');
  assert.equal(accepted.body.onboarding.required, true);
  assert.ok(accepted.headers['Set-Cookie'].includes('HttpOnly'));
  await assert.rejects(f.api('/api/auth/verify-email', { token, password }), error => error.status === 400);
  assert.ok(!(await readStoredText(f.directory, 'accounts')).includes(password));
}));

test('team invitations send stable links once, join the right team and skip owner setup', async () => fixture(async f => {
  await f.finish();
  const created = await f.api('/api/team-invitations', { email: 'member@example.test', role: 'agent', requestId: 'invitation-request-1' });
  const again = await f.api('/api/team-invitations', { email: 'member@example.test', role: 'agent', requestId: 'invitation-request-1' });
  assert.equal(created.body.id, again.body.id); assert.equal(f.delivered.length, 1);
  assert.ok(f.delivered[0].text.includes('https://downloads.example.test/Sylon.dmg'));
  assert.ok(f.delivered[0].text.includes('https://downloads.example.test/Sylon.exe'));
  const token = fragmentValue(f.delivered[0], 'invite');
  assert.equal(f.accounts.inviteInfo(token).emailProof, true);
  assert.equal(f.accounts.list().some(row => row.email === 'member@example.test'), false);
  await f.api('/api/auth/register', { email: 'member@example.test', name: 'Member', inviteToken: token, requestId: 'member-registration-1' });
  const proof = fragmentValue(f.delivered.at(-1), 'verify');
  assert.ok(proof);
  const verified = await f.api('/api/auth/verify-email', { token: proof, password, inviteToken: 'B'.repeat(43) });
  const accepted = { info: verified.body, token: verified.headers['Set-Cookie'].match(/^sylon_session=([^;]+)/)[1] };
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
  await f.accounts.updateAgency(f.request, { action: 'remove-member', id: accepted.info.account.id });
  await assert.rejects(f.accounts.signIn({ email: 'member@example.test', password }),
    error => error.status === 403 && /invite you again/.test(error.message));
}));

test('wrong recipients cannot redeem invites and revocation immediately invalidates copied links', async () => fixture(async f => {
  await f.finish();
  const invitation = await f.api('/api/team-invitations', { email: 'intended@example.test', requestId: 'invitation-request-2' });
  const copied = await f.api('/api/team-invitations/copy', { id: invitation.body.id });
  const token = new URLSearchParams(new URL(copied.body.url).hash.slice(1)).get('invite');
  await assert.rejects(f.accounts.join(f.request, token), error => error.status === 400);
  assert.equal(f.accounts.inviteInfo(token).emailProof, false, 'a copied link no longer proves the inbox');
  await assert.rejects(f.accounts.accept({ token, name: 'Recipient', password }), error => error.status === 403 && /verify your email/.test(error.message));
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

test('an invitation that could not be confirmed tells the inviter to ask the invited person, and keeps the link', async () => fixture(async f => {
  await f.finish();
  const invitation = { email: 'member@example.test', requestId: 'invitation-request-4' };
  await assert.rejects(f.api('/api/team-invitations', invitation), { status: 503, message: /Ask them to check their inbox and spam folder/ });
  await assert.rejects(f.api('/api/team-invitations', invitation), { status: 409, message: /Ask them to check their inbox and spam folder/ });
  const [row] = (await f.api('/api/team-invitations')).body.invitations;
  assert.ok((await f.api('/api/team-invitations/copy', { id: row.id })).body.url);
}, { mailTransport: async () => { throw new Error('private SMTP credential'); } }));

test('an email refused for the daily limit says so, and may simply be sent again', async () => {
  let attempts = 0;
  await fixture(async f => {
    const data = { name: 'New owner', email: 'new@example.test', requestId: 'limited-registration-1' };
    await assert.rejects(f.api('/api/auth/register', data), { status: 503, message: /daily sending limit/ });
    assert.equal((await f.api('/api/auth/register', data)).status, 202, 'nothing left, so no Resend and no inbox check is needed');
    assert.equal(attempts, 2);
  }, { mailTransport: async () => { if (!attempts++) throw mailProblem('limit'); return { accepted: true, id: 'later' }; } });
});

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

test('native Google requires the same-device proof and private verifier, then releases one session once', async () => {
  let nonce;
  await fixture(async f => {
    const verifier = 'A'.repeat(43), challenge = createHash('sha256').update(verifier).digest('base64url');
    await assert.rejects(f.api('/api/auth/desktop/start', { challenge, returnPort: '1234' }), error => error.status === 400);
    await assert.rejects(f.api('/api/auth/desktop/start', { challenge, returnPort: 65536 }), error => error.status === 400);
    const started = await f.api('/api/auth/desktop/start', { challenge, returnPort: 43210 });
    const flowId = started.body.flowId;
    assert.equal((await f.api('/api/auth/desktop/exchange', { flowId, verifier })).status, 202);
    await assert.rejects(f.api('/api/auth/desktop/exchange', { flowId, verifier: 'B'.repeat(43) }), error => error.status === 401);
    const google = await f.api('/api/auth/google/start?desktop=' + flowId);
    const url = new URL(google.headers.Location); nonce = url.searchParams.get('nonce');
    const callback = await f.api('/api/auth/google/callback?state=' + url.searchParams.get('state') + '&code=test-code', undefined, cookieRequest(google.headers['Set-Cookie']));
    const returned = new URL(callback.headers.Location);
    assert.equal(returned.origin, 'http://127.0.0.1:43210'); assert.equal(returned.pathname, '/sylon-google-callback');
    assert.equal(returned.searchParams.get('flowId'), flowId);
    assert.ok(!callback.headers['Set-Cookie'].some(value => value.startsWith('sylon_session=')));
    const localProof = returned.searchParams.get('localProof');
    assert.equal(localProof.length, 43);
    assert.ok(!(await readStoredText(f.directory, 'onboarding')).includes(localProof));
    // A forwarded URL completes in the victim browser, while the initiator lacks this loopback proof.
    await assert.rejects(f.api('/api/auth/desktop/exchange', { flowId, verifier }), error => error.status === 401);
    await assert.rejects(f.api('/api/auth/desktop/exchange', { flowId, verifier, localProof: 'B'.repeat(43) }), error => error.status === 401);
    await assert.rejects(f.api('/api/auth/desktop/exchange', { flowId, verifier: 'B'.repeat(43), localProof }), error => error.status === 401);
    const result = await f.api('/api/auth/desktop/exchange', { flowId, verifier, localProof });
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
      assert.match(raw, /To: (?:<)?member@example.test(?:>)?/);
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

test('invitations with identical client IDs stay isolated, including persisted legacy duplicates', async () => fixture(async f => {
  await f.finish();
  const originalTeam = f.owner.info.workspace.id;
  const fresh = () => cookieRequest(f.accounts.sessionCookie(f.owner.token));
  const first = await f.api('/api/team-invitations', { email: 'first@example.test', requestId: 'same-client-request-id' });
  await f.accounts.createAgency(fresh(), { name: 'Second team' });
  const secondActor = fresh();
  const secondTeam = f.accounts.session(secondActor).workspace.id;
  await f.api('/api/onboarding/database', { connectionString: database }, secondActor);
  await f.api('/api/onboarding/team', { name: 'Second team' }, secondActor);
  const second = await f.api('/api/team-invitations', { email: 'second@example.test', requestId: 'same-client-request-id' }, secondActor);
  assert.notEqual(first.body.id, second.body.id);
  assert.deepEqual(f.delivered.map(row => row.to), ['first@example.test', 'second@example.test']);
  assert.notEqual(f.delivered[0].id, f.delivered[1].id);
  const separate = await f.accounts.signIn({ email: 'owner@example.test', password });
  const firstActor = cookieRequest(f.accounts.sessionCookie(separate.token));
  await f.accounts.switchWorkspace(firstActor, originalTeam);
  const box = secretBox(env.SYLON_SECRET_KEY);
  const registry = await openJsonStore(f.directory, 'onboarding', () => ({}));
  const legacyId = 'old-shared-client-id';
  await registry.update(state => {
    for (const row of state.outbox) {
      const raw = box.open(row.secret, 'invite/' + row.id);
      row.id = legacyId; delete row.requestId;
      row.secret = box.seal(raw, 'invite/' + row.id);
      row.delivery = 'ready'; delete row.sentAt; row.attempts = 0;
    }
  });
  await f.reload();
  // Locks, provider keys and every bookkeeping lookup must include the team for old rows too.
  const deliveries = await Promise.all([
    f.api('/api/team-invitations/resend', { id: legacyId }, firstActor),
    f.api('/api/team-invitations/resend', { id: legacyId }, secondActor)
  ]);
  assert.deepEqual(deliveries.map(row => row.body.email), ['first@example.test', 'second@example.test']);
  assert.notEqual(f.delivered.at(-1).id, f.delivered.at(-2).id);
  await f.api('/api/team-invitations/revoke', { id: legacyId }, secondActor);
  assert.equal((await f.api('/api/team-invitations', undefined, firstActor)).body.invitations[0].delivery, 'sent');
  assert.equal((await f.api('/api/team-invitations', undefined, secondActor)).body.invitations[0].delivery, 'revoked');
  const copied = await f.api('/api/team-invitations/copy', { id: legacyId }, firstActor);
  const token = new URLSearchParams(new URL(copied.body.url).hash.slice(1)).get('invite');
  assert.equal(f.accounts.inviteInfo(token).workspaceId, originalTeam);
  assert.notEqual(originalTeam, secondTeam);
}));

test('managed migration rejects invitation-only identities and independent Google proof clears planted passwords and sessions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-identity-migration-'));
  try {
    const settings = { adminToken: 'test-only-operator-token-at-least-32-characters', secure: true };
    const old = await openAccounts(directory, settings);
    const owner = await old.bootstrap({ email: 'owner@example.test', name: 'Owner', agencyName: 'Legacy team', password });
    const ownerRequest = cookieRequest(old.sessionCookie(owner.token));
    const invite = await old.inviteAgency(ownerRequest, { email: 'victim@gmail.com' });
    const planted = await old.accept({ token: invite.token, name: 'Unproved', password });
    const registry = await openJsonStore(directory, 'accounts', () => ({}));
    await registry.update(state => { state.accounts.find(row => row.id === planted.info.account.id).managedOnboarding = true; });
    const accounts = await openAccounts(directory, { ...settings, onboardingEnabled: true });
    const plantedRequest = cookieRequest(accounts.sessionCookie(planted.token));
    assert.equal(accounts.session(plantedRequest), null);
    await assert.rejects(accounts.signIn({ email: 'victim@gmail.com', password }), error => error.status === 401);
    const verified = await accounts.verifiedAccount({ email: 'victim@gmail.com', name: 'Verified owner', googleSubject: 'real-google-victim' });
    assert.equal(verified.info.account.id, planted.info.account.id);
    await assert.rejects(accounts.signIn({ email: 'victim@gmail.com', password }), error => error.status === 401);
    assert.equal(accounts.session(plantedRequest), null);
    const saved = await readStored(directory, 'accounts');
    const account = saved.accounts.find(row => row.id === planted.info.account.id);
    assert.equal(account.identityProof, 'google'); assert.equal(account.passwordHash, undefined); assert.equal(account.salt, undefined);
    assert.equal(saved.sessions.some(row => row.hash === createHash('sha256').update(planted.token).digest('hex')), false);
    // Linking Google to a genuinely mailbox-verified identity keeps the legitimate password.
    await accounts.verifiedAccount({ email: 'mailbox@gmail.com', name: 'Mailbox owner', password });
    await accounts.verifiedAccount({ email: 'mailbox@gmail.com', name: 'Mailbox owner', googleSubject: 'mailbox-google-owner' });
    assert.equal((await accounts.signIn({ email: 'mailbox@gmail.com', password })).info.account.email, 'mailbox@gmail.com');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a verification link cannot substitute invitation context or join a different recipient', async () => fixture(async f => {
  await f.finish();
  const invite = await f.api('/api/team-invitations', { email: 'member@example.test', requestId: 'proof-membership-request' });
  const token = fragmentValue(f.delivered[0], 'invite');
  await assert.rejects(f.api('/api/auth/register', { name: 'Wrong', email: 'other@example.test', inviteToken: token }), error => error.status === 400);
  await f.api('/api/auth/register', { name: 'Unrelated owner', email: 'other@example.test', requestId: 'unrelated-registration' });
  const proof = fragmentValue(f.delivered.at(-1), 'verify');
  const result = await f.api('/api/auth/verify-email', { token: proof, password, inviteToken: token });
  assert.notEqual(result.body.workspace.id, f.owner.info.workspace.id);
  assert.equal(result.body.onboarding.required, true);
  assert.equal(f.accounts.inviteInfo(token).email, 'member@example.test');
  assert.ok(invite.body.id);
}));

test('stale wizard headers and a team switch during DB verification cannot save a connection', async () => {
  let started, release, checks = 0, rollback;
  const ready = new Promise(resolve => { started = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  await fixture(async f => {
    const oldTeam = f.owner.info.workspace.id;
    const oldActor = cookieRequest(f.accounts.sessionCookie(f.owner.token));
    const pending = f.api('/api/onboarding/database', { connectionString: database }, oldActor);
    await ready;
    await f.accounts.createAgency(cookieRequest(f.accounts.sessionCookie(f.owner.token)), { name: 'New team' });
    release();
    await assert.rejects(pending, error => error.status === 401);
    assert.equal(rollback, oldTeam);
    assert.equal(f.onboarding.databaseForWorkspace(oldTeam), null);
    const current = f.accounts.session(cookieRequest(f.accounts.sessionCookie(f.owner.token)));
    assert.equal(f.onboarding.databaseForWorkspace(current.workspace.id), null);
    await assert.rejects(f.api('/api/onboarding/database', { connectionString: database }, oldActor), error => error.status === 401);
    assert.equal(checks, 1);
  }, { verifyDatabase: async () => { checks++; started(); await waiting; }, rollbackDatabase: async id => { rollback = id; } });
});

test('finishing setup rechecks the original team inside the accounts commit', async () => fixture(async f => {
  await f.api('/api/onboarding/database', { connectionString: database });
  const oldTeam = f.owner.info.workspace.id;
  const finishSetup = f.accounts.finishSetup.bind(f.accounts);
  f.accounts.finishSetup = async (request, name, expectedWorkspace) => {
    assert.equal(expectedWorkspace, oldTeam);
    await f.accounts.createAgency(cookieRequest(f.accounts.sessionCookie(f.owner.token)), { name: 'Another pending team' });
    return finishSetup(request, name, expectedWorkspace);
  };
  await assert.rejects(f.api('/api/onboarding/team', { name: 'Must not rename the new team' }), error => error.status === 401);
  const state = await readStored(f.directory, 'accounts');
  assert.equal(state.agencies.find(row => row.id === oldTeam).setupPending, true);
  assert.ok(state.agencies.every(row => row.name !== 'Must not rename the new team' && row.setupPending));
}));

test('native listener and server exchange the same-device proof end to end without exposing secrets to the renderer', async () => {
  let nonce;
  await fixture(async f => {
    let saved;
    const result = await googleDesktopSignIn({ origin: 'https://sylon.example.test',
      fetchResponse: async (address, options) => {
        const result = await f.api(new URL(address).pathname, JSON.parse(options.body), { headers: {} });
        return Response.json(result.body, { status: result.status, headers: result.headers });
      },
      openBrowser: async address => {
        const start = await f.api(new URL(address).pathname + new URL(address).search);
        const google = new URL(start.headers.Location); nonce = google.searchParams.get('nonce');
        const callback = await f.api('/api/auth/google/callback?state=' + google.searchParams.get('state') + '&code=test-code', undefined, cookieRequest(start.headers['Set-Cookie']));
        const returned = await fetch(callback.headers.Location, { redirect: 'error' });
        assert.equal(returned.status, 200); assert.match(await returned.text(), /Sign-in complete/);
      }, saveSession: async session => { saved = session; }
    });
    assert.deepEqual(result, { signedIn: true });
    assert.equal(saved.value.length, 43);
    assert.equal(f.accounts.session(cookieRequest(f.accounts.sessionCookie(saved.value))).account.email, 'nativeintegration@gmail.com');
    assert.ok(!JSON.stringify(result).includes(saved.value));
  }, {
    env: { ...env, SYLON_GOOGLE_CLIENT_ID: 'test-google-client', SYLON_GOOGLE_CLIENT_SECRET: 'test-only-secret' },
    fetchResponse: async () => Response.json({ id_token: 'verified-token' }),
    verifyGoogleIdentity: async () => ({ sub: 'native-integration-subject', aud: 'test-google-client', iss: 'https://accounts.google.com', email: 'nativeintegration@gmail.com', email_verified: true, exp: Date.now() / 1000 + 300, nonce })
  });
});

test('password reset proves the mailbox, replaces the password once and signs out other devices', async () => fixture(async f => {
  const unknown = await f.api('/api/auth/password-reset', { email: 'nobody@example.test', requestId: 'reset-request-unknown-1' });
  assert.equal(unknown.status, 202); assert.equal(f.delivered.length, 0);
  const requested = await f.api('/api/auth/password-reset', { email: 'owner@example.test', requestId: 'reset-request-owner-01' });
  assert.equal(requested.status, 202); assert.deepEqual(requested.body, unknown.body);
  assert.equal(f.delivered.length, 1); assert.equal(f.delivered[0].to, 'owner@example.test');
  const token = fragmentValue(f.delivered[0], 'reset');
  assert.ok(token); assert.ok(!(await readStoredText(f.directory, 'onboarding')).includes(token));
  await assert.rejects(f.api('/api/auth/verify-email', { token, password: 'a reset link is not a signup link' }), error => error.status === 400);
  await assert.rejects(f.api('/api/auth/password-reset/finish', { token, password: 'short' }), error => error.status === 400);
  const changed = await f.api('/api/auth/password-reset/finish', { token, password: 'a brand new test password' });
  assert.equal(changed.status, 200); assert.match(changed.headers['Set-Cookie'], /sylon/i);
  assert.equal(f.accounts.session(f.request), null);
  await assert.rejects(f.accounts.signIn({ email: 'owner@example.test', password }), error => error.status === 401);
  assert.equal((await f.accounts.signIn({ email: 'owner@example.test', password: 'a brand new test password' })).info.account.email, 'owner@example.test');
  await assert.rejects(f.api('/api/auth/password-reset/finish', { token, password: 'reuse must not work twice' }), error => error.status === 400);
}));

test('owner setup encodes a separately entered database password, stores only ciphertext and resumes without replacing its endpoint', async () => {
  let verified;
  const secret='fictional #?/@% database password';
  const template='postgresql://postgres.fictional:[YOUR-PASSWORD]@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
  await fixture(async f=>{
    const result=await f.api('/api/onboarding/database',{connectionString:template,databasePassword:secret});
    assert.equal(result.body.database.connected,true);
    assert.equal(decodeURIComponent(new URL(verified).password),secret);
    assert.equal(new URL(verified).hostname,'aws-0-eu-west-1.pooler.supabase.com');
    const raw=await readStoredText(f.directory,'onboarding');
    assert(!raw.includes(secret));assert(!raw.includes(template));assert(!JSON.stringify(result).includes(secret));
    await f.api('/api/onboarding/database',{connectionString:template,databasePassword:secret});
  },{verifyDatabase:async(_id,value)=>{verified=value;}});
});

test('a team owner connects WhatsApp Business with Meta-checked credentials stored encrypted', async () => {
  const reloads = [];
  const metaCalls = [];
  const fetchResponse = async (url, options) => {
    metaCalls.push({ url: String(url), auth: options?.headers?.Authorization });
    if (String(url).includes('graph.facebook.com')) {
      return options.headers.Authorization === 'Bearer EAAtestPermanentToken1234567890'
        ? new Response(JSON.stringify({ display_phone_number: '+27 82 000 0000', verified_name: 'Fictional Realty' }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token.' } }), { status: 401 });
    }
    throw new Error('unexpected request');
  };
  await fixture(async f => {
    await f.finish();
    const before = await f.api('/api/channels');
    assert.equal(before.body.whatsapp.saved, false);
    assert.match(before.body.whatsapp.webhookUrl, /^https:\/\/sylon\.example\.test\/webhooks\/whatsapp\//);
    await assert.rejects(f.api('/api/channels/whatsapp', { phoneNumberId: '+27820000000', accessToken: 'EAAtestPermanentToken1234567890', appSecret: 'a'.repeat(32) }), error => error.status === 400);
    await assert.rejects(f.api('/api/channels/whatsapp', { phoneNumberId: '1234567890', accessToken: 'EAAwrongTokenValue12345678901', appSecret: 'a'.repeat(32) }), error => error.status === 400 && /Invalid OAuth/.test(error.message));
    const saved = await f.api('/api/channels/whatsapp', { phoneNumberId: '1234567890', accessToken: 'EAAtestPermanentToken1234567890', appSecret: 'b'.repeat(32) });
    assert.equal(saved.body.whatsapp.saved, true);
    assert.equal(saved.body.whatsapp.displayNumber, '+27 82 000 0000');
    assert.match(saved.body.whatsapp.verifyToken, /^[A-Za-z0-9_-]{43}$/);
    const raw = await readStoredText(f.directory, 'onboarding');
    assert.ok(!raw.includes('EAAtestPermanentToken1234567890')); assert.ok(!raw.includes('b'.repeat(32)));
    const env = f.onboarding.whatsappForWorkspace(f.owner.info.workspace.id);
    assert.equal(env.WHATSAPP_PHONE_NUMBER_ID, '1234567890'); assert.equal(env.WHATSAPP_ACCESS_TOKEN, 'EAAtestPermanentToken1234567890');
    assert.equal(env.WHATSAPP_VERIFY_TOKEN, saved.body.whatsapp.verifyToken);
    assert.deepEqual(reloads.at(-1), [f.owner.info.workspace.id, env]);
    const updated = await f.api('/api/channels/whatsapp', { phoneNumberId: '1234567890' });
    assert.equal(updated.body.whatsapp.verifyToken, saved.body.whatsapp.verifyToken, 'blank secrets keep the saved ones and the webhook token');
    const removed = await f.api('/api/channels/whatsapp', { action: 'disconnect' });
    assert.equal(removed.body.whatsapp.saved, false); assert.equal(f.onboarding.whatsappForWorkspace(f.owner.info.workspace.id), null);
    assert.deepEqual(reloads.at(-1), [f.owner.info.workspace.id, {}]);
  }, { fetchResponse, reloadWhatsApp: async (id, env) => { reloads.push([id, env]); } });
});

test('email forwarding gives each team a private address and turns signed Resend webhooks into enquiries', async () => {
  const signingKey = Buffer.from('test-only-resend-signing-key');
  const inboundEnv = { SYLON_INBOUND_EMAIL_DOMAIN: 'in.sylon.example.test', SYLON_RESEND_WEBHOOK_SECRET: 'whsec_' + signingKey.toString('base64'), SYLON_RESEND_API_KEY: 're_test_only' };
  const received = [];
  const emails = {
    'email-0001': { from: 'client@example.test', headers: { from: '"Pat Client" <client@example.test>' }, subject: 'Viewing', text: 'Can I view it tomorrow?', html: null },
    'email-0002': { from: 'forwarding-noreply@google.com', headers: { from: 'forwarding-noreply@google.com' }, subject: '(#987654321) Gmail Forwarding Confirmation - Receive Mail from owner@example.test',
      text: 'Confirmation code: 987654321\nhttps://mail-settings.google.com/mail/vf-test' }
  };
  const fetchResponse = async (url, options) => {
    const match = String(url).match(/^https:\/\/api\.resend\.com\/emails\/receiving\/(.+)$/);
    assert.ok(match); assert.equal(options.headers.Authorization, 'Bearer re_test_only');
    return new Response(JSON.stringify(emails[match[1]]), { status: 200 });
  };
  await fixture(async f => {
    await f.finish();
    assert.deepEqual((await f.api('/api/channels')).body.email, { available: true, saved: false });
    const created = (await f.api('/api/channels/email', {})).body.email;
    assert.match(created.address, /^leads-[a-z0-9]{8,12}@in\.sylon\.example\.test$/);
    assert.equal((await f.api('/api/channels/email', {})).body.email.address, created.address, 'creating again keeps the address');
    const webhook = async (id, recipients, signature) => {
      const body = Buffer.from(JSON.stringify({ type: 'email.received', data: { email_id: id, created_at: new Date().toISOString(), from: 'x@example.test', to: ['agent@example.test'], received_for: recipients, subject: 's' } }));
      const stamp = String(Math.floor(Date.now() / 1000));
      const request = Readable.from([body]);
      request.headers = { 'svix-id': 'msg_' + id, 'svix-timestamp': stamp,
        'svix-signature': signature ?? 'v1,' + createHmac('sha256', signingKey).update('msg_' + id + '.' + stamp + '.').update(body).digest('base64') };
      const result = {};
      await f.onboarding.handle({ request, response: {}, method: 'POST', pathname: '/webhooks/email', searchParams: new URLSearchParams(), input: async () => ({}),
        reply(_response, status, value) { result.status = status; result.body = value; } });
      return result;
    };
    await assert.rejects(webhook('email-0001', [created.address], 'v1,forged'), error => error.status === 401);
    assert.deepEqual((await webhook('email-0001', ['leads-unknown@in.sylon.example.test'])).body, { ignored: true });
    assert.equal(received.length, 0);
    assert.equal((await webhook('email-0001', [created.address.toUpperCase()])).body.received, true);
    assert.equal(received.length, 1);
    assert.equal(received[0][0], f.owner.info.workspace.id);
    assert.equal(received[0][1].externalId, 'resend:email-0001');
    assert.deepEqual([received[0][1].lead.name, received[0][1].lead.email], ['Pat Client', 'client@example.test']);
    await webhook('email-0002', [created.address]);
    assert.equal(received.length, 1, 'a Gmail confirmation is not an enquiry');
    const status = (await f.api('/api/channels')).body.email;
    assert.equal(status.received, 1);
    assert.deepEqual([status.confirmation.code, status.confirmation.link, status.confirmation.account], ['987654321', 'https://mail-settings.google.com/mail/vf-test', 'owner@example.test']);
    const rotated = (await f.api('/api/channels/email', { action: 'rotate' })).body.email;
    assert.notEqual(rotated.address, created.address);
    assert.deepEqual((await webhook('email-0001', [created.address])).body, { ignored: true }, 'the old address stops working');
    assert.equal((await f.api('/api/channels/email', { action: 'disconnect' })).body.email.saved, false);
  }, { env: { ...env, ...inboundEnv }, fetchResponse, receiveEmail: async (id, data) => { received.push([id, data]); return { id: 'lead', duplicate: false }; } });
});

test('email forwarding stays off until the server has its inbound settings', async () => fixture(async f => {
  await f.finish();
  assert.deepEqual((await f.api('/api/channels')).body.email, { available: false });
  await assert.rejects(f.api('/api/channels/email', {}), error => error.status === 503);
}));

test('an emailed invite link verifies the invited inbox: the member chooses a password and joins directly', async () => fixture(async f => {
  await f.finish();
  await f.api('/api/team-invitations', { email: 'direct@example.test', role: 'agent', requestId: 'invitation-request-direct' });
  const token = fragmentValue(f.delivered.at(-1), 'invite');
  await assert.rejects(f.accounts.accept({ token, name: 'Direct', password: 'short' }), error => error.status === 400);
  const joined = await f.accounts.accept({ token, name: 'Direct Member', password });
  assert.equal(joined.info.workspace.id, f.owner.info.workspace.id);
  assert.equal(joined.info.workspace.role, 'agent');
  assert.equal((await f.accounts.signIn({ email: 'direct@example.test', password })).info.account.email, 'direct@example.test');
  await assert.rejects(f.accounts.accept({ token, name: 'Again', password }), error => error.status === 400);
}));

test('branch managers see, copy and resend invitations for their own branch only', async () => fixture(async f => {
  await f.finish();
  await f.accounts.updateAgency(f.request, { action: 'save-branch', name: 'South' });
  const [north, south] = f.accounts.agency(f.request).branches.map(row => row.id);
  const invite = (email, role, branchId, actor) => f.api('/api/team-invitations', { email, role, branchId, requestId: 'branch-invite-' + email.replace(/\W/g, '-') }, actor);
  await invite('bea@example.test', 'branch-manager', north);
  const joined = await f.accounts.accept({ token: fragmentValue(f.delivered.at(-1), 'invite'), name: 'Bea', password });
  const bea = cookieRequest(f.accounts.sessionCookie(joined.token));
  const southern = await invite('sue@example.test', 'agent', south);
  const northern = await invite('ned@example.test', 'agent', north, bea);
  const listed = async actor => (await f.api('/api/team-invitations', undefined, actor)).body.invitations.map(row => row.email).sort();
  assert.deepEqual(await listed(bea), ['bea@example.test', 'ned@example.test']);
  assert.deepEqual(await listed(), ['bea@example.test', 'ned@example.test', 'sue@example.test']);
  for (const action of ['copy', 'resend', 'revoke']) {
    await assert.rejects(f.api('/api/team-invitations/' + action, { id: southern.body.id }, bea), error => error.status === 404, action);
  }
  await assert.rejects(f.api('/api/team-invitations', { email: 'sue@example.test', role: 'agent', branchId: north, requestId: 'branch-invite-taken-over' }, bea), error => error.status === 409);
  await assert.rejects(f.api('/api/team-invitations', { email: 'spy@example.test', role: 'read-only', branchId: north }, bea), error => error.status === 403);
  assert.ok((await f.api('/api/team-invitations/copy', { id: northern.body.id }, bea)).body.url);
  // Rows saved before branches were recorded follow the live invitation.
  const registry = await openJsonStore(f.directory, 'onboarding', () => ({}));
  await registry.update(state => { for (const row of state.outbox) delete row.branchId; });
  await f.reload();
  assert.equal((await listed(bea)).includes('sue@example.test'), false);
  await assert.rejects(f.api('/api/team-invitations/copy', { id: southern.body.id }, bea), error => error.status === 404);
}));

test('someone removed or demoted keeps no invitation they could no longer send', async () => fixture(async f => {
  await f.finish();
  const invite = (email, role, actor) => f.api('/api/team-invitations', { email, role, requestId: 'sender-invite-' + email.replace(/\W/g, '-') }, actor);
  const link = () => fragmentValue(f.delivered.at(-1), 'invite');
  await invite('ada@example.test', 'admin');
  const joined = await f.accounts.accept({ token: link(), name: 'Ada', password });
  const id = joined.info.account.id, ada = cookieRequest(f.accounts.sessionCookie(joined.token));
  await invite('ada-manager@example.test', 'branch-manager', ada); const manager = link();
  await invite('ada-second@example.test', 'agent', ada); const second = link();
  await invite('kept@example.test', 'agent'); const kept = link();
  await f.accounts.updateAgency(f.request, { action: 'set-role', id, role: 'branch-manager' });
  assert.throws(() => f.accounts.inviteInfo(manager), error => error.status === 400);
  assert.equal(f.accounts.inviteInfo(second).email, 'ada-second@example.test');
  await f.accounts.updateAgency(f.request, { action: 'remove-member', id });
  await assert.rejects(f.accounts.accept({ token: second, name: 'Ada again', password }), error => error.status === 400);
  assert.equal(f.accounts.inviteInfo(kept).email, 'kept@example.test');
}));

test('open apps share one check of an unreachable database, and a failure is not retried at once', async () => {
  let reachable = true, checks = 0;
  await fixture(async f => {
    await f.finish();
    reachable = false; checks = 0;
    const answers = await Promise.all(Array.from({ length: 5 }, () => f.api('/api/onboarding/database')));
    for (const answer of answers) assert.equal(answer.body.unavailable, true);
    assert.equal((await f.api('/api/onboarding/database')).body.canFix, true);
    assert.equal(checks, 1);
  }, { testDatabase: async () => { checks += 1; if (!reachable) throw new Error('unreachable'); } });
});
