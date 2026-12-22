# Team setup and invitation email

The hosted platform needs its own private PostgreSQL registry, public HTTPS origin,
operator setup code and `SYLON_SECRET_KEY` before agents connect. Set
`SYLON_TEAM_ONBOARDING=1` to enable public account and team setup. This does not
provision any third-party account or send mail by itself.

An owner creates a verified account, connects a Supabase **session pooler on port
5432** and names the team. AI is optional and is not part of setup: afterwards,
**Configure your AI** offers no AI, a per-computer LM Studio model or one OpenAI
API key for the team. The same pending team UUID
is retained throughout setup. Closing and reopening Sylon resumes at the first
incomplete step. Database credentials are encrypted in the platform registry;
ordinary members never receive database credentials. See [local AI](local-ai.md)
and [API-key AI](hosted-ai.md).

Email account creation sends a verification link first. The user chooses a
password after proving mailbox access. Passwords use the existing salted scrypt
hash, secure sessions and sign-in throttling. A team invitation grants membership,
not ownership of a global account. Invited new members independently verify their
own mailbox or Google identity before joining. The invitation is kept encrypted
through email verification; its recipient cannot be replaced by the browser.
Existing verified members sign in with its exact recipient email. A successful join lands on the invited team and
skips owner setup. Last selected accessible teams survive later sign-ins.

Accounts created by the old invitation-only path cannot authenticate in managed
setup until independently verified. Mailbox verification replaces any unproved
password; Google verification clears such passwords and invalidates old sessions.
Ordinary verified accounts keep their existing password when linking Google.

## Agency owners

The owner of an agency is its **principal**, and there is always exactly one. The principal can change the team
setup, reconnect the database, make admins and close the agency.

### Hand the agency to someone else

Use this when someone set Sylon up for the principal, or the principal is leaving. **Agency settings**, under Members,
**Hand over the agency**. Only the principal sees it.

1. The new principal joins the agency first. An invitation that has not been accepted does not count.
2. Choose them, type the agency name and enter your password. With Google only, you must have signed in within the last
   10 minutes.

What changes, all at once:

- the person you chose becomes the principal and you become an admin;
- records, teams and branches stay as they are;
- listings with no listing agent (saved before listing agents existed) show the new principal;
- admin invitations you sent that are still open stop working, because only the principal makes admins;
- both people's open pages update without signing out.

The agency's activity records who handed it to whom, and the new principal gets a notification in the desktop app and a
message in Sylon. No email is sent. Only the new principal can hand it back.

**The Supabase account is separate.** Sylon cannot share or transfer it, and never shows the database password. Share or
transfer the project in Supabase.

API: `GET /api/agency/hand-over` (principal only) lists who can take over and what will change. `POST
/api/agency/hand-over` takes `{ to, name, password }`.

## Connect your Supabase database

The agency's records are kept in the agency's own free Supabase account. Only the
team owner does this, once. Invited members skip it and never see the database or
its password. The step in Sylon shows these as numbered items the owner can tick:

1. Create a free Supabase account and a new project. Keep the **database password** you choose for the project.
2. In your project, select the green **Connect** button in the top bar.
3. Change **Method** from **Direct connection** to **Session pooler**. Keep the format set to **URI**.
4. Copy the connection string that starts with `postgresql://`.
5. Paste it into Sylon, type your **database password** (not your Supabase account password), then choose **Connect and verify**.

A drawing on the step shows where Connect, Session pooler and the URI sit. It is
labelled as an illustration, not a picture of Supabase's screen. These labels have
not been checked against Supabase's current screens.

The owner can close Sylon and come back: the account remembers the step, and the
ticks are saved on that device. Nothing pasted is stored in the browser.

Sylon puts the password into the URI's placeholder, including passwords containing
punctuation. A complete URI containing the real encoded password is still accepted.
Never paste either field into support chat.

### Messages while pasting

Checked in the browser before anything is sent. The server applies its own rules
again. Spaces and quotation marks around the URI are removed for the owner by both,
so they are not reported.

