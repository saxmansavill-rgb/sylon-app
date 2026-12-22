import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import yaml from 'js-yaml';
import { assertUpdateConfig, checkWhileOpen, isNewerStable, parseLatestRelease, prepareStartupUpdate, updateFeed } from '../desktop/updates.mjs';
import * as updates240 from './updates-v2.4.0.mjs';

const feedURL = 'https://example.com/sylon/win/x64/';
function fakeUpdater({ check, download, install } = {}) {
  const updater = new EventEmitter();
  const calls = [];
  const cancellationToken = { cancel() { calls.push('cancel'); } };
  updater.setFeedURL = options => { calls.push(['feed', options]); };
  updater.checkForUpdates = async () => {
    calls.push('check');
    return check ? check() : { isUpdateAvailable: true, updateInfo: { version: '2.0.2' }, cancellationToken };
  };
  updater.downloadUpdate = async token => { calls.push(['download', token]); return download?.(updater); };
  updater.quitAndInstall = (...args) => { calls.push(['install', args]); return install?.(updater); };
  return { updater, calls, cancellationToken };
}
const options = updater => ({ packaged: true, platform: 'win32', currentVersion: '2.0.1',
  release: { enabled: true, feedURL }, loadUpdater: async () => updater });

test('only newer stable releases qualify and feeds must be public HTTPS URLs', () => {
  assert.equal(isNewerStable('2.0.2', '2.0.1'), true);
  assert.equal(isNewerStable('2.10.0', '2.9.9'), true);
  for (const version of ['2.0.1', '1.9.9', '2.0.2-beta.1', '02.0.2', '2.0.2+build', 'invalid']) {
    assert.equal(isNewerStable(version, '2.0.1'), false);
  }
  assert.equal(updateFeed('https://example.com/sylon'), 'https://example.com/sylon/');
  for (const address of ['http://example.com', 'https://user:token@example.com', 'https://example.com/?token=a', 'https://127.0.0.1']) {
    assert.throws(() => updateFeed(address));
  }
});

test('development and unconfigured local previews do not load the updater', async () => {
  const loadUpdater = () => assert.fail('Unconfigured app must not contact an update feed');
  assert.equal((await prepareStartupUpdate({ packaged: false, platform: 'darwin', loadUpdater })).state, 'development');
  assert.equal((await prepareStartupUpdate({ packaged: true, platform: 'darwin', release: { enabled: false }, loadUpdater })).state, 'not-configured');
});

test('an OS-incompatible or staged-out newer version is not downloaded', async () => {
  const { updater, calls } = fakeUpdater({ check: () => ({ isUpdateAvailable: false, updateInfo: { version: '9.0.0' } }) });
  assert.equal((await prepareStartupUpdate(options(updater))).state, 'current');
  assert.equal(calls.some(call => Array.isArray(call) && ['download', 'install'].includes(call[0])), false);
});

test('Windows startup downloads a verified update before one silent restart', async () => {
  const { updater, calls, cancellationToken } = fakeUpdater({ download: updater => updater.emit('download-progress', { percent: 35.4 }) });
  const states = [];
  assert.equal((await prepareStartupUpdate({ ...options(updater), onStatus: state => states.push(state) })).state, 'installing');
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.allowDowngrade, false);
  assert.deepEqual(calls.filter(call => Array.isArray(call) && call[0] === 'install'), [['install', [true, true]]]);
  assert.deepEqual(calls.find(call => Array.isArray(call) && call[0] === 'download'), ['download', cancellationToken]);
  assert.ok(states.some(state => state.percent === 35.4));
  assert.equal(updater.listenerCount('download-progress'), 0);
});

test('offline, rejected download and thrown installation errors open the current app', async () => {
  for (const failure of ['check', 'download', 'install']) {
    const hooks = { [failure]: () => { throw new Error(failure === 'download' ? 'Checksum does not match' : 'Unavailable'); } };
    const { updater, calls } = fakeUpdater(hooks);
    assert.equal((await prepareStartupUpdate(options(updater))).state, 'error');
    if (failure !== 'install') assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'install'), false);
    updater.emit('error', new Error('Late updater error'));
    assert.equal(updater.autoInstallOnAppQuit, false);
  }
});

test('late metadata after check timeout cannot start a background download', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const { updater, calls } = fakeUpdater({ check: () => pending });
  assert.equal((await prepareStartupUpdate({ ...options(updater), checkTimeoutMs: 5 })).state, 'timeout');
  release({ isUpdateAvailable: true, updateInfo: { version: '9.0.0' } });
  await Promise.resolve();
  assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'download'), false);
});

