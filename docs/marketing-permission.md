# Marketing permission and the do-not-contact list

A record of who agreed to hear from you, and of who must not be contacted. It is a record to work from, not advice on
what the law allows.

## On a contact

Open a contact and choose **Marketing permission**.

- **Not asked**, **Agreed** or **Declined**, with how it was said (form, WhatsApp, in person, phone, other), the date and
  a note. Only the first choice is needed: the date is today unless you change it. Sylon records who saved it, and every
  earlier answer stays in the history.
- The tick box on the website enquiry form covers replying to that enquiry. Sylon never counts it as marketing
  permission.
- The contact's agent and managers within reach record it. Everyone can see it.

## Warnings before a message

Where Sylon starts a message (a workflow draft, a matched buyer), it shows **Do not contact** or **No marketing
permission** first.

Someone on the do-not-contact list also gets no automated drafts. Replies are never blocked: the inbox works as before,
and a workflow's immediate answer to a new enquiry is still drafted. A later step of that workflow, one with any delay
before it, or a workflow started by hand, is stopped like other automated drafts.

## Call, WhatsApp and Email buttons

An enquiry and a contact offer these as buttons, and the server decides which. None are offered to read-only members,
for anyone on the do-not-contact list, or for anyone recorded as **Declined**. A channel ticked under **Do not contact
on** is left out (Phone stops Call). Someone not yet asked keeps the buttons, because answering an enquiry is not
marketing. Someone who declined marketing, or is on the do-not-contact list, can still be answered while their own enquiry
is open: the buttons stay, with a note to send nothing else, and Choose a message offers only the answers. Away from an
open enquiry they get no buttons. Pressing one does not mark an enquiry worked.

**Choose a message** and sharing a listing with a buyer follow the same rules
([ready messages](ready-messages.md)).

## The do-not-contact list

The principal and admins see **Do not contact** under **Records** in the sidebar.

- **Add or remove by hand**, one phone number or email address per line. A contact's page also has **Add to the
  do-not-contact list**.
- **Import** a CSV with a phone or email column, up to 5 MB (about 250,000 numbers). Every number and address in the
  file is added, so import only the ones that must not be contacted. Sylon says how many rows matched your contacts,
  how many entries were added and how many rows could not be read.
- Numbers match however they are written: 082..., +27 82... and 27 82... are the same. A nine-digit number starting
  6, 7 or 8 is read as a South African number that lost its 0 in a spreadsheet.
- The list itself is not shown on screen. Use **Is it on the list?** to look up one number or address.

## Checking against the opt-out registry

1. **Export contact numbers and emails (CSV)**: every current contact, one per row, numbers as 27821234567.
2. Check that file with the national registry. The registry's own file layout is not known to Sylon, so you may need to
   adjust the columns it asks for.
3. **Import the result**, then **Record this check**.

From the first recorded check, the principal and admins get a reminder a month later. It can be turned on before the
first check, or off.