| Pasted | Message asks the owner to |
| --- | --- |
| A `psql` command, or a `DATABASE_URL=` line | Paste only the URI starting with `postgresql://` |
| Direct connection (`db.….supabase.co`) | Change Method to Session pooler |
| Transaction pooler (port 6543) | Choose Session pooler (port 5432) |
| No password, or the placeholder, with the password box empty | Type the database password |

### Messages after Connect and verify

Sylon tells these apart where the database's answer allows it:

- the password was not accepted, or Supabase paused sign-ins after several wrong ones;
- Supabase could not find the project (it cannot say whether it is paused or deleted; the message
  says how to resume a paused one);
- the database is not accepting changes, which a full Supabase project does;
- the address could not be reached;
- no answer in time (a paused project can also look like this);
- the security certificate could not be verified;
- too many open connections, or a database user that cannot create tables.

The messages are fixed text and never include the URI, user name, host or password.
TLS verification and the Session pooler host and port rules are unchanged.

### After a database password reset

If the owner resets the database password in Supabase, Sylon shows **Database
unavailable** as soon as it can no longer use the database. The owner (principal)
sees what is wrong and one field, **New database password**, then chooses **Save
new password**. They do not paste the URI again. Everyone else is told that the
agency's database is unavailable and that the owner needs to reconnect it.

Sylon proves the new password with a separate connection first. A wrong password
changes nothing. Only the password can change this way: a different host, port,
user or database name is refused, because moving records is a migration. If the
workspace is open, new connections use the new password at once; if its writer
connection was lost, or it could not be opened, it opens again.

A dropped connection with an unchanged password needs nobody: the next request
opens the workspace again. After a failed try Sylon waits 15 seconds before the
next one, so open apps do not make Supabase pause sign-ins.
When the server is updated, the new copy takes over each agency's database from
the old one after about a second.

Password creation shows the existing 12–256-character requirement and matching confirmation live; letter/number mixes are optional suggestions rather than a new rule for existing accounts.

Verification and invitation emails include an embedded Sylon logo, branded action and plain-text fallback. The Gmail sender’s account picture is a separate Google account setting; these emails do not change it.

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

### Keep the sender working: take OAuth out of Testing

While the Google Cloud project's OAuth audience is **Testing** (External), the
sender's `gmail.send` refresh token expires **seven days** after it is granted.
Verification and invitation emails then fail until it is reconnected. Ordinary
Google user sign-in is not affected (see below). To stop the weekly expiry, the
project owner does this once:

1. Google Cloud console → **Google Auth Platform → Audience**
   (`console.developers.google.com/auth/audience`) → **Publish app** → confirm.
   The status becomes **In production**.
