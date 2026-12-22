# Ready messages, sharing a listing and quick enquiries

Sylon writes the words. The person reads them, changes what they like and sends them from their own WhatsApp or email
app. Sylon sends nothing.

## Add an enquiry

**New enquiry** needs a name, or an existing contact. Phone, email, **Where it came from**, listing and message are on
the first screen. Consent is a tick, never assumed.

- **Where it came from** is one of Property24, Private Property, Website, Show day, Walk-in, Phone, WhatsApp, Referral
  or Other. It is the enquiry's source in filters, reports and the seller update, and the source of a new contact. The
  names are labels; Sylon is not connected to any of them. The last one used is remembered on that computer. Tapping it
  again clears it, and the enquiry is saved as **Manual enquiry**.
- **Paste a message** reads a name, phone number, email address and listing out of a pasted WhatsApp message or portal
  email, in the page itself. It shows what it found. **Use these details** fills the form. It never saves.
  A listing is found by its Property24 number or its exact name; when two fit, none is chosen.
- A phone number or email address already on a contact shows a warning with **Open contact**. Only contacts the person
  may see are named (`POST /api/leads/duplicates`).
- **Save and add another** keeps the source and listing, for show days.

## Choose a message

Beside Call, WhatsApp and Email on an enquiry or contact: thank you for your enquiry, confirm a viewing, after a
viewing, send a listing, checking in. Each is filled with the first name, listing, viewing date and your name. A
missing detail changes the sentence, and the screen says what was left out. In Just me, type your name once; it is
remembered on that computer.

It is offered only when the server offers WhatsApp or email (`src/reach.mjs`): never to read-only members, never for
someone on the do-not-contact list or recorded as Declined, and not on a channel they asked not to be used.
**No marketing permission** is shown as it is elsewhere.

**Change the wording** opens Reply templates with the starter filled in. A template saved under the same name is used
instead of the starter: your own first, then one shared with the workspace. Other templates appear in the list too.
Variables: `{{contact}}`, `{{agent}}`, `{{listing}}`, `{{viewing}}`.

**Log as contacted** is a button, never automatic. On an enquiry it records the first answer and a history line, so the
enquiry is no longer waiting or overdue. It stays open until **Mark worked**. On a contact it adds a logged
conversation with the text.

## Share a listing

**Share** on a listing, or **Share this listing** beside one matching buyer. The text has the heading, suburb, price,
bedrooms, bathrooms, size, description, Property24 link and your name, and nothing about the seller. A listing's title
is "Property address or name", so a title with a number or a street word in it is replaced by a general heading unless
you tick **Include the name or street address**. The description is shared as written (cut at 900 characters), so read
it first.

Copy, WhatsApp, Email, the device's share list where the browser has one (with the photo when it can), and Print: one
page with the photo and the text as it stands in the box.

A link longer than 2 000 characters will not open on Windows, so a longer message is copied instead and the app is
opened without it.
