# Definition of done

Anyone can open the Sylon website, choose **Download**, install Sylon on a Mac or Windows computer, and run
it for a whole estate agency or as one agent on their own. No terminal, no database account, no help from us.

## Install

- [ ] One Mac download works on Apple Silicon and Intel Macs; one Windows download works on x64 Windows.
- [ ] CI installs and opens each packaged app before a release can be published.
- [ ] The website says exactly what to click if Mac or Windows shows a security prompt.
- [ ] An installed older version finds the new one.

## One agent

- [ ] First launch asks how Sylon will be used. **Just me** opens a workspace on this computer with no account.
- [ ] The choice can be changed later, and no local records are lost or uploaded by changing it.
- [ ] Leads, contacts, listings, calendar, deals, tasks and reports work offline and survive a restart.

## Whole agency

- [ ] An owner creates an account, names the agency and invites people without needing a database account.
      Connecting the agency's own Supabase database stays available as an advanced choice.
- [ ] Invited members join and see shared records. One agency can never read another agency's records.
- [ ] Roles, branches, listing agents, activity, notifications and agent filters (F3 to F7) are released.

## Quality

- [ ] The full suite passes in CI, including the PostgreSQL and SQLite tests.
- [ ] A fresh-install walkthrough passes for one agent, and for an owner with an invited member.
- [ ] A security review of accounts, invitations and agency separation has no open serious findings.

## Needs the owner

These need a purchase, an account or a go-ahead, so they are tracked separately from the build:

- Publishing the release, deploying the hosted service and updating the website.
- Turning on Sylon-hosted agency storage in production.
- An Apple Developer ID and a Windows signing certificate, which remove the security prompts.
- A paid hosting plan, which removes the wait while the free service wakes up.
