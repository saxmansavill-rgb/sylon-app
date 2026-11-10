# Sylon Systems

Local V1 of a workspace for real estate agents. Track listings, log conversations and follow-ups, and ask Sylon for a briefing or a draft reply.

## Run on your Mac

With Node.js 20 or later installed, run these from the project folder.

```sh
npm start
```

Open [the workspace](http://127.0.0.1:4317). No dependencies, accounts or keys are required. Stop the server with Control-C. Set `PORT` to run on another port.

## Try it

1. Open **Listings** and create a property or update a listing's status.
2. Open **Conversations**, log an enquiry, link it to the property and set a follow-up date.
3. In **Sylon assistant**, ask for follow-ups or enter the contact's full name to retrieve the saved notes. Try “Draft a reply for [full contact name].”

The workspace starts with fictional demo records. Changes are saved locally in `.data/workspace.json`, which Git ignores. The two collaborators will each have their own workspace data. Sylon's chat transcript lasts for the current browser session until the page is reloaded. Use fictional records while developing.

## Architecture

- `public/` serves the workspace and calls the local HTTP API.
- `src/server.mjs` validates listing and conversation writes and serves the API and interface over loopback.
- `src/store.mjs` seeds the workspace and saves serialized updates with an atomic file replacement. Run one server per data directory. Set `SYLON_DATA_DIR` to use a separate data folder.
- `src/assistant.mjs` exports a demo provider. Its `answer({ question, workspace })` contract receives a detached snapshot and returns plain text. The assistant endpoint uses the latest saved snapshot for each question. A future provider can implement that contract once the model and data handling are decided.

V1 has no external model, shared accounts, live inbox integrations, message sending or deployment. The assistant uses simple matching and reply templates. Listing and conversation records can be added and edited.

Run `npm test` to check the local API, persistence and assistant context.

## Rich listing backend

The API also supports optional property details and one locally uploaded photo per
listing. See [the listing API contract](docs/listing-api.md) for field names,
validation, upload flow, and responses. The listing form edits core fields and an
optional Property24 link; it preserves other details and photos saved through the
API. Saved links appear as “View on Property24” below the listing. Clear the link
field and save to remove it. Richer field/photo form wiring remains with issue #4.
Uploads are saved beneath the ignored `.data/`
directory. No API keys or additional dependencies are required.