2. Grant the sender again as `sylonsystems@gmail.com` with the same sender
   client and scopes, the same way the current token was made (for example
   Google's OAuth 2.0 Playground set to use your own client). Google shows an "unverified app" warning because `gmail.send` has not
   been through verification; choose **Advanced → Go to …** once. Copy the new
   refresh token.
3. Replace `SYLON_GMAIL_REFRESH_TOKEN` in the hosting secrets (Render) and
   redeploy. Send a test verification email to confirm.

The new token no longer expires weekly. It still stops working if it is unused
for six months, if the sender's Google password changes or if access is
revoked; repeat steps 2–3 then. Optional, later: **Branding** verification
(homepage and privacy policy on a domain you own, domain verified in Search
Console) shows the Sylon name and logo on Google's screens, and scope
verification for `gmail.send` removes the unverified-app warning. Neither is
needed to stop the expiry. Sylon never requests Gmail read scopes, so no CASA
security assessment applies.

On a host that permits SMTP, the optional fallback is
`SYLON_SMTP_PASSWORD` with the confirmed Gmail account's app password. The fixed
SMTP endpoint uses TLS verification. This option is not the Render Free recipe.
An optional separately configured Resend sender is also supported through
`SYLON_RESEND_API_KEY` and `SYLON_MAIL_FROM`; it is not required for this pilot.

## Email forwarding (inbound enquiries)

Teams forward enquiry email (Gmail, Outlook, portal alerts) to a private
address such as `leads-abc123@YOUR-RECEIVING-DOMAIN`. Sylon never asks for Gmail
read permissions, so no Google restricted-scope review or CASA assessment is
needed. Resend receives the mail:

1. In Resend → Emails → Receiving, copy the `<id>.resend.app` receiving domain
   (or verify a custom receiving domain).
2. Resend → Webhooks → Add webhook: `https://YOUR-SYLON-HOST/webhooks/email`,
   event `email.received`. Copy its signing secret (`whsec_…`).
3. Set `SYLON_INBOUND_EMAIL_DOMAIN`, `SYLON_RESEND_WEBHOOK_SECRET` and
   `SYLON_RESEND_RECEIVING_KEY` (a full-access Resend API key; falls back to
   `SYLON_RESEND_API_KEY`).

Each team then creates its address under Inbox → Channels → Email. Signatures are
checked (five-minute window), emails are fetched once and deduplicated by
Resend's email ID, Gmail's forwarding confirmation code is shown in the dialog,
and anything Sylon cannot read lands in manager review.

## Google user sign-in

Set `SYLON_GOOGLE_CLIENT_ID` and `SYLON_GOOGLE_CLIENT_SECRET` for the user sign-in
web client. Register the exact public callback:

```
https://YOUR-SYLON-HOST/api/auth/google/callback
```

User sign-in requests only `openid email profile`, never Gmail permissions.
Google exempts these basic scopes from Testing-mode limits: anyone can sign in
without being a listed test user, and sign-in does not expire after seven days.
Sylon sessions last as long as Sylon's own session rules allow. Google ID tokens are verified with Google's library, plus issuer, audience,
nonce, expiry and verified email checks. A non-Gmail address without a verified
Google Workspace hosted-domain claim uses email verification instead.

Desktop sign-in opens the system browser. Native main listens only on an ephemeral
127.0.0.1 port and retains a private verifier. After verified Google sign-in, the
server redirects to that fixed loopback callback with an unpredictable, one-use
proof. Native main must exchange both the proof received on the same computer and
its private verifier. Browser OAuth completion alone cannot sign in another
computer, including when someone forwards the start link. The listener validates
the current flow and closes on success, cancellation or timeout. The renderer never receives the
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

Application retries reuse a team-scoped request ID; the server creates a separate
random invitation row ID. Delivery, revocation and retry bookkeeping remain scoped
to the team, including legacy records with duplicate client IDs. Gmail SMTP/API
cannot guarantee exactly-once delivery after a lost provider acknowledgement, so
an uncertain send is not automatically repeated. The owner can explicitly resend
the same private link or copy it. A provider acceptance is called sent; it is not
a claim that the recipient opened or received it. Missing sender configuration
never returns a fake email success.

### When an email fails

Wording is in `src/mail-problems.mjs`. The inviter is told to ask the invited person to check their inbox and spam
folder; someone signing up is told to check their own.

| What Gmail answered | What is said | Sending again |
|---|---|---|
| Nothing readable, or a server error on the send | It could not be confirmed | Only with **Resend email** or **Resend verification email** |
| 429 "(Mail sending)" or `dailyLimitExceeded` | Daily limit, resets within a day | Allowed as it is |
| Other 429 or a rate limit reason | Wait a few minutes | Allowed as it is |
| `invalid_grant`, 401, missing send permission | The sender needs to reconnect its Gmail account | Allowed as it is |
| Any other refusal | Not sent | Allowed as it is |

**Show invite link** gives the inviter the private link. A person without a Sylon account still has to receive a
verification email (or use Google sign-in), so the link alone does not get them in while sending is down.

## Validation

The focused tests use fictional accounts and injected email/Google transports.
They cover setup ordering/resume and encryption, verified registration, joined
team landing, role boundaries, revoke/replay, stable invitation retries, honest
send failures, independent mailbox proof for invitees, Google state/nonce and
same-device native proof exchange, plus stale setup/team-switch rejection. They do not prove
live Gmail delivery or live Google OAuth until the operator credentials are
configured and a controlled recipient is explicitly approved.

Official references: [Google OAuth](https://developers.google.com/identity/protocols/oauth2/),
[Gmail send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send),
[Gmail errors](https://developers.google.com/workspace/gmail/api/guides/handle-errors),
[OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect),
[UserInfo](https://developers.google.com/identity/openid-connect/reference),
[Render Free](https://render.com/docs/free).
