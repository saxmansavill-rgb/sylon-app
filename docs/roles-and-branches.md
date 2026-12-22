# Branches and roles

An agency has one or more branches. Every member and every team belongs to a branch. Each member has one of six roles, and the server checks every request against a single permission table in `src/permissions.mjs`.

## Branches

| Field | Notes |
| --- | --- |
| Name | Required, up to 100 characters. |
| Trading name | Optional. The name the branch trades under. |
| FFC number | Optional. Letters, numbers, spaces and `. / -`. A branch that trades under its own name needs its own FFC. |
| Address, phone | Optional. |
| Managers | Members of that branch. Usually its branch managers. |

- Open **Agency settings → Branches**. The principal and admins can add and remove branches. Branch managers can edit their own branch.
- A branch can only be removed once it has no members or teams. Move them first.
- Invites name a branch. People who accept join that branch.

## Roles

| Role | In short |
| --- | --- |
| Principal | Runs the agency. Does everything, including setup and making admins. There is one principal per agency, who can [hand it over](team-onboarding.md#agency-owners). |
| Admin | Does everything except agency setup, across every branch. |
| Branch manager | Manages their branch: its people, teams, enquiries, routing and reports. |
| Team leader | Works their team's enquiries, tasks, deals and chats, and hands work round the team. |
| Agent | Works their own enquiries, contacts, listings, tasks, deals and chats. |
| Read-only | Sees the whole agency and changes nothing. For compliance or accounts staff. |

- Members can only manage people whose role is below their own. Only the principal makes admins.
- Read-only sees every branch, so only the principal and admins give it out, change it or remove it.
- Branch managers see and manage invitations to their own branch only.
- Outside an agency (desktop, demo, a personal workspace), the one person can do everything.

## Scopes

Each role gets a scope for each action:

| Scope | Reaches records held by |
| --- | --- |
| own | The member. |
| team | Anyone in a team the member is in. |
| branch | Anyone in the member's branch, or a team in that branch. |
| agency | Anyone. |

Record holders, by type:

- **Enquiries**: the agent working it. A pooled enquiry is held by its team. An unassigned enquiry is held by whoever logged it, who can also always see it.
- **Listings**: the listing agent and co-agents.
- **Tasks, deals, appointments, contacts**: their owner. Unowned work is open to everyone.
- **Chats**: the agent holding the chat, or its team.

## Who can do what

`-` means never.

| Action | Principal | Admin | Branch manager | Team leader | Agent | Read-only |
| --- | --- | --- | --- | --- | --- | --- |
| View listings, contacts, logged conversations | agency | agency | agency | agency | agency | agency |
| Create listings, log conversations | agency | agency | agency | agency | agency | - |
| Edit listings, contacts | agency | agency | branch | own | own | - |
| Assign listings and contacts | agency | agency | branch | - | - | - |
| View enquiries, tasks, deals, appointments, chats | agency | agency | branch | team | own | agency |
| Edit enquiries, tasks, deals, appointments, chats | agency | agency | branch | team | own | - |
| Assign enquiries | agency | agency | branch | team | - | - |
| Hand work (tasks, deals) to someone | agency | agency | branch | team | own | - |
| Narrow lists to one agent ([agent filters](agent-filters.md)) | agency | agency | branch | team | own | agency |
| Route enquiries, forward emails, review WhatsApp leads | agency | agency | branch | - | - | - |
| Move chats between teams | agency | agency | branch | - | - | - |
| Deal documents | agency | agency | branch | - | - | agency |
| Activity and report CSVs | agency | agency | branch | - | - | agency |
| Contact and list CSVs | agency | agency | - | - | - | agency |
| Import contacts and listings | agency | agency | - | - | - | - |
| Share saved lists | agency | agency | branch | - | - | - |
| Invite, change roles, remove members, manage teams | agency | agency | branch | - | - | - |
| Move members between branches, add or remove branches | agency | agency | - | - | - | - |
| Routing, work, workflow, channel and AI settings, workspace export | agency | agency | - | - | - | - |
| Agency setup | agency | - | - | - | - | - |

- In an agency, only the agent holding a chat replies in it.
- The app hides the controls a member can't use. Records a member can see but not change open read-only.

## Moving from earlier versions

Workspaces saved before branches and roles migrate when they load:

- The owner becomes the principal. Admins and agents keep their roles.
- One branch named after the agency is created, and every member and team joins it.
- Pending invites join that branch when accepted.

## API

- `GET /api/session` adds `roleLabel` and `permissions`, a map from each action to the member's scope (`none`, `own`, `team`, `branch` or `agency`). Desktop and demo sessions get `agency` for every action.
- `GET /api/agency` adds:
  - `branches` (`id`, `name`, `tradingName`, `ffcNumber`, `address`, `phone`, `managerIds`, `canEdit`);
  - `branchId` on members and teams;
  - `canSetRole`, `canMove` and `canRemove` on members;
  - `inviteRoles`, `inviteBranches`, `teamBranches`, `canCreateBranch` and `roleLabels`.
- `POST /api/agency` actions:
  - `save-branch` with `{ id?, name, tradingName, ffcNumber, address, phone, managerIds }`;
  - `remove-branch` with `{ id }`;
  - `set-role` with `{ id, role }`;
  - `move-member` with `{ id, branchId }`;
  - `remove-member`, `save-team` (with `branchId`), `remove-team`, `revoke-invite`.
- `POST /api/agency/invites` accepts `branchId`.
- Refusals answer 403. An enquiry, task, deal or chat outside the member's reach answers 404. An unknown role answers 400.
