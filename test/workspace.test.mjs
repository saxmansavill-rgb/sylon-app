import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

async function launch(directory) {
  const server = spawn(process.execPath, ['src/server.mjs'], {
    env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const output = createInterface({ input: server.stdout });
  const address = await Promise.race([
    once(output, 'line').then(([line]) => line.split(' · ')[1]),
    once(server, 'exit').then(([code]) => { throw new Error('Server exited before startup: ' + code); })
  ]);
  return {
    request: (path, method = 'GET', body, headers = {}) => fetch(address + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: JSON.stringify(body)
    }),
    async stop() {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
  };
}

test('records validate and survive restart, and Sylon uses saved context', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-v1-'));
  let server;
  try {
    server = await launch(directory);
    const home = await server.request('/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Sylon assistant/);
    assert.equal((await server.request('/assets/sylon-white.png')).status, 200);

    const listing = { title: '7 Sample Close', area: 'Cape Town', status: 'Active', price: 2250000 };
    const [created, second] = await Promise.all([
      server.request('/api/listings', 'POST', listing),
      server.request('/api/listings', 'POST', { ...listing, title: '8 Sample Close' })
    ]);
    assert.equal(created.status, 201);
    assert.equal(second.status, 201);
    const workspace = await (await server.request('/api/workspace')).json();
    const property = workspace.listings.find(row => row.title === listing.title);
    assert.ok(property);
    assert.ok(workspace.listings.some(row => row.title === '8 Sample Close'));

    const conversation = {
      contact: 'Demo Tester', channel: 'Phone', listingId: property.id,
      notes: 'Requested a floor plan.', nextAction: 'Send the floor plan', followUp: '2026-11-11'
    };
    const invalidDate = await server.request('/api/conversations', 'POST', { ...conversation, followUp: '2026-02-30' });
    assert.equal(invalidDate.status, 400);
    const foreignOrigin = await server.request('/api/conversations', 'POST', conversation, { Origin: 'https://example.org' });
    assert.equal(foreignOrigin.status, 403);
    const logged = await server.request('/api/conversations', 'POST', conversation);
    assert.equal(logged.status, 201);
    const saved = (await logged.json()).conversations[0];

    const updated = await server.request('/api/conversations/' + saved.id, 'PUT', { ...conversation, nextAction: 'Confirm Thursday viewing' });
    assert.equal(updated.status, 200);
    const sold = await server.request('/api/listings/' + property.id, 'PUT', { ...listing, status: 'Sold' });
    assert.equal(sold.status, 200);
    await server.stop();
    server = undefined;
    server = await launch(directory);

    const restored = await (await server.request('/api/workspace')).json();
    assert.equal(restored.listings.find(row => row.id === property.id).status, 'Sold');
    assert.equal(restored.conversations.find(row => row.id === saved.id).listingId, property.id);
    const response = await server.request('/api/assistant', 'POST', { question: 'Draft a reply for Demo Tester' });
    assert.equal(response.status, 200);
    const { mode, answer } = await response.json();
    assert.equal(mode, 'demo');
    assert.match(answer, /7 Sample Close/);
    assert.match(answer, /Confirm Thursday viewing/);
  } finally {
    if (server) await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
