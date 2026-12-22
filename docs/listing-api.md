# Rich listing API · issue #2

Implemented locally; proposed contract for Sax to confirm before wiring the form.
The form sends core fields and `property24Url`. No Property24 autofill is included.

## Save a listing

Use `POST /api/listings` to create or `PUT /api/listings/:id` to edit, with
`Content-Type: application/json`. Both require the existing `title`, `area`,
`price` (whole rand amount), and `status` fields. Their validation is unchanged.

| Optional field | Accepted value |
| --- | --- |
| `description` | Text, maximum 10,000 characters; trimmed |
| `bedrooms` | Integer from 0 to 100 |
| `bathrooms` | Number from 0 to 100 in increments of 0.5 |
| `sizeM2` | Positive number up to 1,000,000,000, at most two decimal places |
| `property24Url` | HTTPS URL on `property24.com` or `www.property24.com`, maximum 2,048 characters, no credentials or nonstandard port |
| `photo` | Upload object described below, or `null` to remove |

In an agency, `ownerId` and `coAgentIds` name the listing's agents, and only they and managers can edit it: see
[Listing agents and permissions](listing-agents.md).

Omit any optional field to preserve its previous value on edit. On creation,
omitted fields become `null`. Explicit `null` clears any optional field; empty
text also clears description or link. Numeric fields must be JSON numbers, not
strings. Do not turn an empty numeric input into zero: send `null` instead.
Zero bedrooms/bathrooms is valid; zero property size is not.

## Photo flow

Submit one photo in the same JSON request as the details:

```json
{
  "title": "7 Sample Close",
  "area": "Cape Town",
  "price": 2250000,
  "status": "Active",
  "description": "Sunny three-bedroom home.",
  "bedrooms": 3,
  "bathrooms": 2.5,
  "sizeM2": 125.75,
  "property24Url": "https://www.property24.com/for-sale/example/123",
  "photo": {
    "contentType": "image/png",
    "dataBase64": "<plain base64 file bytes>"
  }
}
```

The supported types are `image/jpeg`, `image/png`, `image/webp`, and `image/gif`.
Maximum decoded size is **5 MiB (5,242,880 bytes)**. The full JSON request limit
is 7,056,044 bytes to allow base64 overhead and metadata. The server checks strict
base64 encoding and image signatures against the declared type. It does not
fully decode/re-encode images or strip EXIF metadata. SVG and HEIC are not supported.
No filename, external photo URL, or arbitrary filesystem path is accepted.

For the browser form, check `file.size` and `file.type`, then use
`FileReader.readAsDataURL(file)` and strip the prefix through the first comma to
obtain `dataBase64`. Submit only on Save. Keep form values and the selected file
until a successful response. To keep the existing photo, omit `photo` entirely;
do not send the read-response photo object back as an upload.

## Read response

`GET /api/workspace` and successful listing/conversation writes return the existing
`{ listings, conversations }` workspace envelope. Creates return 201; edits return
200. Every listing includes the optional fields, normalized to `null` when absent,
including older records. A saved photo is returned as:

```json
{
  "url": "/photos/8d62d1ad-fd8d-46c0-a5d1-e2805f0ca6f2",
  "contentType": "image/png",
  "sizeBytes": 52256
}
```

Render the relative URL in an image element on the local app. Photo GETs have the
same loopback Host/Origin checks as the API and return the actual image bytes with
the stored image content type and `nosniff`. Unknown or replaced photo URLs return
404. Upload bytes and local filesystem paths are never returned in workspace JSON.

## Errors and persistence

Errors use `{ "error": "message" }`: 400 for invalid fields/base64, 413 for size
limits, 415 for unsupported/mismatched image types, 404 for missing records/photos,
403 for foreign origins, and 500 for storage failures. Nothing is saved when
validation fails.

Photos live under `.data/photos/` (or `$SYLON_DATA_DIR/photos/`), covered by the
existing `.data/` Git ignore rule. Keep custom data directories outside the source
tree. Files are written with owner-only permissions and random immutable names.
The new file is written before the atomic workspace replacement. If either write
fails, the prior record and photo remain intact; the attempted new file is removed
where possible. Only after the record is saved is the old image removed. A crash
between file and record writes, or failed cleanup, may leave an unreferenced file;
unreferenced files are not served. Run one server per data directory.

Both records and photos survive restart. Back up the whole data directory together.

## Handoff checklist

Issue #17 placement for Sax/#4: the Property24 control follows Status in
`listingsFields`. Keep it as a separate optional URL control when adding the richer
fields and photo picker. The external link is a sibling of the edit button within
the listing row, so clicking it opens Property24 without opening the editor.
Placement is implemented locally; direct coordination with Sax remains pending.

The form trims and validates links before saving, keeps all entered values on
validation/save failure, and sends an empty string to clear the saved link. Links
open in a new tab with `noopener noreferrer`; invalid or missing links are not
rendered. Manual browser checks on desktop and at 390 × 844 verified create, edit,
clear, reload, invalid-link retry, and older listings with no link.

- Confirm these field names, limits, null/omit behavior and single-request JSON
  upload flow with Sax.
- Wire the richer fields and photo preview/upload/removal into his form work.
- Property24 link storage performs no network request; autofill remains separate.

Verification: `node --test` covers legacy records and core-only edits, details and
photo persistence across restart, invalid fields and uploads, request limits,
replacement/removal, origin checks, and forced photo/record storage failures.
