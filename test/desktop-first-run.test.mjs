import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chosenConnection, launchChoice, onlinePartitionName, serviceOriginOf } from '../desktop/first-run.mjs';
import { readConnection, saveConnection } from '../desktop/connection.mjs';

const service = 'https://service.example.com';
const inFolder = async work => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-first-run-'));
  try { await work(directory); } finally { await rm(directory, { recursive: true, force: true }); }
};

test('a first launch asks until a choice is saved', () => inFolder(async directory => {
  assert.equal(await launchChoice(directory, service), 'choose');
  assert.equal(await launchChoice(directory, null), 'choose');
  assert.equal(await launchChoice(directory, service), 'choose', 'closing the screen saves nothing, so it asks again');
  await saveConnection(directory, chosenConnection({ mode: 'local' }, service));
  assert.equal(await launchChoice(directory, service), 'saved');
  assert.deepEqual(await readConnection(directory), { mode: 'local' });
}));

test('an existing local workspace or an earlier online sign-in is never asked', () => inFolder(async directory => {
  await mkdir(join(directory, 'Partitions', onlinePartitionName(service)), { recursive: true });
  assert.equal(await launchChoice(directory, service), 'service');
  assert.equal(await launchChoice(directory, null), 'choose');
  await mkdir(join(directory, 'workspace'));
  await writeFile(join(directory, 'workspace', 'workspace.json'), '{"listings":[]}');
  assert.equal(await launchChoice(directory, service), 'saved', 'local records come first');
}));

test('switching between the two choices leaves local records untouched', () => inFolder(async directory => {
  await mkdir(join(directory, 'workspace'));
  const records = join(directory, 'workspace', 'workspace.json');
  await writeFile(records, '{"listings":[{"id":"fictional"}]}');
  for (const mode of ['agency', 'local', 'agency']) await saveConnection(directory, chosenConnection({ mode }, service));
  assert.equal(await readFile(records, 'utf8'), '{"listings":[{"id":"fictional"}]}');
  assert.deepEqual(await readConnection(directory), { mode: 'online', origin: service });
}));

test('My agency needs the build\'s service address, read only from package.json', () => inFolder(async directory => {
  assert.equal(await serviceOriginOf(directory), null);
  const write = value => writeFile(join(directory, 'package.json'), JSON.stringify({ sylonServiceOrigin: value }));
  await write(service + '/');
  assert.equal(await serviceOriginOf(directory), service);
  for (const bad of ['http://service.example.com', 'postgresql://name:secret@db.example.com', '']) {
    await write(bad);
    assert.equal(await serviceOriginOf(directory), null);
  }
  assert.throws(() => chosenConnection({ mode: 'agency' }, null), /no online service/);
  assert.deepEqual(chosenConnection({ mode: 'online', origin: service }, null), { mode: 'online', origin: service });
}));
