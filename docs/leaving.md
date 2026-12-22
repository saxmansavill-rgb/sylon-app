# Downloading records and leaving

How agencies and people take their records and leave the hosted service.

## Download records

Preferences, **Your records**. It works for Just me and in an agency.

| Button | Who | What is in it |
| --- | --- | --- |
| Download records | `workspace.export`: principal and admins, and Just me | One JSON file: listings, contacts, enquiries, chats, tasks, calendar, deals, saved lists, goals, history and the features' own rows. |
| Download contacts (CSV) | `contact.export`: principal, admins and read-only members, and Just me | A spreadsheet of contacts that are not archived. |

The records file leaves out photos and documents themselves, ID and FICA files, private (excluded) chats, private
chat notes, keys, tokens and file fingerprints. The list of members, teams and branches is not in it either.

In the spreadsheet a phone number reads `(+27) 82 123 4567`, so Excel keeps it as text. Text that starts like a
formula is prefixed with `'`. The file can be imported again.

## Close this agency

Agency settings, at the bottom. The owner (principal) only. The owner types the agency's exact name and their
password. Someone who signs in with Google only must have signed in within the last 10 minutes. The same button is
on the "Database unavailable" screen, so a lost database never traps an owner.

What happens, in one change to Sylon's account database:

- every session in the agency ends and its invitations are removed;
- the agency is reduced to its id and the date it closed;
- members keep their accounts and their other agencies.

Then Sylon stops the agency's WhatsApp number, notification streams and database connection, and erases the saved
database connection, WhatsApp and email details and invitation records. If the server stops before that, it
finishes when it next starts. Website forms and webhooks for the agency answer "not found", and nightly backups
skip it.

**Sylon deletes nothing in the agency's own database.** The records stay in the agency's Supabase project until the
agency deletes it. An OpenAI key saved for the agency is stored there too, encrypted with Sylon's key; Sylon no
longer reads it, and the agency should cancel it at OpenAI.

Someone whose only agency closed can still sign in. They reach a page where they can set up a new team, open
another one, delete their account or sign out. An invitation link works as usual.

Closing cannot be undone. An owner who reconnects the same Supabase project to a new team starts empty: the old
records are under the old team's namespace.

## Delete my account

Preferences, **Your account**, on the hosted service. It asks for the same proof as closing.

It is refused while the person is the only owner of an open agency: close it first. There is no way to hand
ownership to someone else yet. A team that was never set up (no database, no one else) is closed along with the
account.

The account is reduced to an identifier and a revocation record: no name, email address, password or Google id.
Every session, membership and pending invitation for that address goes. In each agency the person is treated as a
removed member; their records stay and show "Former member". The same email can sign up again as a new person.

## Backups

Encrypted backups cannot be edited. A closed agency and a deleted account are left out of new backups, and older
runs are deleted after `SYLON_BACKUP_KEEP_DAYS` (30). The newest three runs are always kept, so if backups stop for
a long time, the old copies last until new runs succeed.

## Limits

- Closing and deleting need team setup (`SYLON_TEAM_ONBOARDING=1`). The older pilot uses
  `scripts/delete-pilot-workspace.mjs`.
- A personal workspace made before team setup was switched on is not removed by deleting the account.
