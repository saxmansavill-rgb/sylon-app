# Activity by agent

Every new activity entry names who did it. The Activity page can show one agent's work, and managers can see when each member was last active.

## Who did it

Each new entry stores:

| Field | Value |
| --- | --- |
| `actorKind` | `member` (a person in the workspace), `sylon` (Sylon's own drafts, replies and handoffs) or `system` (nobody known, for example a delivery update for a message with no recorded sender) |
| `actorId` | The member's account id. Only set when `actorKind` is `member`. In demo and desktop modes it is `local` (shown as "You"). |
| `actor` | The older `agent` or `sylon` label, kept for earlier readers |

Entries saved before this change keep only `actor` and show as "Agent" or "Sylon". They are not rewritten.

| What happened | Recorded as |
| --- | --- |
| WhatsApp takeover, reply, delivery result and marked handled | The member who acted, or who wrote the message |
| Sylon's WhatsApp replies, drafts and handoffs | Sylon |
| Task completed, deal won | The member who saved it |
| Viewing completed | The member who saved the appointment as completed |
| Conversation logged (new) | The member who logged a call, email, SMS or WhatsApp note on the Conversations page |

## Activity page

- The **Agent** filter lists the workspace's current members and Sylon. A member who has left drops out of the filter, but their earlier entries keep their name. "Former member" appears only if the account itself is gone.
- Each entry shows its time, its channel for logged conversations, and who did it.
- **Daily work by agent** lists, for each South Africa day in the chosen dates (the last 7 days when no dates are chosen), how many WhatsApp replies each agent sent from Sylon, conversations (calls and notes) they logged, tasks they completed and viewings they completed. Sylon's own replies are not counted, and neither are email replies recorded on an enquiry. Agents see only their own counts; owners and admins see everyone's.
- The CSV export adds an `actor_name` column. The principal, admins, branch managers (their branch) and read-only members can download it.

API: `GET /api/activity?agent=<member id or sylon>` filters the list. Each item adds `actorName`. The response adds `agents` (`[{ id, name }]`) and `counts` (`{ from, to, rows: [{ day, actorId, name, messagesSent, notesAndCalls, tasksDone, viewingsDone }] }`). `GET /api/activity.csv` takes the same filters.

## Last active

- Every signed-in request saves `lastActiveAt` on the member, at most once a minute per member. The desktop app's open notification stream (`/api/events`) does not count, so a closed window in the tray does not keep someone "active".
- In an agency it is saved on the agency's member entry; in a personal workspace, on the account.
- The principal, admins, branch managers and read-only members see "Last active …" (South Africa time) under each member in Team. Agents do not see it. "No activity recorded yet" means the member has not made a signed-in request since this was added.
