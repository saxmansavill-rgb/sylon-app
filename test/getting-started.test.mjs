import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

async function server(env, run) {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-started-'));
  const child = spawn(process.execPath, ['src/server.mjs'], { env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory, OPENAI_API_KEY: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line');
    await run(async (path, method = 'GET', body, headers = {}) => {
      const response = await fetch(line.split(' · ')[1] + '/api/' + path, { method,
        headers: body ? { 'Content-Type': 'application/json', ...headers } : headers, body: body && JSON.stringify(body) });
      assert.ok(response.ok, path + ' ' + response.status);
      return { body: await response.json(), headers: response.headers };
    });
  } finally {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
    await rm(directory, { recursive: true, force: true });
  }
}
const started = async (api, headers) => (await api('workspace', 'GET', undefined, headers)).body.started;

test('getting started ticks itself from the workspace’s own records', { timeout: 60000 }, () => {
  const key = 'a'.repeat(64);
  const headers = { 'x-sylon-desktop-key': key };
  return server({ SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: key }, async api => {
    assert.deepEqual(await started(api, headers), { listing: false, contact: false, enquiry: false, team: false });
    await api('leads', 'POST', { name: 'Fictional Buyer', phone: '082 555 0122', consent: true, externalId: 'start-1' }, headers);
    assert.deepEqual(await started(api, headers), { listing: false, contact: true, enquiry: true, team: false });
  });
});

test('inviting the team is done once a second person has joined', { timeout: 60000 }, () => {
  const operator = randomUUID() + randomUUID();
  return server({ SYLON_MODE: 'pilot', SYLON_PILOT_ADMIN_TOKEN: operator, SYLON_PILOT_WHATSAPP_FILE: '' }, async api => {
    const accept = async (token, name) => {
      const response = await api('session/accept-invite', 'POST', { name, token, password: 'Fictional fixture password' });
      return { Cookie: response.headers.get('set-cookie').split(';')[0], 'X-Sylon-Workspace': response.body.workspace.id };
    };
    const pat = await accept((await api('pilot/invites', 'POST', { email: 'pat@example.test' }, { Authorization: 'Bearer ' + operator })).body.token, 'Fictional Pat');
    await api('agency', 'POST', { action: 'create', name: 'Fictional Start Realty' }, pat);
    pat['X-Sylon-Workspace'] = (await api('session', 'GET', undefined, { Cookie: pat.Cookie })).body.workspace.id;
    assert.deepEqual(await started(api, pat), { listing: false, contact: false, enquiry: false, team: false });
    const branchId = (await api('agency', 'GET', undefined, pat)).body.agency.branches[0].id;
    const invite = (await api('agency/invites', 'POST', { email: 'amy@example.test', role: 'agent', branchId }, pat)).body.token;
    assert.equal((await started(api, pat)).team, false);
    await accept(invite, 'Fictional Amy');
    assert.equal((await started(api, pat)).team, true);
  });
});
