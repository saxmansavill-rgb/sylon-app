# Team setup and invitation email

The hosted platform needs its own private PostgreSQL registry, public HTTPS origin,
operator setup code and `SYLON_SECRET_KEY` before agents connect. Set
`SYLON_TEAM_ONBOARDING=1` to enable public account and team setup. This does not
provision any third-party account or send mail by itself.

An owner creates a verified account, connects a Supabase **session pooler on port
5432**, verifies a small AI request and names the team. The same pending team UUID
is retained throughout setup. Closing and reopening Sylon resumes at the first
incomplete step. Database credentials are encrypted in the platform registry;
ordinary members receive neither database credentials nor the AI API key.

Email account creation sends a verification link first. The user chooses a
password after proving mailbox access. Passwords use the existing salted scrypt
hash, secure sessions and sign-in throttling. Invited new members can create their
password directly from the emailed one-time invitation. Existing members sign in
with its exact recipient email. A successful join lands on the invited team and
skips owner setup. Last selected accessible teams survive later sign-ins.

## Gmail sender on free hosting

Render Free blocks outbound SMTP ports 465/587. Use the Gmail HTTPS API transport
on port 443 there, rather than a Gmail app password. All sender credentials belong
to the backend operator; agents are never asked to connect their inboxes for team
invitation delivery.

The confirmed pilot sender is **sylonsystems@gmail.com**. Configure server secrets:

- `SYLON_SMTP_USER=sylonsystems@gmail.com` (also selects the exact Gmail API sender).
- `SYLON_GMAIL_CLIENT_ID` and `SYLON_GMAIL_CLIENT_SECRET` for the sender OAuth client.
- `SYLON_GMAIL_REFRESH_TOKEN` obtained after the sender explicitly grants offline
  access to `https://www.googleapis.com/auth/gmail.send`, `openid` and `email`.

Enable the Gmail API in the operator's Google Cloud project. Use a separate
sender authorization from ordinary user Google sign-in. The OpenID email scope
is used only to verify that the token belongs to the configured sender before
every send. The application does not read inboxes or request Gmail read/delete
permissions. Store the refresh token/client secret only in the hosting secret
settings; never in Git, installer metadata, renderer storage or support logs.

Google's external OAuth **Testing** mode normally expires refresh tokens after
seven days when Gmail scopes are present. Add the sender as a test user and
reconnect it when required during the pilot. Wider distribution needs the
appropriate Google consent-screen publishing and scope-verification work; do not
claim the test grant is a permanent production connection.

On a host that permits SMTP, the optional fallback is
`SYLON_SMTP_PASSWORD` with the confirmed Gmail account's app password. The fixed
SMTP endpoint uses TLS verification. This option is not the Render Free recipe.
An optional separately configured Resend sender is also supported through
`SYLON_RESEND_API_KEY` and `SYLON_MAIL_FROM`; it is not required for this pilot.

## Google user sign-in

Set `SYLON_GOOGLE_CLIENT_ID` and `SYLON_GOOGLE_CLIENT_SECRET` for the user sign-in
web client. Register the exact public callback:

```
https://YOUR-SYLON-HOST/api/auth/google/callback
```

User sign-in requests only `openid email profile`, never Gmail permissions.
Google ID tokens are verified with Google's library, plus issuer, audience,
nonce, expiry and verified email checks. A non-Gmail address without a verified
Google Workspace hosted-domain claim uses email verification instead.

Desktop sign-in opens the system browser. Native main retains a private verifier
and polls the server for a one-use completion. The renderer never receives the
verifier, OAuth secret or Sylon session token. Native main installs only the
verified same-origin HttpOnly session cookie. If Google credentials are absent,
the Google option is hidden and email sign-in remains available when sender mail
is configured.

## Download and invitation links

Set `SYLON_MAC_INSTALLER_URL` and `SYLON_WINDOWS_INSTALLER_URL` to real public HTTPS
downloads after the matching installers are built. Do not substitute a private
source repository token or an inaccessible CI artifact URL. Until downloads are
configured, the email truthfully offers its browser invitation link instead.

Invitation links carry a random, expiring token in a URL fragment, not a server
query string. The server hashes the redemption token and keeps its resend copy
encrypted. The invite is bound to one team, recipient email and allowed role;
acceptance is atomic and single-use. Revocation invalidates the link immediately.
Owner/admin permissions control creation and copying; only owners can invite or
manage admin invitations.

Application retries reuse a stable invitation and delivery ID. Gmail SMTP/API
cannot guarantee exactly-once delivery after a lost provider acknowledgement, so
an uncertain send is not automatically repeated. The owner can explicitly resend
the same private link or copy it. A provider acceptance is called sent; it is not
a claim that the recipient opened or received it. Missing sender configuration
never returns a fake email success.

## Validation

The focused tests use fictional accounts and injected email/Google transports.
They cover setup ordering/resume and encryption, verified registration, joined
team landing, role boundaries, revoke/replay, stable invitation retries, honest
send failures, Google state/nonce and native verifier exchange. They do not prove
live Gmail delivery or live Google OAuth until the operator credentials are
configured and a controlled recipient is explicitly approved.

Official references: [Google OAuth](https://developers.google.com/identity/protocols/oauth2/),
[Gmail send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send),
[OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect),
[UserInfo](https://developers.google.com/identity/openid-connect/reference),
[Render Free](https://render.com/docs/free).
