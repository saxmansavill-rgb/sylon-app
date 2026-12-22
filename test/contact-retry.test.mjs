// A new contact saved twice because the first answer was lost is one contact.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

test('the same new contact save sent twice adds one contact, and different contacts both save', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-contact-retry-'));
  const server = spawn(process.execPath, ['src/server.mjs'], {
    env: { ...process.env, PORT: '0', SYLON_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [line] = await once(createInterface({ input: server.stdout }), 'line');
    const address = line.split(' · ')[1];
    const send = (data, key) => fetch(address + '/api/people', { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(data) });
    const person = { name: 'Fictional Buyer', phones: ['082 123 4567'] };
    const key = 'contact-save-key-0001';
    const [first, again] = await Promise.all([send(person, key), send(person, key)]);
    assert.deepEqual([first.status, again.status], [201, 201]);
    assert.equal((await first.json()).id, (await again.json()).id);
    assert.equal((await send(person, key).then(response => response.json())).contact.name, person.name);

    assert.equal((await send({ name: 'Another Person' }, key)).status, 409, 'a used key cannot save something else');
    assert.equal((await send({ name: 'Another Person' }, 'contact-save-key-0002')).status, 201);
    assert.equal((await send(person, 'contact-save-key-0003')).status, 201, 'a deliberate second contact still saves');
    assert.equal((await send({ name: 'No Key' })).status, 201, 'an older app without a key still saves');
    for (const bad of ['short', 'x'.repeat(101), 'has spaces in the identifier']) assert.equal((await send(person, bad)).status, 400, bad);

    const list = await (await fetch(address + '/api/people')).json();
    assert.deepEqual(list.items.map(row => row.name).filter(name => /Fictional Buyer|Another Person|No Key/.test(name)).sort(),
      ['Another Person', 'Fictional Buyer', 'Fictional Buyer', 'No Key']);
  } finally {
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
    await rm(directory, { recursive: true, force: true });
  }
});
