# Adding a feature

A feature is one server module, one page script and one line in each of two lists. Nothing else changes: the server,
the record sheets, reminders, notifications, exports and permissions read the lists.

| Part | File | Listed in |
| --- | --- | --- |
| Server | `src/<name>.mjs` | `src/features.mjs` |
| Page | `public/<name>-ui.js`, also added to `src/workspace-assets.mjs` | `public/feature-list.js` |

Server modules import from `feature-registry.mjs`, never from `features.mjs`.

## A complete example

A date on which a listing's keys must be returned.

`src/keys.mjs`:

```js
import { HttpError } from './listing-details.mjs';
import { validDate } from './overview.mjs';
import { canSeeRecord, findRecord } from './feature-registry.mjs';
import { can } from './permissions.mjs';

export const name = 'keys';
export const permissions = {
  //           principal admin  branch  team   agent  read-only
  'keys.view': 'agency    agency branch  team   own    agency',
  'keys.edit': 'agency    agency branch  team   own    -'
};

export function normalize(state) { state.keyReturns ??= []; }

export async function http({ method, parts, actor, snapshot, update, input, reply }) {
  const [listingId] = parts;
  const check = (state, person, action) => {
    const found = findRecord(state, person, 'listing', listingId);
    if (!canSeeRecord(person, found)) throw new HttpError(404, 'Listing not found.');
    if (!can(person, action, found.holders)) throw new HttpError(403, 'You do not have access to this.');
  };
  if (method === 'GET') {
    const state = snapshot();
    check(state, actor, 'keys.view');
    return reply({ due: state.keyReturns.find(row => row.id === listingId)?.due ?? '' });
  }
  if (method !== 'PUT') return;
  const { due } = await input();
  if (due && !validDate(due)) throw new HttpError(400, 'Choose a date.');
  await update((state, person) => {
    check(state, person, 'keys.edit');
    state.keyReturns = state.keyReturns.filter(row => row.id !== listingId);
    if (due) state.keyReturns.push({ id: listingId, due });
  });
  reply({ saved: true });
}

export const reminders = state => state.keyReturns.map(row => ({
  key: row.id, recordType: 'listing', recordId: row.id, due: row.due, title: 'Return the keys',
  ownerId: state.listings.find(listing => listing.id === row.id)?.ownerId ?? '', leadDays: [7, 0]
}));

export function recordChanged(state, { recordType, recordId, reason }) {
  if (recordType === 'listing' && reason === 'delete') state.keyReturns = state.keyReturns.filter(row => row.id !== recordId);
}
```

`public/keys-ui.js`:

```js
import { registerSection, dateRow, saveButton } from './record-sections.js';

registerSection('listing', {
  id: 'keys',
  title: 'Keys',
  async render(container, listing, ctx) {
    const path = 'features/keys/' + encodeURIComponent(listing.id);
    let { due } = await ctx.api(path);
    const row = dateRow('Return keys by', { value: due });
    const put = value => ctx.api(path, { method: 'PUT', data: { due: value } });
    const save = saveButton({ async save() {
      const before = due;
      await put(row.input.value);
      due = row.input.value;
      await ctx.changed();
      return { message: 'Saved.', undo: async () => { await put(before); due = before; await ctx.changed(); await ctx.refresh(); } };
    } });
    save.hidden = !ctx.can('keys.edit');
    container.append(row, save);
  }
});
```

Then add `import * as keys from './keys.mjs';` and `keys,` in `src/features.mjs`, `import './keys-ui.js';` in
`public/feature-list.js` and `'keys-ui.js'` in `src/workspace-assets.mjs`.

## Server: what a module may export

Only `name` (lower case, hyphens allowed) is required. Hooks that read state are synchronous and must not change it.

| Export | Arguments and result |
| --- | --- |
| `permissions` | `{ 'x.view': '<principal admin branch-manager team-leader agent read-only>' }`; scopes `-`, `own`, `team`, `branch`, `agency`. |
| `attachments` | `{ purposeId: { records, view, edit, sensitive?, holders?(state, record, actor) } }`. Records: `contact`, `listing`, `deal`, `member`, `agency`. |
| `notificationTypes` | `[{ id, label }]`, added to each person's notification settings. |
| `normalize(state)` | Add your collections (`??=`). Never rewrite existing rows. Rows with unique string `id`s are stored as rows. |
| `http(ctx)` | Everything under `/api/features/<name>/`. Call `ctx.reply` or `ctx.csv`; otherwise the answer is 404. |
| `reminders(state, today, { actor?, roster, agency })` | `[{ key, recordType, recordId, ownerId, due, title, leadDays?, action?, notifyManagers?, page? }]`. |
| `events(previous, next, roster)` | After a saved change in a hosted workspace: `[{ memberId, key, title, body, type?, page?, recordId? }]`. A key is sent once. |
| `recordChanged(state, { recordType, recordId, reason, into, actor })` | `reason` is `archive`, `restore`, `merge` (into `into`) or `delete`. Runs inside the save. |
| `contactFlags(state, contactId)` | `[{ id, label }]` shown before a message is started. |
| `draftBlock(state, { contactId, leadId, channel, immediate })` | A reason to skip an automated draft, or `''`. `immediate` is the undelayed answer to a new enquiry. Never used for replies. |
| `recordNotes(state, recordType, record, actor)` | `string[]` shown on a card. Deal cards use it today. |
| `exportData(state, actor)` | Added to the workspace export under `features.<name>`. Return nothing sensitive. |

