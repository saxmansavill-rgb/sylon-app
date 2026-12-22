# Sylon Systems desktop preview

Open the Mac disk image and drag **Sylon Systems** into Applications. On Windows, open **Sylon Systems Setup** to install for your Windows user. The installers include the runtime and workspace server.

## First launch

Sylon asks one question and saves the answer:

- **Just me** opens a workspace on this computer. No account, and it works offline.
- **My agency** opens the online service to sign in, create an agency or join with an invitation. A build without its own service (`sylonServiceOrigin`) asks for a workspace address instead.

Closing the screen without choosing asks again next time. Computers that already have a saved choice, a local workspace or an earlier online sign-in are not asked.

Change it later under **File > Workspace connection**. The same two choices are there, and an agency that runs its own server enters its address under **Advanced**. Switching never deletes, uploads or overwrites the records saved on this computer.

Listings, people, leads, notes, tasks, deals and other local records work offline. Photos and deal PDFs also stay on this computer. On macOS, the records are in `~/Library/Application Support/Sylon Systems/workspace`. On Windows, they are in `%APPDATA%\Sylon Systems\workspace`. For Just me, **Back up my records** (Preferences, or the File menu) saves everything in one file while the app is open: see [backup.md](backup.md). If you copy that directory by hand instead, quit the app first and keep the whole folder together, including the photos and documents subfolders.

Local mode keeps records in one SQLite file (`sylon.sqlite`, one row per record) in the app's data folder, using the SQLite built into the runtime, so it needs no database install or subscription. A local workspace saved by an earlier version converts on first start, and its JSON file is kept beside it as `<name>.pre-sqlite.json`. A runtime without built-in SQLite keeps using the JSON files. Connected mode signs into the shared HTTPS service and uses the team’s online PostgreSQL records. See [connected pilot](connected-pilot.md). In connected mode, closing the window keeps Sylon running in the system tray (menu bar on a Mac) for [desktop notifications](notifications.md); quit from the tray icon. Switching modes preserves the local workspace and model settings; it does not upload local records. The browser build uses the same shared UI and records. Each desktop runs its own optional LM Studio model. Phones and browsers do not relay AI to another computer.

## Build from source

To explore a populated agency, open **Profile → Preferences → Demo workspace →
Add demo records**. The [demo guide](demo-workspace.md) describes the fictional
records and questions to try.

Pilot installers update from the latest public GitHub release: see
[pilot updates](pilot-updates.md). The [automatic update guide](automatic-updates.md)
covers the future signed channel. Development runs and local previews never
check for updates.

The desktop assistant supports a downloaded LM Studio model. Connect it in
**Profile → Preferences → Sylon AI**. See [local AI setup](local-ai.md) for the
server setup, record scope and disconnection behaviour.

Use Node 24 and npm for the desktop build. The web server still supports Node 20.

```sh
npm ci
npm test
npm run desktop
npm run desktop:mac
npm run desktop:win
```

Use a Mac for the universal disk image and a Mac or Windows build host for the Windows installer. `npm run desktop:mac:pilot` builds the pilot channel's disk image for Apple Silicon and Intel, and `node scripts/check-mac-installer.mjs` mounts it, checks both architectures and the ad-hoc signature, and opens the app with a temporary data folder (also under Rosetta when it is installed). The check needs Node 22 or later. If signing fails with “resource fork, Finder information, or similar detritus not allowed”, the checkout is in an iCloud-synced folder: add `-- --config.directories.output=<a folder outside it>` to the build command and pass that disk image's path to the check. Pull requests and pushes to `main` and `staging` run the default, SQLite and PostgreSQL test suites. Desktop development uses its own user-data folder. Keep signing credentials in the build environment. The local preview artifacts lack production signing and macOS notarization. Install, update, and uninstall verification on Windows, and signing and notarization for wider distribution, remain in [#91](https://github.com/saxmansavill-rgb/sylon-app/issues/91).
