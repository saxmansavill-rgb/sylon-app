# Legacy cloud AI module

This guide documents the retained, separately configured non-managed backend
module. It is disabled in the current managed connected pilot and desktop app.
There is no Cloud AI key form or automatic cloud fallback in those modes. Use
[per-device local AI](local-ai.md) instead; team setup requires no AI key.
The following historical integration details are not current onboarding steps.

The legacy module uses the OpenAI Responses API with **GPT-6 Luna**. This is a
single, low-cost model choice; the app does not silently switch to a more
expensive model. LM Studio is the current desktop model policy for both local and shared workspaces.

## Connect

1. Configure the backend's `SYLON_SECRET_KEY` with a persistent random value of
   at least 32 characters. Keep it in the hosting service's secrets. Changing
   or losing it requires reconnecting saved AI keys.
2. An owner or admin opens **Profile → Preferences → Cloud AI**, enters an
   OpenAI API key, reviews the app limits and selects **Connect and test**.
   A valid `OPENAI_API_KEY` can instead be configured in the backend environment.
3. The connection test makes a real, small inference request containing no
   workspace records. The connection is saved only after that succeeds.
4. Ask Sylon about saved work or request a draft. Source buttons open the
   authorised records supporting the answer. Review the result before using it.

The legacy provider requires an API key and available API credit. Check the API
credit balance for the account before enabling that separate integration. No real provider key or billable inference was used
in the automated tests for this feature. A successful mock test is not a live
connection check.

Saved keys are AES-256-GCM encrypted in a private `hosted-ai` store, separately
from the ordinary CRM records and their exports. The master secret and any
environment key stay on the backend. API responses expose only connection
status and whether a key exists, never the key itself. Replacement key fields
are cleared after a save attempt, when Preferences closes, and on session
changes. Ordinary agents cannot configure keys or retrieve management usage.

## Cost limits

The starting app limit is **US$5 per workspace per month**, with **50 requests
per day**. Owners/admins can set a monthly estimate from $0.05 to $10 and a daily
limit from 1 to 100. Connection tests count as requests too.

Requests use a fixed model, Standard service tier, no tools, no automatic
retries, bounded input and at most 1,200 output tokens with reasoning disabled.
A conservative cost reservation is persisted before every provider call.
Successful calls with valid token usage refund the unused part; failed or
unconfirmed calls retain their reservation. A restart never refunds an
unconfirmed call. Only one request can be active in a workspace at a time.

The estimate uses the published Standard GPT-6 Luna rates checked on
4 December 2026: $0.10 per million input tokens and $0.50 per million output
tokens. Rates can change. These are app-side controls and conservative
estimates, not a guarantee about the provider's invoice or its own billing
limits. Review the provider's billing controls as well.

## Evidence and access

Every answer requires a per-request authorised snapshot and a current-access
verification callback from the backend. Evidence is selected from allowed
listings, contacts, enquiries, conversation notes, tasks, viewings, deals and
approved, non-excluded WhatsApp chats. Archived contacts, deleted enquiries and
unapproved or excluded chat text are omitted. Overview figures are computed
from that same scoped snapshot.

Access and evidence are checked immediately before sending the request and
again before returning its result. A changed source, revoked access,
disconnect or key replacement discards an in-flight answer. The model must
return valid references to the supplied sources. Unsupported answers are
replaced by an explicit missing-information response. These safeguards do not
guarantee every sentence is correct.

The provider receives the agent's question and selected allowed facts; notes
may contain personal details entered by agents. `store:false` disables stored
response state for this request. It is not a promise of zero provider retention.
Usage history stores counters, tokens, failures and cost estimates, not the
questions, answers or API keys. This version prepares answers and drafts; it
does not send messages, edit CRM records or execute external tools.

References: [GPT-6 Luna model and pricing](https://developers.openai.com/api/docs/models/gpt-6-luna),
[Responses API quickstart](https://developers.openai.com/api/docs/quickstart),
[conversation state](https://developers.openai.com/api/docs/guides/conversation-state).
