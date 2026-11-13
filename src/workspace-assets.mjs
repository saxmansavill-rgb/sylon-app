import { readFile } from 'node:fs/promises';

export const workspaceContentSecurity = "default-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const scripts = [
  'accounts.js', 'app.js', 'crm.js', 'desktop-launch.js', 'inbox.js', 'lead-form.js', 'lead-ui.js',
  'pilot.js', 'theme-init.js', 'tour.js', 'work-ui.js', 'workflow-ui.js'
];
const images = ['app-192.png', 'app-512.png', 'sylon-white.png', 'sylon-black.png'];
const types = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['manifest.webmanifest', 'application/manifest+json'],
  ['assets/grain.svg', 'image/svg+xml'],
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
