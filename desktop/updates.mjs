const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isNewerStable(version, current) {
  if (!stableVersion.test(version ?? '') || !stableVersion.test(current ?? '')) return false;
  const target = version.split('.').map(Number);
  const installed = current.split('.').map(Number);
  if (![...target, ...installed].every(Number.isSafeInteger)) return false;
  for (let index = 0; index < target.length; index++) {
    if (target[index] !== installed[index]) return target[index] > installed[index];
  }
  return false;
}

export function updateFeed(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Invalid release update feed.');
  return url.href.endsWith('/') ? url.href : url.href + '/';
}

// The pilot channel publishes unsigned installers as public GitHub releases.
// Windows downloads are still checked against the SHA-512 in the release's
// latest.yml; Mac builds are told about a new version and download it themselves.
export const isPilotChannel = release => release?.channel === 'pilot';

export function parseLatestRelease(data, release, platform) {
  const version = data?.version;
  if (!stableVersion.test(version ?? '')) throw new Error('The release manifest has no stable version.');
  const entry = platform === 'darwin' ? data.mac : data.windows;
  const url = new URL(entry?.url ?? '');
  const prefix = new URL(release.downloadPrefix);
  if (url.protocol !== 'https:' || url.username || url.password || url.origin !== prefix.origin || !url.pathname.startsWith(prefix.pathname)) {
    throw new Error('The release manifest points outside the published release downloads.');
  }
  return { version, url: url.href };
}

export function assertUpdateConfig(config, release, platform) {
  if (!config || config.provider !== 'generic' || updateFeed(config.url) !== updateFeed(release.feedURL)) {
    throw new Error('The packaged update feed does not match the signed release channel.');
  }
  if (platform === 'win32' && !isPilotChannel(release)) {
    const publishers = typeof config.publisherName === 'string' ? [config.publisherName] : config.publisherName;
    if (!release.publisherName || !Array.isArray(publishers) || !publishers.includes(release.publisherName) ||
        config.verifyUpdateCodeSignature === false) throw new Error('The packaged Windows publisher is missing or does not match.');
  }
}

function bounded(promise, milliseconds, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.();
        reject(Object.assign(new Error('Update request timed out.'), { code: 'SYLON_UPDATE_TIMEOUT' }));
      }, milliseconds);
    })
  ]).finally(() => clearTimeout(timer));
}

// Runs once before the workspace server starts. Late network events cannot
// trigger a download or restart after this function has chosen to open the app.
async function configuredUpdater(loadUpdater, release) {
  const feedURL = updateFeed(release.feedURL);
  const updater = await loadUpdater();
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.autoRunAppAfterInstall = true;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  // The release builder supplies app-update.yml. Signed releases include the
  // trusted Windows publisher; keep those platform signature checks enabled.
  updater.setFeedURL({ provider: 'generic', url: feedURL, useMultipleRangeRequest: false });
  // electron-updater can emit error after a timed-out HTTP request settles.
  // Keep one harmless listener for its process lifetime to avoid a late
  // EventEmitter error crashing an already-open local workspace.
  if (!updater.__sylonErrorListener) {
    updater.__sylonErrorListener = () => {};
    updater.on('error', updater.__sylonErrorListener);
  }
  return updater;
}

