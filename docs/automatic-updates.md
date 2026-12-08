# Automatic desktop updates

Signed release builds check for a newer stable version each time Sylon starts.
If one is available for that computer, Sylon downloads it, verifies it and
restarts into the update before opening the workspace. The agent does not need
to find another download link. The initial signed installer is still installed
once in the normal way.

This signed channel is not set up yet: the repository has no signing
credentials. Today's unsigned pilot installers update through the separate
[pilot channel](pilot-updates.md) (Windows installs, Mac shows a download
notice). Preferences shows the installed version and the update-channel status.

## Startup behaviour

- Metadata checks time out after eight seconds. Offline or unavailable feeds
  open the currently installed app and retry on the next launch.
- A download can run for up to ten minutes, with progress on the Sylon launch
  screen. Failed downloads, checksum failures and invalid signatures open the
  current app. A cancelled or late download cannot restart an active workspace.
- Mac updates pass native Squirrel verification before restart is requested.
  Verification has a ninety-second limit. The current app opens if an installer
  cannot quit and relaunch within five seconds.
- No update is installed in the middle of a working session. The workspace
  server starts after the startup update decision. Existing workspace files,
  photos, PDFs and local AI settings remain in the app's user-data directory.
- Downgrades and prereleases are excluded. Platform compatibility and staged
  rollout decisions from the updater are respected.
- Development runs and local preview builds do not contact an update server:
  `package.json` keeps `sylonUpdates.enabled: false`. Packaging turns updates
  on: `electron-builder.release.cjs` for this signed channel and
  `electron-builder.pilot.cjs` for the pilot channel.

The main process passes `SYLON_APP_VERSION`, `SYLON_UPDATE_STATE` and
`SYLON_UPDATE_REASON` to the protected desktop backend. Release outcomes that
open the workspace are `current`, `error` or `timeout`. Developer previews use
`development` or `not-configured`; unsupported platforms use `unsupported`.

## One-time release setup

Keep `sylon-app` private. Use a separate **public repository for signed binary
downloads and small update manifests**. No source repository access token is
shipped to agents. GitHub Releases holds the large installers and ZIP archives;
GitHub Pages holds the manifests that point to those release downloads.

1. Create the dedicated public binary repository. Create its `gh-pages` branch
   with a `.nojekyll` file, and enable GitHub Pages from that branch's root.
2. Set these repository variables in the private source repository:

   | Variable | Value |
   | --- | --- |
   | `SYLON_UPDATES_REPOSITORY` | `owner/public-binary-repository` |
   | `SYLON_UPDATE_FEED_URL` | `https://owner.github.io/public-binary-repository` |
   | `SYLON_WINDOWS_PUBLISHER` | The full signing certificate subject copied from a correctly signed installer, as returned by PowerShell `(Get-AuthenticodeSignature path-to-installer.exe).SignerCertificate.Subject`. |

3. Configure the private source repository's release secrets:

   | Secret | Purpose |
   | --- | --- |
   | `SYLON_RELEASE_TOKEN` | A token limited to Contents read/write on the dedicated binary repository. Used by CI to publish binaries and its Pages branch; never embedded in the app. |
   | `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | The Developer ID Application signing certificate as base64 `.p12` and its password. |
   | `APPLE_API_KEY_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | The App Store Connect notarization key and identifiers. CI writes the key privately to a temporary `.p8` file and removes it afterward. |
   | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | A supported Authenticode signing certificate as base64 `.pfx` and its password. |

   Signing requires valid distribution identities. If the chosen Windows
   certificate requires hardware or a cloud signing service, adapt the signing
   job to that provider before enabling the channel; do not disable signature
   verification to make an unsigned installer pass. Keep the Mac team and
   Windows publisher consistent across releases. No accounts or certificates
   are purchased or created by this change.

4. Prove the release flow using two signed versions on test machines before
   giving the first signed installer to agents. The old manually installed
   preview cannot bootstrap its own signed update channel; install the initial
   signed release once.

The prepared workflow uses standard GitHub Pages URLs. A custom update host can
use the same generic HTTPS feed, but its upload and publication steps must be
adapted and tested. The app never accepts a feed from a user's environment or
from an unsigned preferences setting.

## Publishing later versions

1. Change the package and lockfile version to a higher stable version and merge
   the reviewed code. Ordinary commits do not publish an update.
2. Push the matching `vX.Y.Z` tag or run **Signed desktop release** manually with
   that version selected. Its preflight rejects missing secrets, a version
   mismatch, a private binary repository or an uninitialised Pages branch.
3. The workflow builds signed Mac universal DMG **and ZIP**, Windows x64 NSIS
   and Windows ARM64 NSIS packages. It checks OS signatures and the packaged
   feed/publisher settings. The ZIP is required by the Mac updater.
4. It validates manifest hashes, uploads a complete binary release, makes that
   release public, and then advances all three update feeds in one Pages commit.
   Older versions keep working if publication fails before that final step.

The feeds are separated as `mac/universal/latest-mac.yml`,
`win/x64/latest.yml` and `win/arm64/latest.yml`. Windows architectures therefore
never overwrite one another's manifest. Published binary files are immutable
for that version; fixes and rollbacks use a higher patch version.

### Recovering a failed publication

Use **Re-run failed jobs** so that publication uses the original successfully
signed artifacts, retained for fourteen days. Rebuilding a signed version can
change its bytes and is not a valid replacement for a published installer.

- If the release is already public but the Pages push failed, the publish job
  downloads the existing assets and verifies their names and SHA-512 hashes
  against the original workflow artifacts. It can then advance the feed without
  replacing a published binary. A mismatch stops publication and requires a new
  version.
- If an interrupted upload left an **unpublished draft**, confirm it is still a
  draft with `gh release view vX.Y.Z --repo owner/binary-repository --json isDraft`.
  Delete only that failed draft with
  `gh release delete vX.Y.Z --repo owner/binary-repository --yes`, then rerun the
  failed publish job using the retained artifacts. Never delete a public release
  that agents may already be using. If the retained artifacts have expired,
  create a new patch release instead.

## Release acceptance still required

On both Mac and Windows, install signed version A with fictional records and
local AI settings, publish signed version B, close A and launch it again. Check
automatic download/relaunch, the displayed version, unchanged records and
working AI. Repeat offline, with a blocked feed, and with a deliberately corrupt
test artifact on an isolated test feed. Check that a second user cannot change
the installed release's feed or trusted publisher. Run install/update/uninstall
checks for both Windows architectures on appropriate test hardware.

The automated tests exercise update decisions, cancellation, delayed events,
signature-failure handling, native Mac staging, package trust configuration,
manifest hashes and workflow shell syntax. They do not replace this signed
two-version installation test. No release has been published by this build.

Implementation follows the official [electron-builder auto-update guide](https://www.electron.build/auto-update/)
and [Windows signature-verification configuration](https://www.electron.build/v26/docs/win/).
