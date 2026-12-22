import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { openChrome } from '../scripts/headless-chrome.mjs';

const publicFiles = new URL('../public/', import.meta.url);

test('the role goes back to Agent after each invitation', { timeout: 60000 }, async t => {
  let chrome;
  try { chrome = await openChrome(); }
  catch (error) { if (!/was not found/.test(error.message)) throw error; return t.skip('Google Chrome is not installed.'); }
  const server = createServer(async (request, response) => {
    if (request.url === '/') { response.writeHead(200, { 'Content-Type': 'text/html' }); return response.end('<!doctype html><script src="/design/sylon.js"></script><div id="host"></div>'); }
    try {
      const body = await readFile(new URL('.' + request.url, publicFiles));
      response.writeHead(200, { 'Content-Type': request.url.endsWith('.js') ? 'text/javascript' : 'text/css' }); response.end(body);
    } catch { response.writeHead(404); response.end(); }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const page = await chrome.page({ width: 900, height: 700 });
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    const sent = await page.evaluate(`(async () => {
      const { renderInvitationForm } = await import('/onboarding.js');
      const host = document.getElementById('host'), sent = [];
      renderInvitationForm(host, async (path, options) => {
        if (options?.method === 'POST') { sent.push(options.data.role); return { delivery: 'sent' }; }
        return { mail: { configured: true }, invitations: [] };
      }, 'principal');
      const form = host.querySelector('form'), role = form.elements.role, button = form.querySelector('[type=submit]');
      const shown = [role.value];
      for (const chosen of ['team-leader', null]) {
        form.elements.email.value = 'invited@example.test';
        if (chosen) role.value = chosen;
        form.requestSubmit();
        while (form.elements.email.value || button.getAttribute('aria-busy') === 'true' || button.disabled) await new Promise(resolve => setTimeout(resolve, 20));
        shown.push(role.value);
      }
      return { sent, shown };
    })()`);
    assert.deepEqual(sent, { sent: ['team-leader', 'agent'], shown: ['agent', 'agent', 'agent'] });
  } finally { await chrome.close(); server.close(); }
});
