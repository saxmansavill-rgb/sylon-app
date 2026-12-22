import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAccounts, passwordQueueLimit } from '../src/accounts.mjs';

test('a morning rush of sign-ins waits its turn, and only an overflow is turned away', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-queue-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const accounts = await openAccounts(directory, { adminToken: 'x'.repeat(40), secure: false });
  const password = 'a long test-only password';
  await accounts.bootstrap({ email: 'principal@example.test', name: 'Invented Principal', password, agencyName: 'Invented Realty' });
  const results = await Promise.allSettled(Array.from({ length: passwordQueueLimit + 2 },
    (_, index) => accounts.signIn({ email: 'person' + index + '@example.test', password })));
  const statuses = results.map(row => row.reason.status);
  assert.equal(statuses.filter(status => status === 401).length, passwordQueueLimit, 'every waiting sign-in was checked');
  assert.equal(statuses.filter(status => status === 429).length, 2);
  assert.equal((await accounts.signIn({ email: 'principal@example.test', password })).info.account.email, 'principal@example.test');
});
