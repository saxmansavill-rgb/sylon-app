# Agent filters and booking for another agent

Managers can narrow every list to one agent, see each agent's appointments in their own colour, and book appointments
for the people they manage. Each member's filters are remembered between visits.

## Agent filters

An **Agent** filter sits on these lists:

- Leads
- People
- Tasks
- Inbox, alongside "Team inbox" and "My inbox"
- Calendar
- Deals, which already had an owner filter

The filter only lists the people a member can reach:

| Role | Can narrow lists to |
| --- | --- |
| Principal, admin, read-only | Anyone in the agency |
| Branch manager | People in their own branch |
| Team leader | Their own team |
| Agent | Only themselves, so the filter is hidden |

- The server checks the same reach. Asking for anyone else gets a 403, even through the API.
- The "Agent filter" row in the permission table sets this reach (see [roles-and-branches.md](roles-and-branches.md)).
- Outside an agency (desktop and demo), the filter is hidden.

When a member chooses an agent:

- Each list shows only that agent's records, and the count says whose they are, for example "3 tasks for Kai".
- The inbox shows only the WhatsApp chats that agent holds. Logged conversations belong to no one, so they are hidden.
- The calendar leaves out conversation follow-ups for the same reason.

## Calendar colours

With two or more people to choose from, each agent's appointments get a coloured stripe. A key above the calendar shows
whose colour is whose. There are eight colours, assigned in roster order, with light and dark versions. Each appointment
also shows its agent's name.

## Booking for another agent

The appointment editor has an **Agent** picker for managers. It lists the people the member can give work to: their
branch for a branch manager, their team for a team leader, everyone for the principal and admins. Agents book for
themselves, so they don't see the picker.

- A new appointment defaults to the person booking it.
- A shared appointment (no agent) stays shared until a manager picks an agent.
- When someone books or moves a scheduled appointment to another person, that person gets a notification: "Viewing
  booked for you" or "Appointment booked for you", with the day, time and who booked it. Booking your own
  appointment doesn't notify you. Members can turn this off in their notification settings.

## Remembered filters

Each member's choices are saved on the server, per page, so they come back after signing out and in, on any computer:

| Page | Remembered |
| --- | --- |
| Leads | The view (for example "Response overdue") and the agent |
| People | The agent, stage, sort and whether archived contacts are shown. Search text isn't remembered. |
| Tasks | Open or completed, and the agent |
| Inbox | Team or my inbox, the folder, the channel and the agent |
| Calendar | The agent |

A link from the overview to a filtered lead list opens that view without the saved agent.

## API

- `GET /api/filters` returns `{ saved, agents }`:
  - `saved` is the member's remembered filters by page;
  - `agents` (`id`, `name`) lists the people the member can narrow lists to.
- `PUT /api/filters` with `{ page, values }` saves one page's filters:
  - `page` is `leads`, `people`, `tasks`, `deals`, `inbox` or `calendar`;
  - an unknown page or value returns 400, and an agent outside reach returns 403.
- These list routes take an agent and return 403 for anyone outside reach:
  - `GET /api/leads?agent=`
  - `GET /api/people?agent=`
  - `GET /api/tasks?owner=` and `GET /api/deals?owner=`
  - `GET /api/inbox?agent=`
  - `GET /api/calendar?agent=`
- Appointments (`POST /api/calendar`, `PUT /api/calendar/:id`) take `ownerId`. Saving with a new owner records
  `bookedBy`, the member who booked it.
- The notification type `appointmentBooked` is on by default.
