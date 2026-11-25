const { readFileSync } = require('node:fs');
const { join } = require('node:path');

function required(name) {
  if (!process.env[name]?.trim()) throw new Error('Release configuration is missing ' + name + '.');
  return process.env[name].trim();
}
const metadata = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8'));
const version = required('SYLON_RELEASE_VERSION');
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || version !== metadata.version) {
  throw new Error('The stable release version must match package.json.');
}
const platform = required('SYLON_RELEASE_PLATFORM');
const architecture = required('SYLON_RELEASE_ARCH');
if (!(platform === 'mac' && architecture === 'universal') && !(platform === 'win' && ['x64', 'arm64'].includes(architecture))) {
  throw new Error('Choose mac/universal, win/x64 or win/arm64 for the release.');
}
const feed = new URL(required('SYLON_UPDATE_FEED_URL'));
if (feed.protocol !== 'https:' || feed.username || feed.password || feed.search || feed.hash ||
    ['localhost', '127.0.0.1', '[::1]'].includes(feed.hostname)) throw new Error('The public update feed must be an HTTPS URL without credentials.');
const feedURL = feed.href.replace(/\/$/, '') + '/' + platform + '/' + architecture + '/';
if (platform === 'mac') {
  for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) required(name);
} else {
  for (const name of ['WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'SYLON_WINDOWS_PUBLISHER']) required(name);
}

module.exports = {
  extends: './electron-builder.yml',
  forceCodeSigning: true,
  detectUpdateChannel: false,
  electronUpdaterCompatibility: '>=6.8.11',
  publish: { provider: 'generic', url: feedURL, channel: 'latest', useMultipleRangeRequest: false },
  extraMetadata: { sylonUpdates: { enabled: true, feedURL, ...(platform === 'win' ? { publisherName: required('SYLON_WINDOWS_PUBLISHER') } : {}) } },
  ...(platform === 'mac' ? { mac: {
    target: [{ target: 'dmg', arch: ['universal'] }, { target: 'zip', arch: ['universal'] }],
    hardenedRuntime: true, notarize: true
  } } : { win: {
    target: [{ target: 'nsis', arch: [architecture] }],
    verifyUpdateCodeSignature: true,
    signtoolOptions: { publisherName: required('SYLON_WINDOWS_PUBLISHER') }
  } })
};
