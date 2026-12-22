import { readFile } from 'node:fs/promises';

export const workspaceContentSecurity = "default-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const scripts = [
  'error-reports.js', 'onboarding.js', 'database-check.js', 'database-reconnect.js',
  'connection-settings.js', 'backup-ui.js',
  'accounts.js', 'app.js', 'alerts.js', 'modal-lock.js', 'appearance.js', 'local-ai.js', 'ai-config.js', 'channels.js', 'hosted-ai.js', 'desktop-settings.js', 'notification-settings.js', 'live-updates.js', 'record-sheet.js', 'calendar-view.js', 'contact-picker.js', 'crm.js', 'desktop-launch.js', 'inbox.js', 'lead-form.js', 'lead-ui.js',
  'import-file.js', 'import-ui.js', 'pilot.js', 'saved-filters.js', 'theme-init.js', 'tour.js', 'examples.js', 'feedback.js', 'phone.js', 'work-ui.js', 'workflow-ui.js',
  'record-sections.js', 'reminders.js', 'feature-list.js',
  'message-ui.js', 'send-links.js', 'paste-enquiry.js', 'leaving-ui.js',
  // Feature page scripts, one per line:
  'marketing-ui.js',
  'fica-ui.js',
  'mandates-ui.js',
  'seller-updates-ui.js',
  'matching-ui.js',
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

export async function readWorkspaceAsset(pathname) {
  const filename = pathname === '/' ? 'index.html' : pathname.slice(1);
  const type = types.get(filename);
  if (!type || pathname === '/index.html') return null;
  return {
    body: await readFile(new URL('../public/' + filename, import.meta.url)),
    headers: { 'Content-Type': type, 'Referrer-Policy': 'no-referrer' }
  };
}
