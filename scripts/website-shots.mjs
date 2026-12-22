// Retakes the app pictures on the website, with fictional data, in headless Chrome.
//   node scripts/website-shots.mjs                 from the app in this checkout
//   node scripts/website-shots.mjs --app <folder>  from another checkout of the app
//   node scripts/website-shots.mjs --only inbox,deals,guide,share
// It starts its own app servers on spare ports with a temporary data folder, and deletes it afterwards.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openChrome, sleep } from './headless-chrome.mjs';
import { buildWorkspace, houseSvg } from './website-data.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const option = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const app = resolve(option('--app') ?? root);
const only = option('--only')?.split(',');
const out = join(root, 'website/images/app');
const guideOut = join(root, 'website/images/guide');
const view = { width: 1440, height: 900, scale: 1.5 }; // 2160 x 1350, the size the page declares

const freePort = () => new Promise(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

async function startApp(data, desktop, extra) {
  const port = await freePort();
  const key = randomBytes(32).toString('hex');
  const env = { PATH: process.env.PATH, HOME: data, TZ: 'Africa/Johannesburg', PORT: String(port), SYLON_DATA_DIR: data,
    ...(extra ?? (desktop ? { SYLON_MODE: 'desktop', SYLON_DESKTOP_KEY: key } : {
      // Placeholder values that only make the inbox show its WhatsApp chats. Nothing is ever sent.
      WHATSAPP_APP_SECRET: 'screenshots', WHATSAPP_VERIFY_TOKEN: 'screenshots', WHATSAPP_PHONE_NUMBER_ID: '100000000000001',
      WHATSAPP_ACCESS_TOKEN: 'screenshots', WHATSAPP_GRAPH_VERSION: 'v23.0' })) };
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
  await until(page, "!document.getElementById('main').hidden && !/\u2014/.test(document.getElementById('active-count').textContent)", 'the workspace');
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
  reports: { hash: 'reports' },
  // The paperwork pages, from version 2.6. `needs` leaves this out for an app that does not have them.
  records: { hash: 'mandates', needs: 'src/mandates.mjs' }
};

// Mandates are recorded through the app's own routes, as someone using it would.
async function addRecords(chrome, server, workspace) {
  const page = await open(chrome, server, 'overview');
  const day = offset => new Date(Date.now() + offset * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
  const market = workspace.listings.filter(listing => !['Sold', 'Let', 'Draft'].includes(listing.status));
  // Days until each mandate expires; null leaves that listing with nothing recorded.
  const expiries = [9, 23, 74, -6, null, 140, 18, null, 96, 52];
  const requests = market.flatMap((listing, index) => {
    const expiry = expiries[index % expiries.length];
    return expiry === null ? [] : [['features/mandates/' + encodeURIComponent(listing.id), {
      type: ['Sole', 'Open', 'Sole', 'Rental'][index % 4], signed: day(expiry - 90), start: day(expiry - 90), expiry: day(expiry),
      disclosureSigned: index === 2 ? '' : day(expiry - 90), commissionPercent: 5 }]];
  });
  const failed = await page.evaluate(`(async () => { const failed = [];
    for (const [path, body] of ${JSON.stringify(requests)}) {
      const response = await fetch('/api/' + path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) failed.push(path + ' ' + response.status + ' ' + await response.text());
    }
    return failed; })()`);
  if (failed.length) console.log('Records not saved:\n' + failed.join('\n'));
  await page.close();
}

// A set-up agency service needs an https address, so the browser is given a made-up one and every request is
// passed to the server on this computer. Nothing goes over the network.
const publicSite = 'https://sylon.example.test';
async function passThrough(page, local) {
  await page.call('Network.enable');
  await page.call('Fetch.enable', { patterns: [{ urlPattern: publicSite + '/*' }] });
  page.on(async (method, event) => {
    if (method !== 'Fetch.requestPaused') return;
    const url = new URL(event.request.url);
    const { cookies } = await page.call('Network.getCookies', { urls: [url.href] });
    const headers = { ...event.request.headers, host: url.host, ...(event.request.method === 'GET' ? {} : { origin: publicSite }),
      ...(cookies.length ? { cookie: cookies.map(c => c.name + '=' + c.value).join('; ') } : {}) };
    const body = event.request.postData;
    if (body) headers['content-length'] = Buffer.byteLength(body);
    const forward = request(local + url.pathname + url.search, { method: event.request.method, headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => page.call('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: response.statusCode,
        responseHeaders: Object.entries(response.headers).flatMap(([name, value]) => [value].flat().map(v => ({ name, value: String(v) }))),
        body: Buffer.concat(chunks).toString('base64') }).catch(() => {}));
    });
    forward.end(body);
  });
}