test('a timed-out download is cancelled and its late completion cannot restart the app', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const { updater, calls } = fakeUpdater({ download: () => pending });
  assert.equal((await prepareStartupUpdate({ ...options(updater), downloadTimeoutMs: 5 })).state, 'timeout');
  assert.ok(calls.includes('cancel'));
  release();
  await Promise.resolve();
  assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'install'), false);
});

test('Mac startup waits for native signature staging before requesting restart', async () => {
  let release;
  const staging = new Promise(resolve => { release = resolve; });
  const { updater, calls } = fakeUpdater();
  const request = prepareStartupUpdate({ ...options(updater), platform: 'darwin', stageMacUpdate: () => staging });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'download'));
  assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'install'), false);
  release();
  assert.equal((await request).state, 'installing');
});

test('Mac signature failure or late native staging cannot restart an open workspace', async () => {
  const bad = fakeUpdater();
  assert.equal((await prepareStartupUpdate({ ...options(bad.updater), platform: 'darwin', stageMacUpdate: async () => { throw new Error('Signature does not match'); } })).state, 'error');
  assert.equal(bad.calls.some(call => Array.isArray(call) && call[0] === 'install'), false);
  let release;
  const staging = new Promise(resolve => { release = resolve; });
  let signal;
  const late = fakeUpdater();
  const outcome = await prepareStartupUpdate({ ...options(late.updater), platform: 'darwin', verifyTimeoutMs: 5,
    stageMacUpdate: incoming => { signal = incoming; return staging; } });
  assert.equal(outcome.state, 'timeout');
  assert.equal(signal.aborted, true);
  release();
  await Promise.resolve();
  assert.equal(late.calls.some(call => Array.isArray(call) && call[0] === 'install'), false);
});

test('release runtime rejects a missing publisher, different feed or disabled signature checks', () => {
  const release = { feedURL, publisherName: 'Sylon Systems Ltd' };
  const config = { provider: 'generic', url: feedURL, publisherName: ['Sylon Systems Ltd'] };
  assertUpdateConfig(config, release, 'win32');
  assert.throws(() => assertUpdateConfig({ ...config, publisherName: undefined }, release, 'win32'));
  assert.throws(() => assertUpdateConfig({ ...config, publisherName: ['Someone else'] }, release, 'win32'));
  assert.throws(() => assertUpdateConfig({ ...config, verifyUpdateCodeSignature: false }, release, 'win32'));
  assert.throws(() => assertUpdateConfig({ ...config, url: 'https://other.example.com/' }, release, 'darwin'));
});

test('release packaging fails early without signing credentials', async () => {
  const version = JSON.parse(await readFile('package.json', 'utf8')).version;
  const env = { ...process.env, SYLON_RELEASE_VERSION: version, SYLON_RELEASE_PLATFORM: 'win', SYLON_RELEASE_ARCH: 'x64', SYLON_UPDATE_FEED_URL: feedURL };
  delete env.WIN_CSC_LINK;
  assert.throws(() => execFileSync(process.execPath, ['-e', "require('./electron-builder.release.cjs')"], { env, stdio: 'pipe' }), /WIN_CSC_LINK/);
});

test('updates stay off for development runs and are switched on by pilot packaging', async () => {
  const base = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal(base.sylonUpdates.enabled, false);
  const env = { ...process.env, SYLON_RELEASE_REPOSITORY: 'example/sylon-app' };
  const script = "process.stdout.write(JSON.stringify(require('./electron-builder.pilot.cjs').extraMetadata.sylonUpdates))";
  const pilot = JSON.parse(execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8' }));
  assert.deepEqual(pilot, { enabled: true, channel: 'pilot', feedURL: 'https://github.com/example/sylon-app/releases/latest/download/', downloadPrefix: 'https://github.com/example/sylon-app/releases/download/' });
});

test('public feed preparation validates every binary hash and keeps platform feeds separate', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'sylon-release-feed-'));
  try {
    const layouts = [ ['mac-universal', 'latest-mac.yml', 'Sylon-Systems-2.0.1-mac-universal.zip'],
      ['win-x64', 'latest.yml', 'Sylon-Systems-2.0.1-Windows-x64-Setup.exe'],
      ['win-arm64', 'latest.yml', 'Sylon-Systems-2.0.1-Windows-arm64-Setup.exe'] ];
    for (const [folder, manifest, name] of layouts) {
      const target = join(temporary, 'in', folder);
      await mkdir(target, { recursive: true });
      const bytes = Buffer.from('Fictional signed installer fixture: ' + folder);
      const sha512 = createHash('sha512').update(bytes).digest('base64');
      await writeFile(join(target, name), bytes);
      await writeFile(join(target, manifest), yaml.dump({ version: '2.0.1', path: name, files: [{ url: name, sha512, size: bytes.length }] }));
    }
    execFileSync(process.execPath, ['scripts/prepare-update-feed.mjs', join(temporary, 'in'), join(temporary, 'out'), 'example/sylon-binaries', '2.0.1']);
    const manifest = yaml.load(await readFile(join(temporary, 'out', 'win/arm64/latest.yml'), 'utf8'));
    assert.equal(manifest.files[0].url, 'https://github.com/example/sylon-binaries/releases/download/v2.0.1/Sylon-Systems-2.0.1-Windows-arm64-Setup.exe');
    await writeFile(join(temporary, 'in', 'mac-universal', layouts[0][2]), 'tampered');
    assert.throws(() => execFileSync(process.execPath, ['scripts/prepare-update-feed.mjs', join(temporary, 'in'), join(temporary, 'out'), 'example/sylon-binaries', '2.0.1'], { stdio: 'pipe' }), /checksum/);
  } finally { await rm(temporary, { recursive: true, force: true }); }
});


