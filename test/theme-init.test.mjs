import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = await readFile(new URL('../public/theme-init.js', import.meta.url), 'utf8');

test('desktop launch first frame uses the saved theme or system preference before app initialisation', () => {
  for (const saved of ['light', 'dark', null, '']) {
    for (const light of [false, true]) {
      const root = { dataset: {} };
      let address;
      runInNewContext(script, {
        location: { protocol: 'sylon:', pathname: '/', search: '?launch', hash: '#overview' },
        document: { documentElement: root },
        localStorage: { getItem: () => saved },
        matchMedia: () => ({ matches: light }),
        history: { state: {}, replaceState: (_state, _title, value) => { address = value; } }
      });
      assert.equal(root.dataset.theme, saved === 'light' || (!saved && light) ? 'light' : 'dark');
      assert.equal(root.dataset.desktopLaunch, '');
      assert.equal(address, '/#overview');
    }
  }
  const root = { dataset: {} };
  runInNewContext(script, {
    location: { protocol: 'sylon:', pathname: '/', search: '', hash: '' },
    document: { documentElement: root },
    localStorage: { getItem: () => { throw new Error('Storage unavailable'); } },
    matchMedia: () => ({ matches: true })
  });
  assert.equal(root.dataset.theme, 'light');
  assert.equal(root.dataset.desktopLaunch, undefined, 'ordinary reloads do not replay the launch');
});
