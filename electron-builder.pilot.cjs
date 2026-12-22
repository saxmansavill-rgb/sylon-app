// Pilot installers: unsigned, with updates from this repository's public
// GitHub releases. Windows installs verified downloads (SHA-512 from
// latest.yml); Mac builds announce a new version for the person to download.
// Signed releases use electron-builder.release.cjs instead.
const repository = process.env.SYLON_RELEASE_REPOSITORY || process.env.GITHUB_REPOSITORY || 'saxmansavill-rgb/sylon-app';
if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repository)) throw new Error('Set SYLON_RELEASE_REPOSITORY to owner/repository.');
const feedURL = 'https://github.com/' + repository + '/releases/latest/download/';
const origin = process.env.SYLON_PILOT_SERVICE_ORIGIN;

module.exports = {
  extends: './electron-builder.yml',
  publish: { provider: 'generic', url: feedURL, channel: 'latest', useMultipleRangeRequest: false },
  // One disk image for Apple Silicon and Intel Macs, ad-hoc signed.
  mac: { identity: '-', target: [{ target: 'dmg', arch: ['universal'] }] },
  extraMetadata: {
    ...(origin ? { sylonServiceOrigin: origin } : {}),
    sylonUpdates: { enabled: true, channel: 'pilot', feedURL, downloadPrefix: 'https://github.com/' + repository + '/releases/download/' }
  }
};
