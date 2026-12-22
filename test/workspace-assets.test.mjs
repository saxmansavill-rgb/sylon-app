import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { readWorkspaceAsset } from '../src/workspace-assets.mjs';

const file = name => readFile(new URL('../public/' + name, import.meta.url));

test('a browser gets a compressed copy once, and afterwards only hears that nothing changed', async () => {
  const original = await file('app.js');
  const plain = await readWorkspaceAsset('/app.js');
  assert.equal(plain.status, 200);
  assert(plain.body.equals(original));
  assert.equal(plain.headers['Content-Encoding'], undefined);
  const small = await readWorkspaceAsset('/app.js', { accepts: 'gzip, deflate, br' });
  assert.equal(small.headers['Content-Encoding'], 'gzip');
  assert(small.body.length < original.length / 2);
  assert(gunzipSync(small.body).equals(original));
  assert.equal(small.headers['Cache-Control'], 'no-cache', 'kept, but checked every time, so an update is seen at once');
  assert.notEqual(small.headers.ETag, plain.headers.ETag);
  for (const known of [small.headers.ETag, 'W/' + small.headers.ETag, '"other", ' + small.headers.ETag]) {
    const again = await readWorkspaceAsset('/app.js', { accepts: 'gzip', known });
    assert.equal(again.status, 304);
    assert.equal(again.body, undefined);
  }
  assert.equal((await readWorkspaceAsset('/app.js', { accepts: 'gzip', known: '"older"' })).status, 200);
});

test('fonts and pictures are already compressed', async () => {
  const font = await readWorkspaceAsset('/design/fonts/Geist-Variable.woff2', { accepts: 'gzip' });
  assert.equal(font.headers['Content-Encoding'], undefined);
  assert(font.body.equals(await file('design/fonts/Geist-Variable.woff2')));
});
