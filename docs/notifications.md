# Desktop notifications

The Sylon desktop app on Windows and Mac, connected to a hosted workspace, shows native notifications. They
keep coming when the window is minimised or closed: closing the window leaves Sylon running in the system tray
(the menu bar on a Mac). To stop it, choose **Quit Sylon** from the tray icon. Browser and phone push wait for
the later mobile work.

## What notifies whom

| Event | Who gets it |
| --- | --- |
| A lead is assigned | The agent it is assigned to. Claiming or taking your own lead does not notify you. |
| A lead is offered to a team pool | Each member of that team. |
| A lead is close to its response deadline | Its agent, 10 minutes before the deadline (or halfway, for windows under 20 minutes). |
| A lead passes its response deadline | Its agent, and the managers who can reassign it: the principal, admins and its branch's managers. |
| A WhatsApp conversation needs a person (handoff) | The conversation's agent, otherwise its team, otherwise the principal, admins and branch managers. Manual handoffs don't notify. |
| Someone else books a scheduled appointment for you | You, with the day, time and who booked it. Booking your own appointment does not notify you. |
| An appointment starts in 30 minutes | Its owner, or the principal and admins for a shared appointment. |
| A task is due today | Its owner, or the principal and admins for a shared task, from 08:00 South Africa time. |
| An agency is handed to you | The new principal (see [team setup](team-onboarding.md#agency-owners)). |

Clicking a notification opens Sylon on that lead, conversation, appointment or task. While the Sylon window is
open and in front, notifications are skipped, because the alert centre already shows them.

## Settings

**Preferences → Notifications** (hosted workspaces only) sets, per person:

- which of the events above notify them, all on by default;
- quiet hours in South Africa time, by default **21:00–07:00**.

During quiet hours nothing is shown, and the events stay in the alert centre. The desktop app also disconnects
until quiet hours end. **Send a test** sends a test notification to this person's desktop apps and says how many
are connected.

## How it works

- `src/notifications.mjs` holds `notify(workspaceId, events)`:
  - Each team store reports every saved change (`store.observe` in `committed-store.mjs`). `changeEvents` turns lead assignments, pool offers, escalations and WhatsApp handoffs into events.
  - The server's workspace check runs `dueEvents` about every 20 seconds, for lead deadlines, appointments and tasks.
  - Each sent event is kept, with a key, in the workspace's `notifications` list for 48 hours, so a restart or sleep never sends it twice. Past the newest 500, a row keeps only its key, not its text.
- `GET /api/events` is a server-sent event stream for the signed-in member. It sends:
  - `hello` and `settings`, with `{ quiet, until }` so the desktop knows when to pause;
  - `notification`, with an `id`. A reconnect with `Last-Event-ID` gets what it missed in the last 15 minutes;
  - `change`, with `{ topics }`, so open app pages refresh alerts, the inbox and leads at once (`public/live-updates.js`). While the stream is connected, the old polling drops to once a minute.
- Settings endpoints:
  - `GET` and `POST /api/notifications/settings` read and save `{ events, quiet: { enabled, start, end } }`.
  - `POST /api/notifications/test` sends a test notification.
- `desktop/alerts.mjs` is the desktop's stream client:
  - It reconnects after errors (2 s, rising to 60 s) and when the computer wakes.
  - It waits 5 minutes after a sign-out.
  - It pauses for quiet hours.
- `desktop/main.mjs` adds the tray icon, the close-to-tray window and the native notifications. Windows uses the installed app ID `com.sylonsystems.workspace`.

## Render Free and the 750 hours

- Render Free gives 750 instance hours a month, shared by `sylon-pilot` and `sylon-staging`. A service sleeps after 15 minutes without requests.
- A desktop app keeps its stream open, so production stays awake while any agent's desktop app is running outside quiet hours.
- The default quiet hours let it sleep overnight. If every agent turns quiet hours off and leaves their computer on, production alone can use about 744 hours a month and pause both services before the month ends.
- Reminders that fall due while the server sleeps go out when it next wakes. Sentry's uptime check wakes it at least every 30 minutes.
