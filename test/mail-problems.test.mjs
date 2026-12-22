// Each way an account email can fail says what happened and what to do next, to the right person.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOnboardingMailer } from '../src/onboarding-mail.mjs';
import { mailProblem, notSent } from '../src/mail-problems.mjs';

// Gmail's error body, as developers.google.com/workspace/gmail/api/guides/handle-errors describes it.
const gmailError = (code, message, reason) => Response.json({ error: { code, message, errors: [{ domain: 'usageLimits', reason, message }] } }, { status: code });

async function failure({ token, send, identity = 'sylonsystems@gmail.com' }) {
  const mailer = createOnboardingMailer({ env: { SYLON_GMAIL_CLIENT_ID: 'client', SYLON_GMAIL_CLIENT_SECRET: 'private-secret', SYLON_GMAIL_REFRESH_TOKEN: 'private-refresh' },
    fetchResponse: async url => {
      if (url.endsWith('/token')) return token?.() ?? Response.json({ access_token: 'private-token', expires_in: 3600, scope: 'https://www.googleapis.com/auth/gmail.send' });
      if (url.endsWith('/userinfo')) return Response.json({ email: identity, email_verified: true });
      return send();
    } });
  return mailer.send({ to: 'member@example.test', subject: 'Join', text: 'Private link', id: 'problem-1' }).then(() => assert.fail('sent'), error => {
    assert.ok([503].includes(error.status));
    assert.ok(!/private/.test(error.message));
    return error;
  });
}

test('Gmail answers are told apart: the daily limit is not a broken connection', async () => {
  const cases = [
    ['limit', { send: () => gmailError(429, 'User-rate limit exceeded.  Retry after 2027-01-05T09:00:00Z (Mail sending)', 'rateLimitExceeded') }],
    ['limit', { send: () => gmailError(403, 'Daily Limit Exceeded', 'dailyLimitExceeded') }],
    ['busy', { send: () => gmailError(429, 'Too many concurrent requests for user', 'rateLimitExceeded') }],
    ['busy', { send: () => gmailError(403, 'User Rate Limit Exceeded', 'userRateLimitExceeded') }],
    ['reconnect', { send: () => gmailError(401, 'Invalid Credentials', 'authError') }],
    ['reconnect', { token: () => Response.json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, { status: 400 }) }],
    ['reconnect', { identity: 'another@gmail.com', send: () => assert.fail('sent from the wrong account') }],
    ['unavailable', { token: () => new Response('down', { status: 503 }) }],
    ['unavailable', { send: () => gmailError(400, 'Bad request', 'badRequest') }],
    ['unconfirmed', { send: () => gmailError(500, 'Backend Error', 'backendError') }],
    ['unconfirmed', { send: () => { throw new Error('connection reset'); } }],
    ['unconfirmed', { send: () => new Response('not json') }]
  ];
  for (const [kind, answers] of cases) assert.equal((await failure(answers)).mail, kind, kind + ' ' + String(answers.send ?? answers.token));
});

test('wording names the right inbox and only promises the link to the inviter', () => {
  for (const kind of ['unconfirmed', 'limit', 'busy', 'reconnect', 'unavailable']) {
    const invitation = mailProblem(kind).message, own = mailProblem(kind, 'own').message;
    assert.ok(!/your inbox|Check your email/i.test(invitation), invitation);
    assert.ok(!/Show invite link/.test(own), own);
    assert.equal(notSent(kind), kind !== 'unconfirmed');
  }
  assert.match(mailProblem('unconfirmed').message, /their inbox and spam folder.*Show invite link/);
  assert.match(mailProblem('unconfirmed', 'own').message, /your inbox and spam folder/i);
  assert.match(mailProblem('limit').message, /resets within a day.*Show invite link/);
  assert.doesNotMatch(mailProblem('limit').message, /reconnect/);
});
