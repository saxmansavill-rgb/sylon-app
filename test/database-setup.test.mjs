import test from 'node:test';
import assert from 'node:assert/strict';
import { databaseTextProblem } from '../public/database-check.js';
import { databaseConnectionError, prepareTeamDatabaseURL } from '../src/postgres-storage.mjs';
import { readWorkspaceAsset } from '../src/workspace-assets.mjs';

const secret = 'never-display-this-private-value';
const template = 'postgresql://postgres.fictional:[YOUR-PASSWORD]@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
const full = template.replace('[YOUR-PASSWORD]', secret);

test('the pasted database text is checked before it is sent, one plain sentence each, never echoed', async () => {
  const cases = [
    ['psql "' + full + '"', /psql command/], ['DATABASE_URL="' + full + '"', /Delete DATABASE_URL=/], ['export DATABASE_URL=' + full, /Delete DATABASE_URL=/],
    ['https://fictional.supabase.co', /starts with postgresql/], ['postgresql://', /./],
    [full.replace('aws-0-eu-west-1.pooler.supabase.com', 'db.fictional.supabase.co'), /Direct connection/],
    [full.replace(':5432', ':6543'), /Transaction pooler/], [full.replace('aws-0-eu-west-1.pooler.supabase.com', 'db.example.com'), /Session pooler/],
    [template, /Database password box/], [full.replace(':' + secret, ''), /Database password box/]
  ];
  for (const [input, expected] of cases) {
    const problem = databaseTextProblem(input);
    assert.match(problem, expected, input);
    assert(!problem.includes(secret));
    assert.equal(problem.match(/[.!?](\s|$)/g).length, 1, problem);
  }
  assert.equal(databaseTextProblem(''), '');
  assert.equal(databaseTextProblem(full), '');
  // Spaces and quotation marks around the URI are removed for the owner, in the browser and on the server.
  for (const wrapped of ['"' + full + '"', "'" + full + "'", '  ' + full + ' ', ' “' + full + '” \n']) {
    assert.equal(databaseTextProblem(wrapped), '', wrapped);
    assert.equal(prepareTeamDatabaseURL(wrapped), full);
  }
  assert.equal(databaseTextProblem(template, secret), '');
  assert.equal(databaseTextProblem('postgresql://u:p@127.0.0.1:5432/test'), '', 'local test databases are left to the server');
  for (const asset of ['/database-check.js', '/database-reconnect.js']) assert(await readWorkspaceAsset(asset), 'the server serves ' + asset);
});

test('the server names a psql command and a settings line', () => {
  for (const [input, expected] of [['psql "' + full + '"', /psql command/], ['DATABASE_URL=' + full, /Leave out DATABASE_URL/]]) {
    assert.throws(() => prepareTeamDatabaseURL(input), error => error.status === 400 && expected.test(error.message) && !error.message.includes(secret));
  }
});

test('connection failures are told apart without passing on anything from the driver', () => {
  const of = (code, message = '') => Object.assign(new Error(message + ' postgres.fictional@private-host ' + secret), { code });
  const cases = [
    [of('28P01', 'password authentication failed for user'), 400, /password was not accepted/],
    [of('XX000', 'Tenant or user not found'), 400, /paused or deleted/],
    [of('XX000', '(ENOTFOUND) tenant/user postgres.fictional not found'), 400, /paused or deleted/],
    [of('XX000', 'Circuit breaker open: Too many authentication errors'), 503, /several wrong passwords/],
    [of('ENOTFOUND', 'getaddrinfo'), 400, /could not reach/],
    [of('ECONNREFUSED'), 400, /could not reach/],
    [of('ETIMEDOUT'), 503, /too long to answer/],
    [of(undefined, 'Connection terminated due to connection timeout'), 503, /too long to answer/],
    [of(undefined, 'timeout expired'), 503, /too long to answer/],
    [of('SELF_SIGNED_CERT_IN_CHAIN'), 400, /security certificate/],
    [of('53300'), 503, /too many open connections/],
    [of('42501'), 400, /cannot create the tables/],
    [of('25006', 'cannot execute INSERT in a read-only transaction'), 503, /not accepting changes/],
    [of('53100', 'could not extend file'), 503, /not accepting changes/],
    [of(undefined, 'Another Sylon server owns this database namespace.'), 409, /already using/]
  ];
  for (const [input, status, expected] of cases) {
    const problem = databaseConnectionError(input);
    assert.equal(problem.status, status, problem.message);
    assert.match(problem.message, expected);
    for (const private_ of [secret, 'private-host', 'postgres.fictional']) assert(!problem.message.includes(private_));
  }
  assert.equal(databaseConnectionError(new Error('something else')), null);
});
