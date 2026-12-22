# Pilot updates

Pilot installers check this repository's latest public GitHub release each
time Sylon opens and when the window is refreshed (at most every 30 seconds).

- **Windows** downloads the update and checks it against the SHA-512 in the
  release's `latest.yml`. At launch it installs before the workspace opens.
  After a refresh it asks: **Restart now** or **When I close Sylon**. The
  workspace saves and stops before the installer runs.
- **Mac** shows "Sylon X is available" with **Download update**, which opens
  the new DMG. Drag Sylon Systems into Applications to replace the old app.
  Installing on its own needs an Apple Developer ID signature.
- Offline, a missing release or a failed check opens the installed version and
  tries again next time. Records and settings stay in the app's user-data folder.

Pilot installers are unsigned, so Windows does not check a publisher
signature. Only accounts that can publish releases to this repository can
ship an update: keep two-factor sign-in on. The signed channel in
[automatic updates](automatic-updates.md) replaces this once certificates exist.

## Publish an update

1. Raise `version` in `package.json` and `package-lock.json` (for example
   2.2.0 to 2.2.1), commit and push to `main`.
2. On GitHub open **Actions → Direct download pilot installers → Run workflow**.
   Keep branch `main`, leave **local preview** off, tick **Publish the
   installers as the latest public release** and run it.
3. The workflow runs [the tests](../.github/workflows/tests.yml), builds both
   installers, opens each packaged app, checks the Windows hash, writes
   `sylon-latest.json` and publishes release `vX.Y.Z` as the latest release.
   Nothing is published if a test or a packaged app check fails, or if that
   version was already released. It also uploads copies named
   `Sylon-Systems-Windows-x64-Setup.exe`, `Sylon-Systems-mac.dmg` and
   `Sylon-Systems-mac-arm64.dmg`, so `releases/latest/download/<name>` always
   downloads the newest installer.

The Mac disk image holds one universal app for Apple Silicon and Intel.
`Sylon-Systems-mac-arm64.dmg` has the same bytes as `Sylon-Systems-mac.dmg`
and keeps links shared before 2.5 working. Installed Mac apps follow the
versioned address in `sylon-latest.json`.

The repository must be public: installed apps read releases without a token.
`electron-builder.pilot.cjs` sets the feed (`releases/latest/download/`) from
`GITHUB_REPOSITORY`.
