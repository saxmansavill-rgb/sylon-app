// Retakes the app pictures on the website, with fictional data, in headless Chrome.
//   node scripts/website-shots.mjs                 from the app in this checkout
//   node scripts/website-shots.mjs --app <folder>  from another checkout of the app
//   node scripts/website-shots.mjs --only inbox,deals
// It starts its own app servers on spare ports with a temporary data folder, and deletes it afterwards.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome, sleep } from './headless-chrome.mjs';
import { buildWorkspace, houseSvg } from './website-data.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const option = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const app = resolve(option('--app') ?? root);
const only = option('--only')?.split(',');
const out = join(root, 'website/images/app');
const view = { width: 1440, height: 900, scale: 1.5 }; // 2160 x 1350, the size the page declares

const freePort = () => new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

async function startApp(data, desktop) {
  const port = await freePort();
  const key = randomBytes(32).toString('hex');
  const env = { PATH: process.env.PATH, HOME: data, TZ: 'Africa/Johannesburg', PORT: String(port), SYLON_DATA_DIR: data,
    ...(desktop ? { SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: key } : {
      // Placeholder values that only make the inbox show its WhatsApp chats. Nothing is ever sent.
      WHATSAPP_APP_SECRET: 'screenshots', WHATSAPP_VERIFY_TOKEN: 'screenshots', WHATSAPP_PHONE_NUMBER_ID: '100000000000001',
      WHATSAPP_ACCESS_TOKEN: 'screenshots', WHATSAPP_GRAPH_VERSION: 'v23.0' }) };
  const server = spawn(process.execPath, [join(app, 'src/server.mjs')], { cwd: app, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const origin = 'http://127.0.0.1:' + port;
  await new Promise((done, fail) => {
    server.stdout.once('data', done);
    server.once('exit', code => fail(new Error('The app server stopped with code ' + code + '.')));
  });
  return { origin, headers: desktop ? { 'x-sylon-desktop-key': key } : {}, stop: () => new Promise(done => { server.once('exit', done); server.kill(); }) };
}

// Draws the property pictures and saves them where the app keeps listing photos.
async function addPhotos(chrome, workspace, data) {
  await mkdir(join(data, 'photos'), { recursive: true });
  const page = await chrome.page({ width: 420, height: 340, scale: 1.5 });
  for (const [index, listing] of workspace.listings.entries()) {
    await page.goto('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(houseSvg(index)));
    const bytes = await page.shot({ format: 'webp', quality: 86 });
    const id = randomUUID();
    await writeFile(join(data, 'photos', id), bytes);
    listing.photo = { url: '/photos/' + id, contentType: 'image/webp', sizeBytes: bytes.length };
  }
  await page.close();
}

const until = async (page, expression, what) => {
  for (let tries = 0; tries < 150; tries++) {
    if (await page.evaluate(expression)) return;
    await sleep(100);
  }
  throw new Error('Timed out waiting for ' + what + '.');
};

async function open(chrome, server, hash) {
  const page = await chrome.page({ ...view, reducedMotion: true });
  await page.call('Network.enable');
  await page.call('Network.setExtraHTTPHeaders', { headers: server.headers });
  await page.call('Emulation.setTimezoneOverride', { timezoneId: 'Africa/Johannesburg' });
  await page.call('Emulation.setLocaleOverride', { locale: 'en-ZA' });
  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('sylon-theme','dark')" });
  await page.goto(server.origin + '/#' + hash);
  await until(page, "!document.getElementById('main').hidden && !/—/.test(document.getElementById('active-count').textContent)", 'the workspace');
  await sleep(900);
  // Close the first-run tour and go to the screen asked for.
  await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Skip tour' && b.offsetParent)?.click();
    if (location.hash !== '#${hash}') location.hash = '${hash}';`);
  await sleep(700);
  return page;
}

// Hides first-run prompts and other things that are only about this throwaway folder.
const tidy = `document.documentElement.dataset.theme='dark';
  document.querySelectorAll('[id*=onboarding], [id*=setup-card], .tour, .toast').forEach(e => e.hidden = true);
  document.activeElement?.blur(); window.scrollTo(0, 0);`;

const screens = {
  overview: { hash: 'overview' },
  leads: { hash: 'leads' },
  listings: { hash: 'listings' },
  inbox: { hash: 'inbox', live: true, prepare: async page => {
    await page.evaluate(`[...document.querySelectorAll('#inbox-list a')].find(e => e.textContent.includes('Aisha Davids')).click()`);
    await until(page, "document.getElementById('inbox-thread').textContent.includes('perfect')", 'the chat');
    await sleep(600);
    await page.evaluate("document.querySelectorAll('#inbox-thread *').forEach(e => { if (e.scrollHeight > e.clientHeight + 4) e.scrollTop = e.scrollHeight; })");
  } },
  deals: { hash: 'deals' },
  calendar: { hash: 'calendar' },
  assistant: { hash: 'assistant', prepare: async page => {
    await page.evaluate(`(() => { const form = document.querySelector('#assistant form, [data-view=assistant] form') ?? [...document.querySelectorAll('form')].find(f => f.querySelector('[placeholder^="Ask Sylon"]'));
      const box = form.querySelector('textarea, input'); box.value = 'What did Amara Jacobs ask, and when is her viewing?';
      box.dispatchEvent(new Event('input', { bubbles: true })); form.requestSubmit(); })()`);
    await until(page, "document.body.textContent.includes('Next step:')", 'the answer');
    await sleep(2500);
  } },
  reports: { hash: 'reports' }
};

const work = await mkdtemp(join(tmpdir(), 'sylon-website-'));
const chrome = await openChrome();
const servers = [];
try {
  await mkdir(out, { recursive: true });
  const names = Object.keys(screens).filter(name => !only || only.includes(name));
  // Two folders: the desktop app for most screens, and a connected one so the inbox has WhatsApp chats.
  for (const live of [false, true]) {
    const wanted = names.filter(name => Boolean(screens[name].live) === live);
    if (!wanted.length) continue;
    const data = join(work, live ? 'connected' : 'desktop');
    await mkdir(data, { recursive: true });
    const workspace = await buildWorkspace(app);
    if (!live) workspace.whatsappThreads = [];
    await addPhotos(chrome, workspace, data);
    await writeFile(join(data, 'workspace.json'), JSON.stringify(workspace), { mode: 0o600 });
    const server = await startApp(data, !live);
    servers.push(server);
    for (const name of wanted) {
      const page = await open(chrome, server, screens[name].hash);
      await page.evaluate(tidy);
      await screens[name].prepare?.(page);
      await sleep(600);
      await page.evaluate(tidy);
      // The website's sidebar buttons sit over the pictures, so report where the app put each entry.
      if (name === 'overview') {
        console.log('Sidebar entry positions (top, % of the picture):');
        console.log(await page.evaluate(`[...document.querySelectorAll('#workspace-sidebar nav a')].filter(a => a.offsetHeight).map(a => a.textContent.trim() + ' ' + (a.getBoundingClientRect().top / innerHeight * 100).toFixed(2)).join(', ')`));
      }
      const bytes = await page.shot({ format: 'webp', quality: 82 });
      await writeFile(join(out, name + '.webp'), bytes);
      console.log(name + '.webp ' + Math.round(bytes.length / 1024) + ' KB');
      await page.close();
    }
  }
} finally {
  await Promise.all(servers.map(server => server.stop()));
  await chrome.close();
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
