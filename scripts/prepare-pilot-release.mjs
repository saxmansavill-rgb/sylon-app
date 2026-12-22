// Checks the built pilot installers and writes sylon-latest.json, the small
// manifest Mac builds read to offer a download. Windows reads latest.yml.
// Also writes the copies without a version that the website and README link to.
// Usage: node scripts/prepare-pilot-release.mjs <directory> <owner/repository>
import { createHash } from 'node:crypto';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import yaml from 'js-yaml';

const [directory = 'release', repository = process.env.GITHUB_REPOSITORY] = process.argv.slice(2);
if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository ?? '')) throw new Error('Give the release repository as owner/repository.');
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error('package.json must hold a stable version such as 2.2.0.');
const windows = 'Sylon-Systems-' + version + '-Windows-x64-Setup.exe';
const mac = 'Sylon-Systems-' + version + '-mac-universal.dmg';
const installer = await readFile(join(directory, windows));
await readFile(join(directory, mac));
const feed = yaml.load(await readFile(join(directory, 'latest.yml'), 'utf8'));
const sha512 = createHash('sha512').update(installer).digest('base64');
if (feed?.version !== version || feed.path !== windows || feed.sha512 !== sha512 || feed.files?.[0]?.url !== windows || feed.files[0].sha512 !== sha512) {
  throw new Error('latest.yml does not match the Windows installer for ' + version + '.');
}
const download = name => 'https://github.com/' + repository + '/releases/download/v' + version + '/' + name;
const manifest = { version, mac: { url: download(mac) }, windows: { url: download(windows) } };
await writeFile(join(directory, 'sylon-latest.json'), JSON.stringify(manifest, null, 2) + '\n');
// releases/latest/download/<name> always fetches the newest installer. The
// arm64 name is the link shared before the Mac download became universal.
const aliases = [[windows, 'Sylon-Systems-Windows-x64-Setup.exe'], [mac, 'Sylon-Systems-mac.dmg'], [mac, 'Sylon-Systems-mac-arm64.dmg']];
for (const [name, alias] of aliases) await copyFile(join(directory, name), join(directory, alias));
console.log('Prepared Sylon ' + version + ' for ' + repository);
