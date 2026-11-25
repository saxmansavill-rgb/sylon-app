# Sylon Systems desktop preview

Open the Mac disk image and drag **Sylon Systems** into Applications. On Windows, open **Sylon Systems Setup** to install for your Windows user. The installers include the runtime and workspace server. The first launch opens an empty workspace.

Listings, people, leads, notes, tasks, deals and other local records work offline. Photos and deal PDFs also stay on this computer. On macOS, the records are in `~/Library/Application Support/Sylon Systems/workspace`. On Windows, they are in `%APPDATA%\Sylon Systems\workspace`. Quit the app before backing up that directory. Keep the whole folder together, including the photos and documents subfolders.

The preview uses the existing local JSON store, which requires no database install or subscription. The shared database decision and migration are tracked in [#97](https://github.com/saxmansavill-rgb/sylon-app/issues/97). Cloud sign-in, shared agency access, and live WhatsApp and email remain separate from this preview. The browser build still uses the same UI and server code.

## Build from source

To explore a populated agency, open **Profile → Preferences → Demo workspace →
Add demo records**. The [demo guide](demo-workspace.md) describes the fictional
records and questions to try.

The [automatic update guide](automatic-updates.md) covers the signed release
channel and startup download/install flow. The local preview has updates off
until the one-time signing and hosting setup is complete.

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

Use a Mac for the universal disk image and a Mac or Windows build host for the Windows installer. Desktop development uses its own user-data folder. Keep signing credentials in the build environment. The local preview artifacts lack production signing and macOS notarization. Install, update, and uninstall verification on Windows, and signing and notarization for wider distribution, remain in [#91](https://github.com/saxmansavill-rgb/sylon-app/issues/91).
