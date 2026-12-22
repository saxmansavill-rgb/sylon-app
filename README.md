# Sylon Systems

Sylon is one app for South African estate agents: enquiries, contacts, listings, viewings, deals and follow-ups. Use it alone on one computer, offline and without an account, or with your whole agency.

## Download and install

- **[Download for Windows PC (x64)](https://github.com/saxmansavill-rgb/sylon-app/releases/latest/download/Sylon-Systems-Windows-x64-Setup.exe)**
- **[Download for Mac (Apple Silicon and Intel)](https://github.com/saxmansavill-rgb/sylon-app/releases/latest/download/Sylon-Systems-mac.dmg)**

These links always fetch the newest release. Older versions are on the [releases page](https://github.com/saxmansavill-rgb/sylon-app/releases).

1. Download the installer for your computer using a link above.
2. **Windows:** open the `.exe` and install. **Mac:** open the `.dmg` and drag **Sylon Systems** into **Applications**.
3. Open **Sylon Systems** and choose **Just me** (this computer, no account) or **My agency** (shared with your team).

The [guide](https://sylonsystems.neocities.org/guide.html) shows each step with pictures, including the security prompt. What is new is on the [releases page](https://github.com/saxmansavill-rgb/sylon-app/releases).

The installers include the runtime. You do not need Node.js to use the app.

**Pilot note:** Windows builds are unsigned; Mac builds are ad-hoc signed and not notarized. Security prompts may appear.

**Updates:** from 2.2.0, Sylon checks for a new version each time it opens and when the window is refreshed. Windows downloads and installs it; Mac offers the download. Builds before 2.2.0 have updates off, so install 2.2.0 once by hand. See [pilot updates](docs/pilot-updates.md).

## Look around with example records

1. Choose **Just me** the first time Sylon opens.
2. On **Overview**, add the example records.
3. Remove them again from the note at the top of Overview. Anything you added or changed stays.

The examples are fictional and stay on your computer. See the [demo guide](docs/demo-workspace.md).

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
