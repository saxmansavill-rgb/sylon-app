# Alerts and dialog polish

Open the bell to review the work that needs attention without leaving the
current page. Overdue enquiries and tasks appear first, followed by chats,
review drafts and other due work. Each alert has **Open record** and a dismiss
button. The dismiss button appears on hover or keyboard focus, and stays visible
on touch screens. Escape, a click outside, or a second bell click closes the
panel. Existing links to `#alerts` open this panel as well.

**Clear all** dismisses the whole eligible queue, including records beyond the
first eighty shown. Dismissal does not complete tasks or change enquiries.
Dismissals are private to the current actor and workspace and persist across
app restarts. An alert returns when its underlying work meaningfully changes;
simply opening a WhatsApp conversation does not make its handoff new again.
**Undo** restores only that action's still-current reminders. Resolved, deleted
or reassigned work is not revived. The visible undo toast lasts five seconds
and pauses while hovered or focused; server undo receipts expire after five
minutes.

Routine task alerts also have **Remind tomorrow**. This moves the task's saved
due date to the following Johannesburg calendar day. It does not complete the
task. Undo restores the old date only while the task remains unchanged and
accessible. Document-review tasks open their record for review instead of
exposing that shortcut.

Alert changes appear optimistically. Failed writes retain an explanation. An
ambiguous connection failure offers **Retry** using the same request identifier,
so an already-saved clear does not clear new arrivals and its undo can be
recovered. Explicit refresh reloads the current queue. Other mutation controls
wait until an ambiguous action is resolved.

The protected `work-alerts` API returns `{ rows, total }`, with at most eighty
rows per view. POST accepts legacy `{ id }` dismissal, or `action` values
`dismiss`, `clear`, `snooze` and `undo`. New clients send `requestId` and
`issuedAt`; stale retries are rejected after the idempotency window. Snooze
requires the displayed alert ID and source `version`. Undo uses the returned
`undoToken`. Every mutation rechecks source access inside the workspace's
serialized update. Dismissals retain only current eligible source revisions
rather than evicting a fixed number of IDs from a large cleared queue.

Every native modal dialog now locks background document and sidebar scrolling.
Its own scrollable content still works. Closing, removing or swapping dialogs
restores the previous page position, including nested dialogs. Native selects
have an inset chevron and text clearance, and enquiry consent checkboxes align
with their first text line at desktop and phone widths.