test('release workflow shell programs parse before any release is run', { skip: process.platform === 'win32' }, async () => {
  const workflow = yaml.load(await readFile('.github/workflows/desktop-release.yml', 'utf8'));
  for (const job of Object.values(workflow.jobs)) for (const step of job.steps) {
    if (!step.run || step.shell === 'pwsh') continue;
    execFileSync('bash', ['-n'], { input: step.run, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  const verify = workflow.jobs.build.steps.find(step => step.name === 'Verify packaged update trust configuration');
  assert.equal(verify.shell, 'bash');
});

const pilot = { enabled: true, channel: 'pilot', feedURL: 'https://github.com/owner/sylon-app/releases/latest/download/',
  downloadPrefix: 'https://github.com/owner/sylon-app/releases/download/' };
const manifest = version => ({ version,
  mac: { url: pilot.downloadPrefix + 'v' + version + '/Sylon-Systems-' + version + '-mac-arm64.dmg' },
  windows: { url: pilot.downloadPrefix + 'v' + version + '/Sylon-Systems-' + version + '-Windows-x64-Setup.exe' } });

test('pilot Mac launch offers a newer download without loading the updater', async () => {
  const loadUpdater = () => assert.fail('Pilot Mac builds must not install updates themselves');
  const outcome = await prepareStartupUpdate({ packaged: true, platform: 'darwin', currentVersion: '2.2.0', release: pilot,
    loadUpdater, fetchLatest: async () => manifest('2.3.0') });
  assert.equal(outcome.state, 'available');
  assert.equal(outcome.nextVersion, '2.3.0');
  assert.equal(outcome.downloadURL, manifest('2.3.0').mac.url);
  for (const latest of [manifest('2.2.0'), manifest('2.1.9')]) {
    assert.equal((await prepareStartupUpdate({ packaged: true, platform: 'darwin', currentVersion: '2.2.0', release: pilot, loadUpdater,
      fetchLatest: async () => latest })).state, 'current');
  }
});

test('pilot manifests must point at this repository and late manifests open the installed app', async () => {
  const outside = { ...manifest('9.0.0'), mac: { url: 'https://example.com/Sylon.dmg' } };
  assert.throws(() => parseLatestRelease(outside, pilot, 'darwin'));
  assert.throws(() => parseLatestRelease({ ...manifest('9.0.0'), version: '9.0.0-beta.1' }, pilot, 'darwin'));
  assert.equal(parseLatestRelease(manifest('9.0.0'), pilot, 'win32').url, manifest('9.0.0').windows.url);
  const base = { packaged: true, platform: 'darwin', currentVersion: '2.2.0', release: pilot, loadUpdater: () => assert.fail() };
  assert.equal((await prepareStartupUpdate({ ...base, fetchLatest: async () => outside })).state, 'error');
  assert.equal((await prepareStartupUpdate({ ...base, checkTimeoutMs: 5, fetchLatest: () => new Promise(() => {}) })).state, 'timeout');
});

test('pilot Windows builds accept the unsigned feed but signed builds still require a publisher', () => {
  const config = { provider: 'generic', url: pilot.feedURL };
  assertUpdateConfig(config, pilot, 'win32');
  assert.throws(() => assertUpdateConfig(config, { ...pilot, channel: undefined }, 'win32'));
  assert.throws(() => assertUpdateConfig({ ...config, url: 'https://github.com/other/app/releases/latest/download/' }, pilot, 'win32'));
});

test('a refresh downloads a Windows update but leaves installing to the person', async () => {
  const { updater, calls } = fakeUpdater();
  const outcome = await checkWhileOpen({ packaged: true, platform: 'win32', currentVersion: '2.0.1', release: pilot, loadUpdater: async () => updater });
  assert.equal(outcome.state, 'ready');
  assert.equal(outcome.nextVersion, '2.0.2');
  assert.equal(outcome.updater, updater);
  assert.ok(calls.some(call => Array.isArray(call) && call[0] === 'download'));
  assert.equal(calls.some(call => Array.isArray(call) && call[0] === 'install'), false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  const current = fakeUpdater({ check: () => ({ isUpdateAvailable: false }) });
  assert.equal((await checkWhileOpen({ packaged: true, platform: 'win32', currentVersion: '2.0.1', release: pilot, loadUpdater: async () => current.updater })).state, 'current');
  const failed = fakeUpdater({ download: () => { throw new Error('Checksum does not match'); } });
  assert.equal((await checkWhileOpen({ packaged: true, platform: 'win32', currentVersion: '2.0.1', release: pilot, loadUpdater: async () => failed.updater })).state, 'error');
});

test('a refresh on Mac only announces pilot releases and development builds never check', async () => {
  const fetchLatest = async () => manifest('3.0.0');
  assert.equal((await checkWhileOpen({ packaged: true, platform: 'darwin', currentVersion: '2.2.0', release: pilot, fetchLatest })).state, 'available');
  assert.equal((await checkWhileOpen({ packaged: true, platform: 'darwin', currentVersion: '2.2.0', release: { ...pilot, channel: undefined }, fetchLatest })).state, 'skipped');
  assert.equal((await checkWhileOpen({ packaged: false, platform: 'win32', currentVersion: '2.2.0', release: pilot, loadUpdater: () => assert.fail() })).state, 'not-configured');
});

test('pilot release preparation checks the Windows hash and writes the Mac manifest', async () => {
  const version = JSON.parse(await readFile('package.json', 'utf8')).version;
  const directory = await mkdtemp(join(tmpdir(), 'sylon-pilot-release-'));
  try {
    const windows = 'Sylon-Systems-' + version + '-Windows-x64-Setup.exe';
    await writeFile(join(directory, windows), 'fictional windows installer');
    await writeFile(join(directory, 'Sylon-Systems-' + version + '-mac-universal.dmg'), 'fictional mac image');
    const sha512 = createHash('sha512').update('fictional windows installer').digest('base64');
    const write = hash => writeFile(join(directory, 'latest.yml'), yaml.dump({ version, files: [{ url: windows, sha512: hash, size: 27 }], path: windows, sha512: hash }));
    await write(sha512);
    execFileSync(process.execPath, ['scripts/prepare-pilot-release.mjs', directory, 'owner/sylon-app']);
    const written = JSON.parse(await readFile(join(directory, 'sylon-latest.json'), 'utf8'));
    assert.equal(written.version, version);
    assert.equal(parseLatestRelease(written, pilot, 'darwin').version, version);
    for (const alias of ['Sylon-Systems-mac.dmg', 'Sylon-Systems-mac-arm64.dmg']) assert.equal(await readFile(join(directory, alias), 'utf8'), 'fictional mac image');
    assert.equal(await readFile(join(directory, 'Sylon-Systems-Windows-x64-Setup.exe'), 'utf8'), 'fictional windows installer');
    // Installed 2.4.0 apps read the same manifest with their own rules and repository prefix.
    execFileSync(process.execPath, ['scripts/prepare-pilot-release.mjs', directory, 'saxmansavill-rgb/sylon-app']);
    const published = JSON.parse(await readFile(join(directory, 'sylon-latest.json'), 'utf8'));
    const installed = { ...pilot, downloadPrefix: 'https://github.com/saxmansavill-rgb/sylon-app/releases/download/' };
    for (const platform of ['darwin', 'win32']) {
      const offer = updates240.parseLatestRelease(published, installed, platform);
      assert.equal(offer.version, version);
      assert.equal(offer.url, published[platform === 'darwin' ? 'mac' : 'windows'].url);
    }
    assert.ok(published.mac.url.endsWith('/v' + version + '/Sylon-Systems-' + version + '-mac-universal.dmg'));
    assert.equal(updates240.isNewerStable(version, '0.0.1'), true);
    await write(createHash('sha512').update('tampered').digest('base64'));
    assert.throws(() => execFileSync(process.execPath, ['scripts/prepare-pilot-release.mjs', directory, 'owner/sylon-app'], { stdio: 'pipe' }));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
