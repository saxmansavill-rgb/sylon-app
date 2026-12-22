# Sylon V2 agency and contacts preview

This is the first batch of the [Sylon CRM roadmap](https://github.com/saxmansavill-rgb/sylon-app/issues/47). The local demo opens with sample contacts under **People**. Use the existing pilot setup to try multiple sign-ins with fictional data.

## Agency setup

1. Create and accept a pilot invite as described in [the pilot guide](./pilot-accounts-api.md).
2. Open **Agency**, enter a name, and create the agency workspace. The workspace starts empty.
3. Create an invite link and share it manually with the intended agent. They can create an account or accept with their existing invited email address.
4. Use **Current workspace** to switch between the personal workspace and any agency the account belongs to. Switching refreshes the app and invalidates writes from tabs still using the previous workspace.

Each workspace has its own records and media. The principal and admins manage membership and exports; branch managers manage their branch. Only the principal makes admins. An agent may edit their own or unassigned contacts. See [Branches and roles](roles-and-branches.md). Every agency member can read shared agency records. Teams group the roster for future routing. Team-level record restrictions, scoped external collaborator access and automated reassignment for departing agents remain in [#49](https://github.com/saxmansavill-rgb/sylon-app/issues/49). Removing a member revokes their agency sessions. Their personal workspace and their existing agency records remain available to their respective authorised users.

## Existing workspace data

Make a copy of the complete data directory before upgrading and stop the original server before replacing it. Run `node scripts/preview-v2-migration.mjs /path/to/data-copy` to see the record counts, proposed contacts and repeated names to review. The preview leaves the files untouched. Each existing manual conversation becomes a linked person on first load. Identical names remain separate until an agent reviews them. Listing photos, conversation IDs, activity history and appointment links retain their original storage locations. WhatsApp threads remain in the original work inbox. An agency is deliberately created separately from an existing personal workspace.

For a rollback to V1.1, stop the V2 server and restore the pre-upgrade copy, including the account registry, per-workspace JSON files and photos. Export or retain a separate copy of V2 agency records before rollback. Keep one server process per data directory.

## Working with contacts

Search by name, phone, email or tag. Choose a person to see their linked conversations, listings and appointments. Edit the stage, source, contact details, preferences and custom fields. Use the People selector when logging another conversation for an existing person.

When you add a contact by hand with a phone number or email address that is already saved, Sylon says who has it (only people you may see), with a link to open that contact. **Save anyway** saves the new one, for example when two people share a number.

The principal or an admin can import up to 2 000 contacts per file ([Importing](importing.md)). Duplicate matches are skipped so repeated imports can be retried safely. Managers can export a filtered list, bulk update selected contacts or explicitly merge two records. A merge retains the primary record, moves linked conversations and keeps the stricter channel restrictions. Review the primary and duplicate before committing the merge.

A new contact carries a retry key. If the answer to a save is lost and you press **Save** again with the same details, one contact is added.
