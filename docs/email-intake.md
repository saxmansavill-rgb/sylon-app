# Forwarded email follow-up

In **Leads**, a workspace manager can select **Import forwarded email** and paste the enquiry. Sylon recognises labelled fields such as `Name:`, `Email:`, `Phone:`, `Listing ID:`, `Enquiry type:` and `Message:`. A repeat paste opens the existing enquiry. An unfamiliar format goes to manager review with a text excerpt.

To run a sequence, publish a **New enquiry** workflow. Use `Forwarded email` as the source filter for pasted enquiries, and add an email draft and a delayed follow-up task. The draft is ready for review in Workflows. When a client replies in your mailbox, open the lead and select **Record email reply**. Pending sequences for that enquiry with **Stop on reply** enabled stop, and their unreviewed email drafts are superseded.

This flow uses pasted email and an agent's record of a reply. Mailbox connection, live sending, inbound authentication and automatic reply sync are tracked in [#61](https://github.com/saxmansavill-rgb/sylon-app/issues/61), [#63](https://github.com/saxmansavill-rgb/sylon-app/issues/63) and [#72](https://github.com/saxmansavill-rgb/sylon-app/issues/72).
