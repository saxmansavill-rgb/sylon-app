import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export const workspaceContentSecurity = "default-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const scripts = [
  'error-reports.js', 'onboarding.js', 'database-check.js', 'database-reconnect.js',
  'connection-settings.js', 'backup-ui.js',
  'accounts.js', 'app.js', 'alerts.js', 'modal-lock.js', 'appearance.js', 'local-ai.js', 'ai-config.js', 'channels.js', 'hosted-ai.js', 'desktop-settings.js', 'notification-settings.js', 'live-updates.js', 'record-sheet.js', 'calendar-view.js', 'contact-picker.js', 'crm.js', 'desktop-launch.js', 'inbox.js', 'lead-form.js', 'lead-ui.js',
  'import-file.js', 'import-ui.js', 'pilot.js', 'saved-filters.js', 'theme-init.js', 'tour.js', 'examples.js', 'feedback.js', 'phone.js', 'work-ui.js', 'workflow-ui.js',
  'record-sections.js', 'reminders.js', 'feature-list.js',
  'message-ui.js', 'send-links.js', 'paste-enquiry.js', 'leaving-ui.js', 'hand-over-ui.js', 'photo-shrink.js', 'contact-duplicates.js',
  // Feature page scripts, one per line:
  'marketing-ui.js',
  'fica-ui.js',
  'mandates-ui.js',
  'seller-updates-ui.js',
  'matching-ui.js', 'area-hint.js',
  'deal-dates-ui.js',
  'commission-ui.js',
  'certificates-ui.js',
];
const images = ['app-192.png', 'app-512.png', 'sylon-white.png', 'sylon-black.png'];
const types = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['onboarding.css','text/css; charset=utf-8'],
  ['manifest.webmanifest', 'application/manifest+json'],
  ['people.css', 'text/css; charset=utf-8'],
  ['assets/grain.svg', 'image/svg+xml'],
  ['design/tokens.css', 'text/css; charset=utf-8'],
  ['design/sylon.css', 'text/css; charset=utf-8'],
  ['design/sylon.js', 'text/javascript; charset=utf-8'],
  ['design/sylon-texture.js', 'text/javascript; charset=utf-8'],
  ['design/grain.png', 'image/png'],
  ...[400, 500, 600, 700, 800].map(weight => ['design/fonts/PlusJakartaSans-' + weight + '.woff2', 'font/woff2']),
  ...['Geist-Variable', 'GeistMono-Variable', 'InstrumentSerif-Italic'].map(name => ['design/fonts/' + name + '.woff2', 'font/woff2']),
  ...scripts.map(name => [name, 'text/javascript; charset=utf-8']),
  ...images.map(name => ['assets/' + name, 'image/png'])
]);

// Each file is read and compressed once. A browser keeps its copy and asks whether it changed, so a page it has
// loaded before costs a few hundred bytes a file instead of about a megabyte: free hosting counts every byte sent.
const prepared = new Map();
async function prepare(filename, type) {
  const url = new URL('../public/' + filename, import.meta.url);
  const { mtimeMs, size } = await stat(url);
  const version = mtimeMs + ':' + size;
  let entry = prepared.get(filename);
  if (entry?.version !== version) {
    const body = await readFile(url);
    const tag = createHash('sha256').update(body).digest('base64url').slice(0, 27);
    const compressed = /^text\/|json|svg/.test(type) && body.length > 1024 ? gzipSync(body, { level: 9 }) : null;
    prepared.set(filename, entry = { version, body, compressed, tag });
  }
  return entry;
}

// `accepts` and `known` are the request's Accept-Encoding and If-None-Match headers.
export async function readWorkspaceAsset(pathname, { accepts = '', known = '' } = {}) {
  const filename = pathname === '/' ? 'index.html' : pathname.slice(1);
  const type = types.get(filename);
  if (!type || pathname === '/index.html') return null;
  const { body, compressed, tag } = await prepare(filename, type);
  const gzip = compressed && /\bgzip\b/.test(accepts);
  const etag = '"' + tag + (gzip ? '-gz' : '') + '"';
  const headers = { 'Content-Type': type, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache', ETag: etag,
    ...(compressed ? { Vary: 'Accept-Encoding' } : {}), ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) };
  if (known.split(',').some(value => value.trim().replace(/^W\//, '') === etag)) return { status: 304, headers, body: undefined };
  return { status: 200, headers, body: gzip ? compressed : body };
}
