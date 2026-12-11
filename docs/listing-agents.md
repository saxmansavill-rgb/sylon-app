# Listing agents and permissions

In an agency, each listing has a listing agent and can have co-agents. Everyone in the agency can view every listing. Only the listing's agents and managers can edit it, and the server enforces this. Managers are the principal and admins, and branch managers for listings held in their branch. Read-only members can't edit listings. See [Branches and roles](roles-and-branches.md).

## Who is on a listing

| Field | Value |
| --- | --- |
| `ownerId` | The listing agent's account id |
| `coAgentIds` | Up to 10 more members who can edit the listing |

- **Listings saved before this change** have no `ownerId`. Their listing agent is the principal until a manager reassigns them or someone saves them.
- **A new listing** belongs to the person who creates it. A manager can choose another listing agent when creating it.
- **The listing agent** can only be changed by a manager.
- **Co-agents** can be changed by a manager or the listing agent. A co-agent can edit the listing's details but not who is on it.
- Only current members can be added. Someone who has left stays on their listings, shown as "Name (former member)", until a manager reassigns them. When a manager removes a member, the removal prompt counts the listings they hold.
- Outside an agency (desktop, demo, a personal workspace), the one person is the listing agent and can edit everything.

## Listings page

- Each listing shows "Agent: Name", plus "with …" for co-agents.
- The **Agent** filter keeps the listings where that member is the listing agent or a co-agent. It also lists former members who still hold listings.
- Opening a listing you can't edit shows its details read-only: "Only this listing's agents and managers can edit it."
- Managers get **Select listings**. They tick listings, choose a listing agent and press **Assign to selected**. The new agent is removed from those listings' co-agents.

## API

- Listing rows (`GET /api/listings`, `GET /api/listings/:id`, the workspace's `listings`) add:
  - `ownerId`, with the principal filled in for older listings;
  - `coAgentIds`, `agentName` and `coAgentNames`;
  - `canEdit` for the signed-in person.
- `GET /api/listings?agent=<member id>` filters by agent. The page response adds:
  - `agency`;
  - `canAssign` (true for managers in an agency);
  - `agents` (`[{ id, name }]`) for the filter.
- `POST /api/listings` and `PUT /api/listings/:id` accept `ownerId` and `coAgentIds` (an array of member ids). Leave them out to keep the current agents.
  - Editing a listing you're not on answers 403.
  - Changing agents without the right answers 403.
  - Naming someone who isn't a member answers 400.
- `POST /api/listings/assign` with `{ "ids": [...], "ownerId": "<member id>" }`:
  - Managers only; 1 to 500 listings.
  - Answers with the workspace and `changed`, the number of listings that moved.
- `GET /api/workspace` adds `listingTeam`: `{ agency, canAssign, members: [{ id, name }] }`. The listing editor offers these members.