export async function prepareStartupUpdate({
  packaged, platform, currentVersion, release = {}, loadUpdater, fetchLatest, stageMacUpdate, onStatus = () => {},
  checkTimeoutMs = 8_000, downloadTimeoutMs = 600_000, verifyTimeoutMs = 90_000
}) {
  const status = (state, message, extra = {}) => {
    const result = { state, message, ...extra };
    onStatus(result);
    return result;
  };
  if (!packaged) return status('development', 'Automatic updates are off in the development app.');
  if (!['darwin', 'win32'].includes(platform)) return status('unsupported', 'Automatic updates are available for Mac and Windows releases.');
  if (release.enabled !== true) return status('not-configured', 'Automatic updates start with the signed release channel. This local preview opens as installed.');
  let updater;
  let token;
  let listening;
  try {
    if (isPilotChannel(release) && platform === 'darwin') {
      status('checking', 'Checking for updates…');
      const latest = parseLatestRelease(await bounded(Promise.resolve().then(() => fetchLatest()), checkTimeoutMs), release, platform);
      if (!isNewerStable(latest.version, currentVersion)) return status('current', 'Sylon is up to date.');
      return status('available', 'Sylon ' + latest.version + ' is available to download.', { nextVersion: latest.version, downloadURL: latest.url });
    }
    updater = await configuredUpdater(loadUpdater, release);
    status('checking', 'Checking for updates…');
    const result = await bounded(Promise.resolve().then(() => updater.checkForUpdates()), checkTimeoutMs);
    if (result?.isUpdateAvailable !== true || !result.updateInfo || !isNewerStable(result.updateInfo.version, currentVersion)) {
      return status('current', 'Sylon is up to date.');
    }
    token = result.cancellationToken;
    const nextVersion = result.updateInfo.version;
    status('downloading', 'Downloading Sylon ' + nextVersion + '…', { nextVersion });
    listening = progress => {
      const percent = Math.min(100, Math.max(0, Number(progress.percent) || 0));
      status('downloading', 'Downloading Sylon ' + nextVersion + '…', { nextVersion, percent });
    };
    updater.on('download-progress', listening);
    await bounded(Promise.resolve().then(() => updater.downloadUpdate(token)), downloadTimeoutMs, () => token?.cancel());
    // With autoInstallOnAppQuit disabled, MacUpdater downloads the ZIP but
    // waits for us to start native Squirrel verification. Do that separately
    // before registering any quit-and-install handler. A late native event
    // after timeout therefore cannot close an already-open workspace.
    if (platform === 'darwin') {
      if (!stageMacUpdate) throw new Error('Native Mac update verification is unavailable.');
      status('verifying', 'Verifying the downloaded update…', { nextVersion });
      const verification = new AbortController();
      try {
        await bounded(Promise.resolve().then(() => stageMacUpdate(verification.signal)), verifyTimeoutMs, () => verification.abort());
      } finally { verification.abort(); }
    }
    // Checksums and platform signatures have passed. No workspace writes
    // have begun, so applying the verified update can safely restart the app.
    status('installing', 'Installing Sylon ' + nextVersion + '…', { nextVersion });
    updater.quitAndInstall(true, true);
    return { state: 'installing', message: 'Restarting with Sylon ' + nextVersion + '.', nextVersion };
  } catch (error) {
    token?.cancel();
    return status(error?.code === 'SYLON_UPDATE_TIMEOUT' ? 'timeout' : 'error',
      error?.code === 'SYLON_UPDATE_TIMEOUT'
        ? 'The update connection took too long. Opening your installed version; Sylon will check again next launch.'
        : 'The update could not be verified or installed. Opening your installed version; Sylon will check again next launch.');
  } finally {
    if (listening) updater.off('download-progress', listening);
  }
}

// Runs after the workspace is open, for example when the window is refreshed.
// It never restarts the app itself: Windows downloads and reports 'ready' so
// the caller can ask before installing, and pilot Mac builds report 'available'.
export async function checkWhileOpen({
  packaged, platform, currentVersion, release = {}, loadUpdater, fetchLatest,
  checkTimeoutMs = 8_000, downloadTimeoutMs = 600_000
}) {
  if (!packaged || release.enabled !== true) return { state: 'not-configured' };
  let token;
  try {
    if (platform === 'darwin') {
      if (!isPilotChannel(release)) return { state: 'skipped' };
      const latest = parseLatestRelease(await bounded(Promise.resolve().then(() => fetchLatest()), checkTimeoutMs), release, platform);
      return isNewerStable(latest.version, currentVersion)
        ? { state: 'available', nextVersion: latest.version, downloadURL: latest.url }
        : { state: 'current' };
    }
    if (platform !== 'win32') return { state: 'unsupported' };
    const updater = await configuredUpdater(loadUpdater, release);
    const result = await bounded(Promise.resolve().then(() => updater.checkForUpdates()), checkTimeoutMs);
    if (result?.isUpdateAvailable !== true || !result.updateInfo || !isNewerStable(result.updateInfo.version, currentVersion)) {
      return { state: 'current' };
    }
    token = result.cancellationToken;
    await bounded(Promise.resolve().then(() => updater.downloadUpdate(token)), downloadTimeoutMs, () => token?.cancel());
    return { state: 'ready', nextVersion: result.updateInfo.version, updater };
  } catch (error) {
    token?.cancel();
    return { state: error?.code === 'SYLON_UPDATE_TIMEOUT' ? 'timeout' : 'error' };
  }
}
