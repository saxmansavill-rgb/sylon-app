# Definition of done

Anyone can open the Sylon website, choose **Download**, install Sylon on a Mac or Windows computer, and run
it for a whole estate agency or as one agent on their own. No terminal and no help from us.

## Install

- [x] One Mac download works on Apple Silicon and Intel Macs; one Windows download works on x64 Windows.
- [x] CI installs and opens each packaged app before a release can be published.
- [x] The website says exactly what to click if Mac or Windows shows a security prompt.
- [x] An installed older version finds the new one.

## One agent

- [x] First launch asks how Sylon will be used. **Just me** opens a workspace on this computer with no account.
- [x] The choice can be changed later, and no local records are lost or uploaded by changing it.
- [x] Leads, contacts, listings, calendar, deals, tasks and reports work offline and survive a restart.

## Whole agency

- [x] An owner creates an account, connects the agency's own free Supabase database by following the steps on screen,
      names the agency and invites people. Members never see the database step.
- [x] Invited members join and see shared records. One agency can never read another agency's records.
- [x] Roles, branches, listing agents, activity, notifications and agent filters (F3 to F7) are released.

## Quality

- [x] The full suite passes in CI, including the PostgreSQL and SQLite tests.
- [x] A fresh-install walkthrough passes for one agent, and for an owner with an invited member.
- [x] A security review of accounts, invitations and agency separation has no open serious findings.

## Going live

- [x] Version 2.6.1 is published, the hosted service runs it, and the website matches it.

## Decided against

- Paid signing: no Apple Developer ID or Windows certificate. Mac and Windows show a security prompt the first time,
  and the website explains what to click.
- Sylon-hosted agency storage: each agency keeps its own Supabase database.

## How this was checked for 2.6.0

- The full suite ran on the release copy in all three forms (standard, PostgreSQL and SQLite), and runs again in CI.
- An automated walkthrough acted as a new customer: a fresh start alone, and an owner inviting a member, against local
  test databases. A real Supabase project and a Windows install were tried by hand on an earlier version.
- The security review covered sign-in, invitations, roles, agency separation, imports, backups and uploads.
- After the release, version 2.5.0's own update check read the public release and offered 2.6.0 for Mac and Windows. The
  update itself was not installed on a Windows computer.
- Not checked: a backup moved between a Mac and a Windows computer, a screen reader, a printer, and an iPhone or Android
  phone in the hand (phone layouts were checked at phone sizes in a desktop browser).

## How 2.6.1 was checked

- The full suite ran in all three forms on the released commit, before the hosted service and the installers used it.
- The installers were installed and opened on Windows and Mac machines in CI. The update check of 2.6.0 reads the public
  release and offers 2.6.1 for both.
- Every public file on the hosted service and the website was compared with the released commit.
- Records made in 2.6.0 opened in 2.6.1 and again in 2.6.0 with nothing changed. Backup archives are different: those
  made by 2.6.1 need 2.6.1 or later to restore.
- Phone layouts were also checked in WebKit, the engine iPhones use, at iPhone size.
- Not checked on release day: the new photo backup against the real backup storage, which first runs that night.
