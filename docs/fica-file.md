# The FICA file

A record of what the agency checked about a person, company or trust, who checked it and when. It does not say that the
checks were enough, and Sylon does no checking itself.

## Who can open it

The contact's agent, their team leader, branch manager, principal and admins, and read-only members (who change
nothing). A contact with no agent has a file only the principal, admins and read-only members open. Other members see
the contact as usual and nothing from the file. Every opening is recorded and listed under the file's history.

Notes, files and ratings stay in the file. They do not appear in activity, notifications, search, the workspace export
or the assistant.

**Where the files are kept.** In an agency, in the agency's own Supabase database; working alone, on your computer. Sylon
does not add encryption of its own to them, so protect the Supabase account and the computer with a strong password. A
backup file you make can have a password.

## Keeping a file

Open a contact and choose **FICA file**.

- Choose **Person** or **Company or trust**.
- Tick each item as you check it. The date and your name are filled in. A note and a PDF, JPEG or PNG (up to 5 MB, 20
  per contact) can be added to each item.
- Add a **risk rating** (Low, Medium or High) and why.
- **Mark as checked** records who and when. If items are not done, Sylon says so and you can carry on; that is recorded.
- A later change to an item or the rating, or removing a file, means the file is no longer checked. The history keeps
  what was there before.
- When the relationship ends, enter the date. Sylon shows a date five years later to keep the file until. Nothing is
  deleted automatically.

## The list of items

The principal or an admin edits it on the **FICA files** page, one item per line. The items supplied are a starting
point: identity document, proof of address, source of funds and sanctions list checked, and for a company or trust also
its registration documents, the people acting for it and beneficial owners. Set it to match your agency's own risk
management programme.

## Inspection pack

- **One contact:** choose **Inspection pack** in the file.
- **Many:** on the **FICA files** page, choose dates and **Inspection pack for these files**. A file is included when
  something was recorded in it during those dates.

Then **Print or save as PDF**, or **Save as a web page** and print it from any browser. The pack lists what was checked,
when, by whom, the attachments (by name, not their contents) and the history. Managers can also download a **CSV index**
of the files within their reach.

The pack and the index hold private information. Once saved or printed, Sylon can no longer control who sees them.
