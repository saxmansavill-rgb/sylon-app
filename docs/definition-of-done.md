# Definition of done

Anyone can open the Sylon website, choose **Download**, install Sylon on a Mac or Windows computer, and run
it for a whole estate agency or as one agent on their own. No terminal and no help from us.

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

- [ ] An owner creates an account, connects the agency's own free Supabase database by following the steps on screen,
      names the agency and invites people. Members never see the database step.
- [ ] Invited members join and see shared records. One agency can never read another agency's records.
- [ ] Roles, branches, listing agents, activity, notifications and agent filters (F3 to F7) are released.

## Quality

- [ ] The full suite passes in CI, including the PostgreSQL and SQLite tests.
- [ ] A fresh-install walkthrough passes for one agent, and for an owner with an invited member.
- [ ] A security review of accounts, invitations and agency separation has no open serious findings.

## Going live

- [ ] Version 2.5.0 is published, the hosted service runs it, and the website matches it.

## Decided against

- Paid signing: no Apple Developer ID or Windows certificate. Mac and Windows show a security prompt the first time,
  and the website explains what to click.
- Sylon-hosted agency storage: each agency keeps its own Supabase database.
