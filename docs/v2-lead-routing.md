# Sylon V2 lead intake and routing

This is batch 2 of the [Sylon CRM roadmap](https://github.com/saxmansavill-rgb/sylon-app/issues/47). Sylon retains the original source for each enquiry and shows the first and latest visible source activity on the contact.

## Work the queue

- Open **Leads** to log an enquiry or see open, assigned, available to claim, overdue and worked leads. Open a record to see its source, contact, listing and assignment history.
- Managers can review unresolved contact or listing references, then run the saved rules again or assign directly. An assigned agent can mark a lead worked when they follow up. The first-response timestamp records that explicit action.
- A team pool is visible to managers and team members. An available member can claim once. Release returns the enquiry to its previous pool with a new claim window, or to manager review when there is no pool. At the claim deadline, Sylon applies the configured fallback once. Overdue leads are shown in Leads and on Overview.
- In an approved work WhatsApp chat, a manager can capture the latest inbound enquiry. The existing WhatsApp transcript stays in Conversations. The capture stores a link and contact details without copying the message body. Excluding the chat removes captured enquiries and removes a contact that exists solely for that chat. Existing CRM relationships stay intact.

## Configure sources and rules

Open **Leads → Routing settings** as the principal or an admin. Configure a source's first-response target, default listing, rules and fallback. Sylon evaluates enabled rules in the order shown. Rules can match enquiry type, property activity, territory, listing price and tags. Direct assignment and round robin skip unavailable agents. Work hours use Africa/Johannesburg time. A team can receive a first-to-claim offer with a separate expiry fallback.

Use **Preview routing** with a fictional listing or sample price. A preview uses the saved rules and leaves the rotation position and queue intact.

## Website enquiries and registered property activity

Add a **Website enquiry form** source. The published URL serves Sylon's own form. It works as a direct link from an agency website once the pilot's HTTPS host is running. The form asks permission to reply to the enquiry and records campaign parameters. Submit using fictional data while testing. Each source reports received, duplicate and failed events.

Registered property activity is a separate server-to-server connection. Generate a key for the website source and keep it on the website server. Only the website's authorised backend should call the integration endpoint after identifying the signed-in contact and recording their choice. Use the same opaque website account reference and Sylon contact ID for each event.

| Event | Required fields |
| --- | --- |
| Consent or revocation | `kind: "consent"`, `externalId`, `contactId`, `subject`, `allowed` |
| Property activity | `kind: "property_saved"` or `"property_viewed"`, `externalId`, `contactId`, `subject`, `listingId` |

Use a unique event ID from the website and supply `occurredAt` as an ISO timestamp when delivery can be delayed. Property activity is accepted only for the matching registered contact, active consent and an exact listing. The event appears in the contact timeline. Rules can route it separately from enquiries. The public form leaves registered activity tracking off.

## Forwarded email and approved portals

Sylon accepts JSON from an authorised gateway at the integration endpoint shown in Routing settings. Use `Authorization: Bearer <source key>`, `Content-Type: application/json` and a stable `externalId` for every delivery. A rotation immediately replaces the previous key.

- **Forwarded email.** Send `externalId` and `text` from a dedicated gateway. The supported fixture uses labelled lines for `Name:`, `Email:` or `Phone:`, and optional `Listing ID:`, `Enquiry type:` and `Message:`. Sylon queues unfamiliar or incomplete formats for review. Keep the original email in the gateway. Configure forwarding in your authorised mail provider.
- **Approved portal.** Enable the source only when the agency has written partner permission and representative test events. Map the provider's event into `externalId`, `name`, `phone` or `email`, optional `listingId`, `type`, `message`, `campaign` and `occurredAt`. Keep the listing reference tied to the Sylon workspace.

Property24 advertises Agent Zone and enquiry leads. Its public product material does not document a lead webhook for Sylon to enable. Ask Property24 for the approved delivery method and a test payload before connecting live leads. The existing listing link stays available. [Property24 sale listings](https://www.property24.com/products/sale-listings) · [Property24 support](https://www.property24.com/feedback) · [Property24 terms](https://www.property24.com/terms-and-conditions)

## Pilot deployment

Use the private HTTPS and data-handling steps in the [pilot guide](./pilot-operations.md). To expose website forms, route only the intended form and lead webhook paths. The public form enforces source and client submission limits. Set edge request limits appropriate for the host. Lead pools use in-app alerts, and the backend reconciles claim and response deadlines every 30 seconds and on queue access. Existing workspace files initialise the new lead collections on load.
