# Back up and restore (Just me)

Records kept by **Just me** live only on one computer. The desktop app can save them to one file and put them back. Agency records are kept online, so none of this shows there or in a web browser.

## Where it is

- **Preferences > Backup:** back up, restore, undo the last restore and show the earlier records.
- **File menu:** Back up my records, Restore from a backup.
- A quiet line on Overview and in Reminders when there are real records and no backup for 14 days. "Remind me next week" puts it off. Example records do not count.

## Using it

**Back up** asks for a password (recommended, at least 8 characters), then where to save. The file is named `Sylon backup YYYY-MM-DD.sylonbackup`. Sylon writes it beside the chosen name as `.partial`, reads the whole file back, and only then gives it its name. A forgotten password cannot be recovered. Without a password, anyone who has the file can read it, including ID copies and FICA documents.

**Restore** shows the date, Sylon version and number of contacts, listings, deals and enquiries before anything changes. The records on the computer are moved to `Records before restore/<date and time>` in Sylon's data folder, never deleted. Those folders stay until you remove them yourself, and they hold the same personal information as the live records.

**A new computer:** back up, copy the file across, install Sylon, choose Just me, then restore. A file made on a Mac opens on Windows and the other way round.

A backup from an older Sylon opens in a newer one. A backup from a newer Sylon is refused until Sylon is updated.

## What is in the file

The record store (`workspace` in `sylon.sqlite`), and the files in `photos/` and `documents/`.

Never in it: sign-in sessions, saved AI keys and AI settings, the key that protects them, lead source key fingerprints (connect a source again after a restore), and anything else in the data folder. A restore keeps the AI settings of the computer it runs on.

## File layout

| Part | Contents |
| --- | --- |
| Magic | `SYLOBAK1` |
| Header length | 4 bytes, big endian |
| Header | JSON: `format` (1), `app` (version), `created`, `protected`, and when protected `kdf`, `iv`, `check` |
| Body | 4 byte manifest length, JSON manifest `{ entries: [{ name, size, sha256 }] }`, then each entry's bytes in order |
| Tail | SHA-256 of everything before it (32 bytes), or the GCM tag (16 bytes) when protected |

The first entry is `records.json` (`meta`, `rows` of `[collection, id, position, json]`, `migrations`). The others are named `photos/<id>` or `documents/<id>`. Nothing is compressed, and the entry sizes must add up to exactly the size of the body.

With a password the body is encrypted with AES-256-GCM, with everything before it authenticated. The key comes from scrypt (N 131072, r 8, p 1, 16 random bytes of salt). The header's `check` tells a wrong password apart from a damaged file. Change `format` when the layout changes.

## How a restore stays safe

1. The file is checked and unpacked into `restore-staging`, and the records are written to a new database and opened once. A problem removes the folder and changes nothing.
2. After the person confirms, the workspace server stops.
3. `restore-journal.json` is written, the live folder is moved aside and the staged folder takes its place.
4. At every start, before anything opens the records, a journal left by a power cut is finished or forgotten, so the records are either the earlier ones or the new ones.

Code: `desktop/backup.mjs` (file, restore, reminder), `desktop/backup-ipc.mjs` (the page only asks; the desktop process chooses every path), `public/backup-ui.js`. Tests: `test/backup.test.mjs`. They need SQLite, so they run in the Electron test run and are skipped by a Node without it.
