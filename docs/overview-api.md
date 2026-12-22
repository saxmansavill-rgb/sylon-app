# Overview API

Issue #1 adds an `overview` object to `GET /api/workspace` and to successful
workspace writes. The current Overview uses this data alongside the WhatsApp
handoff queue.

| Field | Value |
| --- | --- |
| `today` | Server-local calendar date in `YYYY-MM-DD` |
| `followUps` | Dated conversations ordered from earliest due date to latest, with conversation ID as the tie-breaker |
| `activity` | Up to 50 most recent saved Sylon activity events, newest first |

Each follow-up has `conversationId`, `contact`, `nextAction`, `dueDate`, and
`priority` (`overdue`, `today`, or `later`). Use `conversationId` to open the
record in `workspace.conversations`. Undated records stay in Conversations.
Overview shows overdue and today. A conversation without a next action uses
“Follow up with this contact”.

Each activity event has `id`, `type` (`draft_prepared`), `source` (`assistant`
or `whatsapp`), `recordId` (conversation or WhatsApp thread ID), `contact`,
`demo` (true for a draft based on a seeded conversation), and `createdAt` (ISO
timestamp). Successful draft generation writes the event to the local workspace
store. WhatsApp drafts and their events are saved together. Existing workspaces
without an activity history return an empty array. No events are seeded.
New events also carry `actorKind` and, for a member, `actorId`; see
[Activity by agent](activity.md).

`POST /api/assistant` returns `draftPrepared` alongside `answer` and `mode`.
Refresh the workspace after a prepared draft to show the new event.
Activity describes preparation. The agent reviews and sends messages and documents.

## Enquiries to answer

Overview's first panel comes from `GET /api/leads`, in `answer`: `total`, `leads` (the five with the earliest reply
deadline) and `teamOverdue` (overdue enquiries you can see that someone else holds). For someone working alone it is
every open enquiry. In an agency it is your own, unassigned ones you may assign and pooled ones you may claim. It only
ever draws on enquiries you may already see.
