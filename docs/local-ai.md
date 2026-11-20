# Local Sylon AI

The desktop assistant can run through LM Studio on the same Mac or Windows PC.
It needs no cloud API key or paid subscription. The model and LM Studio are
separate downloads and are not bundled into the Sylon installer. Model licences
and hardware requirements still apply when choosing a model for other agents.

## Connect on this Mac

1. Open LM Studio and start its local server. The normal address is
   `http://127.0.0.1:1234`.
2. In Sylon, open **Profile → Preferences → Sylon AI**, or choose **Connect local
   AI** on the assistant page.
3. Choose a downloaded language model and select **Connect and test**. This
   performs real inference before saving the connection. Loading can take a
   minute. On Sax's Mac, `google/gemma-4-12b` is the initial model.
4. Ask a question about a saved listing or request a draft for the latest
   conversation. Source buttons open the saved records behind the answer.

Use **Refresh models** after downloading another model. To use a different
loopback port, change the address and refresh before connecting. Sylon only
accepts HTTP loopback addresses, never a remote model server or redirected URL.
The connection settings are saved privately in `workspace/local-ai.json` next to
the existing workspace. They survive app restarts. The model loads on demand if
LM Studio is running but has unloaded it. Open LM Studio again if its server has
stopped. Sylon reports an error rather than silently substituting a template
answer for an enabled model connection.

**Disconnect** stops Sylon from sending further model requests, invalidates any
pending result, and returns the assistant to saved-record replies. It does not
stop LM Studio or delete the downloaded model.

## What the model can use

Each question includes up to ten selected sources from current listings,
active contacts, enquiries, logged conversation notes, open tasks, scheduled
appointments, deals and explicitly approved WhatsApp text chats. Sources include
linked property facts where available. A briefing prioritises due work and
today's appointments. Overview counts cover eligible records; the evidence list
is a selection and is not an exhaustive transcript of the workspace.

Archived contacts, deleted leads, excluded or unapproved WhatsApp chats, and CRM
rows captured solely from those chats are omitted. Failed, cancelled and
uncertain outbound messages are not evidence of sent replies. Provider
acceptance is distinguished from delivery. Photo and PDF contents, account
credentials, email addresses and phone numbers are not selected as dedicated
fields. Freeform saved notes may contain personal details entered by the agent.

The renderer talks only to Sylon's protected local backend. The backend calls
LM Studio and checks record eligibility again before sending and displaying a
result. Replies need valid citations to the supplied records. These checks do
not guarantee that every sentence is correct. Review important facts against
the source. There is no automatic sending, booking, task editing or tool
execution in this connection. Conversation history is not retained across a
reload; the previous source references support short follow-up questions.

`GET /api/assistant/usage` includes the local model's reported token counts,
request counts and failures for the last thirty recorded days. It records no
question or answer text.

## Getting ready for an agent pilot

This connection proves local AI in the current desktop app. Before distributing
a cohesive multi-device product, complete these existing workstreams:

1. [Shared workspace storage and migration (#97)](https://github.com/saxmansavill-rgb/sylon-app/issues/97)
   so Mac, Windows and phone sessions use the same agency records, with tested
   permissions, backups and recovery.
2. Choose the agent-facing AI hosting and model policy. A model on Sax's Mac
   does not serve other agents' computers. Compare supported local setups with
   a privately configured hosted provider before choosing the installation flow.
3. Complete real email and WhatsApp connection checks with test accounts, then
   run the enquiry → follow-up → appointment → deal flow with pilot agents.
4. [Signed installers, updates and OS checks (#91)](https://github.com/saxmansavill-rgb/sylon-app/issues/91)
   and the final UI and accessibility review before wider distribution.
