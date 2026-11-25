import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
const [input, output, repository, version] = process.argv.slice(2);
if (!input || !output || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')) {
  throw new Error('Usage: node scripts/prepare-update-feed.mjs artifacts output owner/public-binaries-repo 2.0.1');
}
const layouts = [
  { folder: 'mac-universal', target: 'mac/universal', manifest: 'latest-mac.yml', extension: '.zip' },
  { folder: 'win-x64', target: 'win/x64', manifest: 'latest.yml', extension: '.exe' },
  { folder: 'win-arm64', target: 'win/arm64', manifest: 'latest.yml', extension: '.exe' }
];
const usedNames = new Set();
for (const layout of layouts) {
  const folder = resolve(input, layout.folder);
  const names = (await readdir(folder)).filter(name => /\.(zip|dmg|exe|blockmap)$/.test(name));
  if (!names.some(name => name.endsWith(layout.extension))) throw new Error('Missing update archive for ' + layout.target);
  for (const name of names) {
    if (!/^Sylon-Systems-[\w.-]+$/.test(name) || usedNames.has(name)) throw new Error('Unexpected or duplicate release artifact filename.');
    usedNames.add(name);
  }
  const data = yaml.load(await readFile(join(folder, layout.manifest), 'utf8'));
  if (data?.version !== version || !Array.isArray(data.files) || !data.files.length) throw new Error('Invalid release manifest for ' + layout.target);
  const artifactURL = name => 'https://github.com/' + repository + '/releases/download/v' + version + '/' + name;
  for (const file of data.files) {
    const name = basename(file.url);
    if (file.url !== name || !names.includes(name)) throw new Error('Manifest references a missing or unsafe artifact.');
    const bytes = await readFile(join(folder, name));
    if (createHash('sha512').update(bytes).digest('base64') !== file.sha512 ||
        (file.size !== undefined && file.size !== (await stat(join(folder, name))).size)) throw new Error('Release artifact checksum or size does not match its manifest.');
    file.url = artifactURL(name);
  }
  if (data.path) {
    if (!names.includes(data.path)) throw new Error('Manifest path references a missing artifact.');
    data.path = artifactURL(data.path);
  }
  const target = join(output, layout.target);
  await mkdir(target, { recursive: true });
  await writeFile(join(target, layout.manifest), yaml.dump(data, { lineWidth: -1 }));
}
await writeFile(join(output, '.nojekyll'), '');
console.log('Validated all three signed-build artifact sets and prepared public update manifests.');
