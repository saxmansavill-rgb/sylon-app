# Explore Sylon with demo records

Someone working alone sees **Look around with example records** in the getting
started list while the workspace holds nothing of their own. A banner stays
while the examples are there, with **Remove examples**. Agencies have no example
records.

Removing compares each example with what was first added (`removeDemoData` in
`src/demo-data.mjs`). It keeps every record the person made or changed, every
example linked to one of those, and whatever a kept record points at. Changes
Sylon makes by itself (a reply time passing) do not count. The examples never
tick off the getting started list.

In the desktop app, open **Profile → Preferences → Demo workspace** and choose
**Add demo records**. This adds a connected fictional agency to the existing
workspace:

| Records | Added |
| --- | ---: |
| Listings | 12 |
| Contacts | 24 |
| Enquiries | 20 |
| Logged inbox conversations | 16 |
| Tasks | 24 |
| Calendar appointments | 24 |
| Deals | 10 |

Dates follow South African time and are anchored to the day the records are
added. The calendar includes overlapping viewings, calls and follow-ups today,
appointments through the coming week, and a few completed appointments. Tasks
include overdue, due-today, future and completed work. Deals cover both sales
and rentals, several pipeline stages, completed sales and a lost enquiry.

These are editable local records. Existing records, settings and the model
connection are preserved. Loading the dataset again does not duplicate it or
reset changes, even if a demo lead has been deleted or an appointment moved.
The load marker and the original anchor date remain in the workspace.

Contacts have a **Demo** tag, use reserved `.test` email addresses and contain
no phone numbers. Listings describe themselves as fictional; task, calendar
and deal titles identify the demo. The disabled **Demo agency · enquiries**
source records where the enquiries came from without representing a real
connection. Inbox entries are logged notes across Email, Phone and WhatsApp
channels. They do not connect an inbox or send messages to anyone.

With the local model connected, try:

- “What did Amara Jacobs ask, and when is her viewing?”
- “Draft a reply to Noah Dlamini about pets at Lantern Mews.”
- “What is still missing before Fern Terrace can be advertised?”
- “What is confirmed about the Willow Court rent and deposit?”
- “Which follow-ups and appointments need attention today?”
- “Summarise the Cedar Walk offer and the next step for Ethan Naidoo.”

Some facts are deliberately unconfirmed, including pet approval, deposits and
offer conditions. Sylon should say what is missing rather than invent it.
Check the source buttons when reviewing an answer.

Developers can call `addDemoData(state, { now })` inside the workspace store's
serialized `update` callback. `demoDataStatus(state)` reports whether the
`sylon-demo-v1` dataset has been loaded, its original date and record counts.
Never write directly to the workspace JSON while the desktop app is running.
