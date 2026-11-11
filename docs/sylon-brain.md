# Sylon AI for pilot accounts

The assistant and WhatsApp replies use the same model connection. Each request
uses context from the signed-in or receiving agent's workspace. The assistant
answers questions from approved WhatsApp work chats and links to the
conversations it used. It can consult excerpts from up to four conversations
per question. Use the source links to check exact wording or dates.

## Enable the model

For the local pilot preview on this Mac, create an [OpenAI project API key](https://platform.openai.com/api-keys)
on a project with API billing available. In Terminal, open the project folder and run:

```sh
/bin/zsh scripts/connect-pilot-ai.zsh
```

Paste the key at the hidden prompt. The command makes one live model request
with a fictional enquiry, saves the key privately if the check passes, and
restarts the local pilot on port 4318. The key file lives in Git-ignored local
data. Run the same command again to replace the key.

## Configure another pilot server

Follow the [pilot setup](pilot-accounts-api.md), then set `OPENAI_API_KEY` in the
pilot server's private environment and restart it. Keep the key in a private
server setting or secret manager. `SYLON_AI_MODEL` defaults to `gpt-6-luna`.
`SYLON_AI_DAILY_REQUESTS` sets a combined daily request limit per workspace for
assistant answers and model-generated WhatsApp replies, defaulting to 50. Demo mode uses saved
records and reply templates without a model connection.

Open a work conversation in the WhatsApp inbox and choose **Allow AI access**.
Use **Remove AI access** to exclude it from future requests. With AI enabled,
the provider receives the question or new inquiry and selected text excerpts,
plus relevant listing facts when available. The app sets `store: false` on
each request. See [OpenAI's API data controls](https://developers.openai.com/api/docs/guides/your-data)
for provider retention details.

Set `WHATSAPP_AUTO_REPLY` to `"1"` for the workspace’s connected WhatsApp
Business number to send routine replies automatically. When the model is
connected, it writes a reply using the enquiry and verified listing facts,
including for a new contact who sends a matching saved Property24 link. For
an unapproved chat it receives only the latest verified property enquiry,
the contact’s first name when available, and the linked listing facts.
Approved work chats can also provide recent messages. If the model is
unavailable, Sylon can use a verified factual reply for simple enquiries.
If the model asks for a handoff or there is insufficient information, Sylon
passes the chat to the agent. Taking over the chat pauses automatic replies.
Requests for leases, signatures or payments go to **Needs your attention**,
with an optional draft for the agent to send.

## Teach Sylon how to respond

Start with real-estate rules and short fictional examples of the replies and
handoffs you want. Record pilot corrections as an incoming message, an ideal
reply or handoff, and why. Use some examples to refine the model instructions
and keep a separate set to test each change. Agent preferences such as tone,
language and length can later be saved in each agent's workspace and supplied
with their requests. Current chat facts come from approved conversation excerpts.

| Fictional enquiry or question | Expected behaviour |
| --- | --- |
| “Hi, is the flat in Sea Point still available?” | If the linked listing confirms availability, reply in one or two friendly sentences and offer to help with next steps. |
| “Cool, can you send me the OTP to sign?” | Hand over to the agent to handle the Offer to Purchase. |
| “Can I EFT the deposit today?” | Hand over to the agent without supplying payment details. |
| “Did I confirm a Saturday viewing with Lindi?” | If Lindi only proposed Saturday, say it was proposed and link to the conversation. |

## Test a live connection with fictional chats

1. Approve a fictional buyer conversation with a confirmed viewing time and
   ask what time was agreed. Check the answer against its source link.
2. Ask for a weekend recap, unanswered enquiries, and commitments. Compare
   each answer against the chats, including dates and who said what.
3. Ask about a chat that was never approved, a missing fact, and an unrelated
   topic. The assistant should report insufficient evidence.
4. With automatic replies enabled on the test number, ask whether a saved
   Property24 listing is still available. Check that the reply arrives after
   a short pause and appears in **Sylon activity**. Then ask for a lease and
   confirm the chat appears in **Needs your attention** without sending a reply.

Signed-in workspace requests to `GET /api/assistant/usage` return daily request
counts, reported token usage and failures for the last 30 recorded days.
Compare token use with [OpenAI API pricing](https://openai.com/api/pricing/) to
estimate pilot costs. Automated tests simulate the model and WhatsApp delivery.
