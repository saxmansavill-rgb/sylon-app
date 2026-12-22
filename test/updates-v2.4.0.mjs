// Verbatim isNewerStable and parseLatestRelease from desktop/updates.mjs at tag v2.4.0: the rules installed
// 2.4.0 apps apply to sylon-latest.json. Do not change this to match newer code.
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