`http` receives `{ method, parts, query, actor, request, response, documentDirectory, snapshot(), update(change),
input(limit), reply(data, status), csv(filename, rows) }`. `update` runs `change(state, actor)` against the current
state and saves; returning `false` saves nothing. Read-only members are refused every method but GET before your code
runs. Check permissions yourself on every read and write.

Also available from `feature-registry.mjs`: `findRecord`, `canSeeRecord`, `featureSettings(state, name)`,
`saveFeatureSettings(state, name, values)`, `daysUntil(today, due)`, `contactFlags`, `draftBlock` (use it where your
own code starts a message). From `attachments.mjs`: `attachmentsFor(state, recordType, recordId, purpose?)`.

### Reminders

- `key` is unique within the feature. `due` is `YYYY-MM-DD` (South African day).
- `ownerId` is who it is for; `''` means the managers. `action` (default `task.view`) limits who sees it, by reach over the owner.
- `leadDays` (default `[7, 2]`) are when a digest is sent, plus the day itself. The list shows 30 days ahead, or your longest.
- `notifyManagers: 'some.action'` also tells the managers holding that action over the owner.
- `page` opens a feature page instead of the record.
- Titles appear in notifications. Never put anything sensitive in one.
- One "Dates and reminders" notification per person per day, after 08:00, in hosted workspaces. Just me has the list only.

### Attachments

PDF, JPEG or PNG up to 5 MB, 20 per record and purpose. The type is read from the file. Adding, opening, removing and
moving are recorded. A record someone cannot see answers 404; a purpose they may not view answers 403. Members and the
agency have no view action of their own, so the purpose's `view` action is the only check (use `holders` to widen or
narrow whose reach counts). Mark ID and FICA purposes `sensitive: true`: they stay out of the workspace export. The
feature's own export may list them. Files live with deal PDFs, so the nightly backup covers them.

## Page: `record-sections.js`

| Call | What it does |
| --- | --- |
| `registerSection(type, { id, title, order?, visible?(record, ctx), summary?(record, ctx), render(container, record, ctx) })` | A collapsed section on a `contact`, `listing`, `deal`, `appointment` or `member` sheet, or `agency`. `render` runs when first opened and may be async. |
| `registerPage({ name, title, label?, group?, icon?, order?, visible?(ctx), render(container, ctx, id) })` | A page at `#name` or `#name/id`. With `group: 'records'` it is a tab under the one "Records" sidebar entry; without, it has its own entry. |
| `registerSaveCheck('listing', async ({ data, row }, ctx) => …)` | Before a listing is saved. Return `false` to keep editing, or a function to run with the saved record. |

`ctx` is `{ type, record, extra, api(path, { method, data, key }), session, can(action, atLeast), today, changed(),
refresh() }`. Call `changed()` after a save so the workspace and reminder count catch up, and `refresh()` to redraw.

Shared pieces:

- `dateRow(label, { name, value, required, distance, onChange })`: a date field; `.input` is the control. `distance: false` leaves out "in 3 days", for the ends of a period.
- `statusLine(text, tone)`: tone `''`, `'warn'` or `'done'`.
- `attachmentList(ctx, { purpose, label, recordType?, recordId?, onChange? })`: list, upload, remove, activity.
- `saveButton({ label, save, primary })`: `save()` returns `{ message, undo? }`; thrown errors are shown.
- `choose(message, ['Add it now', 'Carry on'])`: resolves to the index chosen, or `null`.
- `flagLine(ctx, contactId)`: "Do not contact" and the like.
- `printDocument(node)`: prints that node alone.
- `element`, `button`, `field`, `formatDay`, `dayDistance`.

The member sheet opens from "Details" on the agency page and "My details" in the profile menu. In Just me and personal workspaces it also holds
the `agency` sections. Its `record` has `self: true` for your own.
