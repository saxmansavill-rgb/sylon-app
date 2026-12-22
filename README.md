# Sylon Systems

Sylon helps real estate agents manage leads, listings, conversations and follow-ups, with an optional local AI assistant.

## Download and install

- **[Download for Windows PC — x64](https://github.com/saxmansavill-rgb/sylon-app/releases/latest/download/Sylon-Systems-Windows-x64-Setup.exe)**
- **[Download for Mac — Apple Silicon and Intel](https://github.com/saxmansavill-rgb/sylon-app/releases/latest/download/Sylon-Systems-mac.dmg)**

These links always fetch the newest release. Older versions are on the [releases page](https://github.com/saxmansavill-rgb/sylon-app/releases).

1. Download the installer for your computer using a link above.
2. **Windows:** open the `.exe` and install. **Mac:** open the `.dmg` and drag **Sylon Systems** into **Applications**.
3. Open **Sylon Systems**. Sign in or create an account for a shared team workspace, or try the local demo below.

The installers include the runtime. You do not need Node.js to use the app.

**Pilot note:** Windows builds are unsigned; Mac builds are ad-hoc signed and not notarized. Security prompts may appear.

**Updates:** from 2.2.0, Sylon checks for a new version each time it opens and when the window is refreshed. Windows downloads and installs it; Mac offers the download. Builds before 2.2.0 have updates off, so install 2.2.0 once by hand. See [pilot updates](docs/pilot-updates.md).

## Try the demo without an account

1. In the app menu, choose **File → Workspace connection… → Use this computer**.
2. Open **Profile → Preferences → Demo workspace → Add demo records**.
3. Explore **Leads & contacts**, **Listings**, **Inbox**, **Calendar**, **Deals** and **Reports**.

Demo records are fictional and are added without resetting existing records. This local workspace stays on your computer; switching online does not upload it. See the [demo guide](docs/demo-workspace.md) for examples.

## Optional AI

AI is optional. Open **Profile → Preferences → Sylon AI → Configure your AI** and choose one:

- **No AI**: saved records and reply templates only.
- **Local model**: install [LM Studio](https://lmstudio.ai/), download a suitable model, start its local server, then connect it. Free, runs on that computer, no API key. See [local AI setup](docs/local-ai.md).
- **API key**: an owner or admin adds an OpenAI key for the whole team, browser included. Allowed facts are sent to OpenAI, with monthly and daily limits. See [API-key AI](docs/hosted-ai.md).

## Shared team workspace

Create an account in the app and follow the guided setup. The team owner connects the team's online Supabase database, names the team and invites members. Members sign in and join without entering database credentials.

Shared records are also available in the [browser workspace](https://sylon-pilot.onrender.com). Browser and phone sessions need an internet connection; local AI requires the desktop app on that computer.

See [account and team setup](docs/team-onboarding.md) and the [connected pilot guide](docs/connected-pilot.md).

## For developers

Use **Node.js 24** and npm. From the cloned repository:

```sh
npm ci
npm start
```

Open [the local development workspace](http://127.0.0.1:4317). Stop it with Control-C.

```sh
npm test          # Application checks
npm run desktop  # Desktop development app
```

Development uses fictional records. Keep credentials and workspace data out of Git.

- [Desktop builds and installation](docs/desktop.md)
- [Hosting, storage and deployment](docs/connected-pilot.md)
- [Local AI architecture and access rules](docs/local-ai.md)
- [Signing and automatic-update setup](docs/automatic-updates.md)
- [Pilot operations](docs/pilot-operations.md)