// Pictures for the getting started guide: the first launch, the Just me forms and the agency setup screens.
const element = async (page, selector) => page.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}), r = box.getBoundingClientRect();
  // Stop below the last thing on the sheet, so a tall sheet does not leave an empty half.
  const last = Math.max(...[...box.querySelectorAll('button, input, select, textarea, summary, p')].filter(e => e.offsetHeight && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && (e.tagName !== 'P' || e.textContent.trim())).map(e => e.getBoundingClientRect().bottom));
  return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, last - r.y + 24) }; })()`);
const save = async (page, name, selector) => {
  await sleep(500);
  await page.evaluate('document.activeElement?.blur()');
  const bytes = await page.shot({ format: 'webp', quality: 82, clip: selector ? await element(page, selector) : undefined });
  await writeFile(join(guideOut, name + '.webp'), bytes);
  console.log('guide/' + name + '.webp ' + Math.round(bytes.length / 1024) + ' KB');
};
const fill = (page, scope, values) => page.evaluate(`for (const [label, value] of Object.entries(${JSON.stringify(values)})) {
  const field = [...document.querySelectorAll(${JSON.stringify(scope)} + ' label')].find(l => l.textContent.trim().startsWith(label))?.querySelector('input, textarea, select');
  if (!field) continue;
  field.value = field.tagName === 'SELECT' ? [...field.options].find(o => o.textContent.includes(value))?.value ?? field.value : value;
  field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true }));
}`);

async function guideShots(chrome, work) {
  await mkdir(guideOut, { recursive: true });
  // The first question, as the desktop app asks it.
  let page = await chrome.page({ width: 640, height: 344, scale: 2, reducedMotion: true });
  await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.goto(pathToFileURL(join(app, 'desktop/connection.html')).href);
  await page.evaluate("document.querySelectorAll('button.choice').forEach(b => b.disabled = false)");
  await save(page, 'choose');
  await page.close();

  const data = join(work, 'guide-local');
  await mkdir(data, { recursive: true });
  const workspace = await buildWorkspace(app);
  workspace.whatsappThreads = [];
  await writeFile(join(data, 'workspace.json'), JSON.stringify(workspace), { mode: 0o600 });
  const local = await startApp(data, true);
  servers.push(local);
  const forms = [
    { name: 'contact', hash: 'people', opener: '#people-add', dialog: '#person-dialog',
      values: { 'Name': 'Mbali Sithole', 'Phone': '082 555 0134', 'Email': 'mbali@example.test' } },
    { name: 'listing', hash: 'listings', opener: '[data-create=listings]', dialog: '#editor',
      values: { 'Property address': '3 Marula Close', 'Area': 'Northcliff, Johannesburg', 'Asking price': '2250000' } },
    { name: 'enquiry', hash: 'leads', opener: '#lead-new', dialog: '#lead-create-title',
      values: { 'Name': 'Mbali Sithole', 'Phone': '082 555 0134', 'Message': 'Is 3 Marula Close still available?' } },
    { name: 'viewing', hash: 'calendar', opener: '#agenda-add', dialog: '#appointment-title',
      values: { 'Title': 'Viewing · Mbali Sithole', 'Type': 'Viewing' } }
  ];
  for (const form of forms) {
    page = await open(chrome, local, form.hash);
    await page.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1.5, mobile: false });
    await page.evaluate(tidy);
    await page.evaluate(`document.querySelector(${JSON.stringify(form.opener)}).click()`);
    await until(page, "Boolean(document.querySelector('dialog[open]'))", 'the ' + form.name + ' form');
    await sleep(600);
    await fill(page, 'dialog[open]', form.values);
    await page.evaluate("document.querySelector('dialog[open]').scrollTop = 0");
    await save(page, form.name, 'dialog[open]');
    await page.close();
  }

  // The agency screens, from a connected server on this computer with a made-up owner account.
  const hosted = join(work, 'guide-agency');
  await mkdir(join(hosted, 'pilot'), { recursive: true });
  const secrets = { adminToken: randomBytes(32).toString('hex'), password: randomBytes(18).toString('base64url') };
  const { openAccounts } = await import(pathToFileURL(join(app, 'src/accounts.mjs')));
  const accounts = await openAccounts(join(hosted, 'pilot'), { adminToken: secrets.adminToken, secure: true, onboardingEnabled: true });
  await accounts.bootstrap({ email: 'owner@example.test', name: 'Lerato Mahlangu', agencyName: 'Your team', password: secrets.password });
  const server = await startApp(hosted, false, { SYLON_MODE: 'pilot', SYLON_TEAM_ONBOARDING: '1', SYLON_PILOT_ADMIN_TOKEN: secrets.adminToken,
    SYLON_SECRET_KEY: randomBytes(32).toString('hex'), SYLON_PUBLIC_ORIGIN: publicSite,
    // Placeholders, so the screen offers what a set-up service offers. Nothing is ever sent.
    SYLON_RESEND_API_KEY: 'screenshots', SYLON_MAIL_FROM: 'screenshots@example.test',
    SYLON_GOOGLE_CLIENT_ID: 'screenshots', SYLON_GOOGLE_CLIENT_SECRET: 'screenshots' });
  servers.push(server);
  page = await chrome.page({ width: 900, height: 900, scale: 1.5, reducedMotion: true });
  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('sylon-theme','dark')" });
  await passThrough(page, server.origin);
  await page.goto(publicSite + '/');
  await until(page, "Boolean(document.querySelector('#onboarding form'))", 'the sign-up screen');
  await save(page, 'account', '.account-card');
  await page.evaluate("[...document.querySelectorAll('#onboarding button')].find(b => b.textContent.includes('Sign in')).click()");
  await fill(page, '#onboarding', { 'Email': 'owner@example.test', 'Password': secrets.password });
  await page.evaluate("document.querySelector('#onboarding form').requestSubmit()");
  await until(page, "Boolean(document.querySelector('.database-steps'))", 'the database step');
  await page.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 2000, deviceScaleFactor: 1.5, mobile: false });
  await sleep(600);
  await save(page, 'database', '.account-card');
  await page.close();
}

const work = await mkdtemp(join(tmpdir(), 'sylon-website-'));
const chrome = await openChrome();
const servers = [];
try {
  await mkdir(out, { recursive: true });
  const names = Object.keys(screens).filter(name => (!only || only.includes(name))
    && (!screens[name].needs || existsSync(join(app, screens[name].needs))));
  if (!only || only.includes('guide')) await guideShots(chrome, work);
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
    if (!live && existsSync(join(app, 'src/mandates.mjs'))) await addRecords(chrome, server, workspace);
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
      // A half-width copy for phones and small tablets.
      const small = await page.shot({ format: 'webp', quality: 82, clip: { x: 0, y: 0, width: view.width, height: view.height, scale: 0.5 } });
      await writeFile(join(out, name + '-1080.webp'), small);
      console.log(name + '.webp ' + Math.round(bytes.length / 1024) + ' KB, small ' + Math.round(small.length / 1024) + ' KB');
      await page.close();
    }
  }
  if (!only || only.includes('share')) {
    const page = await chrome.page({ width: 1200, height: 630 });
    await page.goto(pathToFileURL(join(root, 'scripts/website-share.html')).href);
    await page.evaluate('document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.decode())))');
    await sleep(300);
    const bytes = await page.shot({ format: 'jpeg', quality: 86 });
    await writeFile(join(root, 'website/images/share.jpg'), bytes);
    console.log('share.jpg ' + Math.round(bytes.length / 1024) + ' KB');
  }
} finally {
  await Promise.all(servers.map(server => server.stop()));
  await chrome.close();
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
