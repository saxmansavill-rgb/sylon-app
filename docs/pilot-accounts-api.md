# Pilot accounts and workspaces

Pilot mode gives each invited agent one private workspace. The existing local
demo stays available in demo mode, and pilot workspaces start empty. Pilot
records and photos live under `.data/pilot/workspaces/<workspaceId>/`, or the
equivalent under `SYLON_DATA_DIR`. Run a single server process per data directory.

## Start a local pilot

Set a random operator token and run the app. For a real pilot, set
`SYLON_PUBLIC_ORIGIN` to the exact public HTTPS origin and terminate TLS at a
reverse proxy. The app stays bound to loopback and uses Secure session cookies
when that origin is configured. The default demo is for local use.

```sh
export SYLON_MODE=pilot
export SYLON_PILOT_ADMIN_TOKEN="$(openssl rand -hex 32)"
npm start
```

The operator can create an invitation from a second terminal that has the same
operator token available. Send the invite link privately to the intended agent.

```sh
curl --fail-with-body http://127.0.0.1:4317/api/pilot/invites \
  -H "Authorization: Bearer ${SYLON_PILOT_ADMIN_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data '{"email":"agent@example.test"}'
```

Use the returned `token` in `http://127.0.0.1:4317/#invite=<token>` for local
testing or `https://<pilot-host>/#invite=<token>` for the hosted pilot. The app
removes the fragment from the address bar before submitting it. Invitations
expire after 72 hours and can be used once. Reissuing a pending invitation for
the same email invalidates its previous token.

## Browser session contract

| Route | Input | Response |
| --- | --- | --- |
| `GET /api/session` | Session cookie when signed in | `{ mode, account, expiresAt }` |
| `POST /api/session/accept-invite` | `{ token, name, password }` | Session response and cookie |
| `POST /api/session/sign-in` | `{ email, password }` | Session response and cookie |
| `POST /api/session/sign-out` | Session cookie | Signed-out response and cleared cookie |

`account` is `{ id, email, name, workspaceId }` when signed in, and `null`
otherwise. `expiresAt` is an ISO timestamp or `null`. Pilot sessions expire 12
hours after sign-in. The session cookie is HttpOnly and SameSite Strict.
Passwords are salted and hashed, and passwords for new accounts must contain
12 to 256 characters. A bad sign-in returns 401. Rate limiting returns 429.

Once signed in, all workspace requests use the session cookie. Browser AJAX
requests also send `X-Sylon-Workspace` with the last authenticated workspace
ID. The server uses the session as the authority and returns 401 if the
header names a different workspace. This protects a stale tab when the user
changes accounts in another tab. Photos use the cookie. The UI discards
workspace caches in pilot mode and handles 401 by returning to sign-in.

`GET /api/workspaces/<workspaceId>/export` downloads that agent's saved
workspace as JSON. A different signed-in workspace receives 404. The export
includes record data, photo references and activity. Date-range activity is available at `/api/activity` and `/api/activity.csv`. Both use the signed-in workspace and can be filtered by agent ([Activity by agent](activity.md)).

## Operator routes

These routes use the server's operator token as `Authorization: Bearer …`.
Keep the token outside browser code. A signed-in agent cannot use it via their
session.

- `POST /api/pilot/invites` with `{ email }` returns `{ token, email, expiresAt }`.
- `GET /api/pilot/accounts` returns account IDs, names, email addresses, workspace
  IDs and revocation status.
- `POST /api/pilot/accounts/<accountId>/revoke` disables sign-in, ends all
  existing sessions, and stops accepting WhatsApp events for that workspace.
  Revocation preserves saved data for the operator's retention process.

## Workspace WhatsApp settings

If testing WhatsApp, set `SYLON_PILOT_WHATSAPP_FILE` to an operator-managed
private JSON file keyed by workspace ID. Each entry has its own
`WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, and
`WHATSAPP_VERIFY_TOKEN`. `WHATSAPP_ACCESS_TOKEN` and
`WHATSAPP_GRAPH_VERSION` enable sending. Set `WHATSAPP_AUTO_REPLY` to `"1"`
to enable routine automatic replies on that workspace’s WhatsApp Business
number. Restart after changing the file. Two workspaces cannot share a phone ID.

The pilot callback is `/webhooks/whatsapp/<workspaceId>`. The callback
validates the signature and the configured phone ID before storing messages.
The old unscoped callback is available in demo mode only. The workspace API
returns connection status flags, with credentials kept server-side. Pilot agents
confirm dedicated use in the setup screen before intake. The connection API
at `POST /api/whatsapp/connection` accepts `connect`, `disconnect`, or
`coverage` actions. A connect requires both `dedicatedWorkNumber` and
`noticeAccepted` to be true. Coverage also requires a signed inbound test
event and a server opt-in. See [pilot operations](pilot-operations.md).
