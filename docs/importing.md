# Importing contacts and listings

Bring what is already in a spreadsheet or another system into Sylon.

**Import contacts** is on the empty Leads and Contacts pages, under **Lead filters and settings** and under **Contact
filters and tools**. **Import listings** is on the Listings page. The principal and admins of an agency see them, and so
does anyone working alone.

## The steps

1. Choose a CSV file, or copy cells in Excel or Google Sheets and paste them, headings included. **Download example
   file** shows a layout that works.
2. Check the matching. Common headings are recognised (First name, Surname, Cell, Mobile, Tel, E-mail and so on) and any
   match can be changed. Columns left out are named.
3. **Preview rows**. Sylon lists what is new, what is already there and what needs fixing, with the reason for each row.
4. **Import**. Nothing is saved before this. Good rows go in; **Download rows to fix** gives back the others, with a
   **Problem** column, to correct and import again.

Importing the same file twice adds nothing the second time.

## What can be read

- Comma, semicolon or tab; quoted cells with line breaks; UTF-8, UTF-16 and Windows-1252.
- Up to 2 000 rows, 200 columns and about 2 MB at a time. An `.xlsx` workbook must be saved as CSV first, or its cells
  pasted.
- Files are only read as text. Formulas are kept as text and guarded again in every CSV Sylon exports.

## Contacts

A name (one column, or first name and surname) and at least one phone number or email address.

- A nine-digit number starting 6, 7 or 8 is a South African mobile that lost its 0 in a spreadsheet: it is saved with
  +27, and the preview says so. Numbers with a country code stay as they are. The same rule now applies wherever a
  number is typed.
- Several numbers or addresses in one cell (split by `/`, `;`, `,` or "or") are saved separately.
- A number with no area or country code, or one a spreadsheet turned into `2.78E+10`, needs fixing.
- A row is already there when any of its numbers or addresses is on a contact, archived ones included.
- Importing does not record marketing permission: each person shows **No marketing permission** until someone records
  their answer. The do-not-contact list applies, and the preview marks who is on it.
- Who imports becomes the owner. In a workspace for one person, contacts have no owner, as usual.

## Listings

A title or address, a suburb or area (with an optional city) and a price.

- Price: `R 1 250 000`, `1,250,000`, `R1.25m`, `R950k`, `R18 500 pm`. Anything that could mean two things (`1.250`,
  `950`, a range, `POA`, cents) needs fixing.
- For sale or to let comes from its own column, from a "per month" price or a "Rent" heading, or from a status of
  "To let". A row that says both needs fixing. When nothing says, buyer matching decides as it does for any listing.
- Status is Draft, Active, Under offer or Sold. "Available" and "For sale" mean Active. No status means Draft.
- A Property24 link is kept as the listing's link. A link from anywhere else is kept at the end of the description.
  Nothing is ever fetched from a link, and photos are not imported.
- A row is already there when its link matches, or its title and area do. Two different links, or a sale and a letting,
  are two listings.
- Who imports becomes the listing agent. Managers can then use **Select listings** to give them to others.
- Buyer matches are not announced for each imported listing; open a listing to see its buyers.

## API

`POST /api/people/import` and `POST /api/listings/import` with `{ csv, columns?, inspect?, commit? }`. `inspect` returns
the columns found; without `commit` nothing is saved.
