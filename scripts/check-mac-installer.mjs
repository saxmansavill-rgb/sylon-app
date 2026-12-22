// Mounts the built Mac disk image and checks what a person would download: every
// binary holds Apple Silicon and Intel code, the ad-hoc signature verifies, and
// the app opens. The Intel half is opened only where Rosetta is installed.
// Usage: node scripts/check-mac-installer.mjs [disk image]
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { smoke } from './packaged-smoke.mjs';

const { version, productName } = JSON.parse(await readFile('package.json', 'utf8'));
const image = resolve(process.argv[2] || join('dist', 'Sylon-Systems-' + version + '-mac-universal.dmg'));

// Thin and universal Mach-O magic numbers, in either byte order.
const machO = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe']);
async function isMachO(path) {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(4);
    await file.read(header, 0, 4, 0);
    return machO.has(header.toString('hex'));
  } finally { await file.close(); }
}
async function binaries(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await binaries(path));
    else if (entry.isFile() && await isMachO(path)) found.push(path);
  }
  return found;
}

const mount = await mkdtemp(join(tmpdir(), 'sylon-dmg-'));
let attached = false;
try {
  console.log(JSON.stringify({ image, megabytes: Math.round((await stat(image)).size / 1e5) / 10 }));
  execFileSync('hdiutil', ['attach', image, '-nobrowse', '-readonly', '-mountpoint', mount], { stdio: 'ignore' });
  attached = true;
  const app = join(mount, productName + '.app');
  const executable = join(app, 'Contents', 'MacOS', productName);
  const found = await binaries(join(app, 'Contents'));
  if (!found.includes(executable)) throw new Error('The main executable is missing from the disk image.');
  for (const path of found) {
    const archs = execFileSync('lipo', ['-archs', path], { encoding: 'utf8' }).trim().split(/\s+/);
    if (!archs.includes('arm64') || !archs.includes('x86_64')) throw new Error(relative(app, path) + ' only holds ' + archs.join(' ') + '.');
  }
  console.log(JSON.stringify({ universalBinaries: found.length }));
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log(JSON.stringify({ signatureVerified: true }));
  await smoke(executable);
  if (process.arch === 'arm64' && spawnSync('/usr/bin/arch', ['-x86_64', '/usr/bin/true']).status === 0) await smoke(executable, { arch: 'x86_64' });
  else console.log(JSON.stringify({ intelLaunchChecked: process.arch === 'x64', reason: process.arch === 'x64' ? 'This Mac is Intel.' : 'Rosetta is not installed.' }));
} finally {
  if (attached && spawnSync('hdiutil', ['detach', mount], { stdio: 'ignore' }).status !== 0) spawnSync('hdiutil', ['detach', mount, '-force'], { stdio: 'ignore' });
  await rm(mount, { recursive: true, force: true }).catch(() => {});
}
