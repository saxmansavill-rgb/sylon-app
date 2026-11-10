import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { HttpError } from './listing-details.mjs';

const dayMs = 24 * 60 * 60 * 1000;
const rand = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 });

function sameSecret(a, b) {
  const left = Buffer.from(a ?? '');
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function normalize(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function routeMessage(text, listing) {
  const message = normalize(text);
  if (/\b(lease|tenancy agreement|rental agreement)\b/.test(message)) {
    return { title: 'Review lease request', reason: 'The contact asked about a lease or rental agreement.', urgent: true };
  }
  if (/\b(otp|offer to purchase|sign|signature|signing|contract|agreement|document|paperwork)\b/.test(message)) {
    return { title: 'Review document or signature request', reason: 'This request involves a document, offer or signature.', urgent: true };
  }
  if (/\b(payment|pay|deposit|bank|account|refund|invoice|transfer|negotiate|discount|accept|counteroffer|offer|approve|approval|complaint)\b/.test(message)) {
    return { title: 'Review decision or payment request', reason: 'The agent needs to review this decision or financial request.', urgent: true };
  }
  if (/^(ok|okay|thanks|thank you|thanks a lot|great thanks)$/.test(message)) return { noReply: true };
  if (/^(hi|hello|hey|good morning|good afternoon)$/.test(message)) {
    return { reply: 'Hello! I’m Sylon, the agent’s assistant. Which property are you asking about?' };
  }
  if (listing) {
    const name = normalize(listing.title);
    const question = (' ' + message + ' ').replace(' ' + name + ' ', ' property ').trim();
    if (/^(?:hi )?(?:(?:what is|what s|can you tell me) (?:the )?)?(?:asking price|price|how much)(?: (?:for|of|is) (?:the )?property)?$/.test(question)) {
      return { reply: 'The listed asking price for ' + listing.title + ' is ' + rand.format(listing.price) + '.' };
    }
    if (/^(?:hi )?(?:where is (?:the )?property|where is it|(?:what area is|what s the area of) (?:the )?property)$/.test(question)) {
      return { reply: listing.title + ' is listed in ' + listing.area + '.' };
    }
  }
  return { title: 'Review WhatsApp enquiry', reason: 'Sylon couldn’t answer this confidently from the listing details.', urgent: /\b(urgent|asap|today|overdue)\b/.test(message) };
}

function parseMessages(payload, phoneId) {
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) {
    throw new HttpError(400, 'Expected a WhatsApp Business event.');
  }
  const incoming = [];
  for (const entry of payload.entry) {
    if (!Array.isArray(entry?.changes)) continue;
    for (const change of entry.changes) {
      const value = change?.value;
      if (change?.field !== 'messages' || value?.metadata?.phone_number_id !== phoneId || !Array.isArray(value.messages)) continue;
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      for (const message of value.messages) {
        if (message?.type === 'reaction') continue;
        if (typeof message?.id !== 'string' || !message.id || message.id.length > 512 ||
            typeof message.from !== 'string' || !/^\d{7,15}$/.test(message.from)) continue;
        const name = contacts.find(contact => contact?.wa_id === message.from)?.profile?.name;
        const text = typeof message.text?.body === 'string' ? message.text.body.trim().slice(0, 4096) : '';
        const seconds = typeof message.timestamp === 'string' && /^\d{1,10}$/.test(message.timestamp) ? Number(message.timestamp) : 0;
        incoming.push({
          id: message.id, sender: message.from,
          contact: typeof name === 'string' ? name.trim().slice(0, 100) : '',
          at: seconds ? new Date(seconds * 1000).toISOString() : null,
          text: text || 'Attachment or non-text message. Open the chat in WhatsApp to review it.',
          type: message.type === 'text' && text ? 'text' : 'attachment'
        });
      }
    }
  }
  return incoming.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
}

function findListing(text, thread, listings) {
  const query = ' ' + normalize(text) + ' ';
  const matches = listings.filter(listing => query.includes(' ' + normalize(listing.title) + ' '));
  if (matches.length > 1) return undefined;
  if (matches.length === 1) return matches[0];
  // A price query with extra text is rejected by the reply rules even with a prior listing.
  return listings.find(listing => listing.id === thread.listingId);
}

function requestHandoff(thread, decision, message) {
  const previous = thread.handoff;
  if (previous?.status === 'waiting' || previous?.status === 'owned') {
    if (decision.urgent && !previous.urgent) {
      thread.handoff = { ...previous, ...decision, messageId: message.id };
    }
    return;
  }
  thread.handoff = {
    ...decision, status: 'waiting', messageId: message.id, openedAt: new Date().toISOString()
  };
}

function windowOpen(at) {
  if (!at) return false;
  const age = Date.now() - Date.parse(at);
  return age >= 0 && age < dayMs;
}

export function createWhatsApp({ store, env = process.env, fetchMessage = fetch }) {
  const { WHATSAPP_APP_SECRET: secret, WHATSAPP_VERIFY_TOKEN: verifyToken,
    WHATSAPP_PHONE_NUMBER_ID: phoneId, WHATSAPP_ACCESS_TOKEN: token, WHATSAPP_GRAPH_VERSION: version } = env;
  const configured = Boolean(secret && verifyToken && /^\d+$/.test(phoneId ?? ''));
  const canSend = configured && Boolean(token && /^v\d+\.\d+$/.test(version ?? ''));
  const autoReply = canSend && env.WHATSAPP_AUTO_REPLY === '1';

  async function sendText(sender, text) {
    if (!canSend) throw new HttpError(503, 'WhatsApp sending is not configured.');
    const response = await fetchMessage('https://graph.facebook.com/' + version + '/' + phoneId + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: sender, type: 'text', text: { body: text, preview_url: false } }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new HttpError(502, 'WhatsApp did not accept the reply. Check the conversation before retrying.');
    const result = await response.json();
    if (typeof result.messages?.[0]?.id !== 'string') throw new HttpError(502, 'Could not confirm the WhatsApp reply.');
    return result.messages[0].id;
  }

  async function deliverAutomatic(threadId, messageId) {
    let claimed = false;
    await store.update(workspace => {
      const thread = workspace.whatsappThreads.find(row => row.id === threadId);
      const message = thread?.messages.find(row => row.id === messageId);
      if (message?.autoState !== 'queued') return;
      // Persist the claim before the network call so repeated events never resend.
      message.autoState = thread.handoff || !autoReply || !windowOpen(message.at) ? 'skipped' : 'attempted';
      claimed = message.autoState === 'attempted';
    });
    if (!claimed) return;
    await store.update(async workspace => {
      const thread = workspace.whatsappThreads.find(row => row.id === threadId);
      const message = thread.messages.find(row => row.id === messageId);
      if (thread.handoff || !windowOpen(message.at)) {
        message.autoState = 'skipped';
        return;
      }
      try {
        const id = await sendText(thread.sender, message.suggestedReply);
        thread.messages.push({ id, direction: 'sylon', text: message.suggestedReply, at: new Date().toISOString() });
        message.autoState = 'sent';
      } catch {
        message.autoState = 'uncertain';
        requestHandoff(thread, { title: 'Check WhatsApp reply', reason: 'Sylon couldn’t confirm that its reply was sent. Check the chat before replying.', urgent: false }, message);
      }
    });
  }

  async function receive(raw, signature) {
    if (!configured) throw new HttpError(404, 'WhatsApp is not configured.');
    const expected = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    if (!sameSecret(signature, expected)) throw new HttpError(403, 'Invalid WhatsApp signature.');
    let payload;
    try { payload = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid WhatsApp event.'); }
    const incoming = parseMessages(payload, phoneId);
    if (!incoming.length) return;
    const outbound = new Map();
    await store.update(workspace => {
      for (const input of incoming) {
        let thread = workspace.whatsappThreads.find(row => row.sender === input.sender && row.phoneId === phoneId);
        if (!thread) {
          thread = { id: randomUUID(), phoneId, sender: input.sender, contact: input.contact || '+' + input.sender, listingId: '', messages: [], handoff: null };
          workspace.whatsappThreads.unshift(thread);
        }
        let message = thread.messages.find(row => row.id === input.id);
        if (!message) {
          const { id, at, text, type } = input;
          message = { id, at, text, type, direction: 'incoming' };
          thread.messages.push(message);
          thread.contact = input.contact || thread.contact;
          const listing = findListing(text, thread, workspace.listings.filter(row => row.status === 'Active' || row.status === 'Under offer'));
          if (listing) thread.listingId = listing.id;
          const decision = type === 'text' ? routeMessage(text, listing) : {
            title: 'Review WhatsApp attachment', reason: 'This message needs a person to review the attachment in WhatsApp.', urgent: true
          };
          if (decision.noReply) continue;
          if (!decision.reply) requestHandoff(thread, decision, message);
          else if (thread.handoff?.status === 'resolved') {
            requestHandoff(thread, { title: 'New message in agent chat', reason: 'The contact replied while the agent still controls this conversation.', urgent: false }, message);
          } else if (!thread.handoff && autoReply && windowOpen(at)) {
            message.autoState = 'queued';
            message.suggestedReply = decision.reply;
          }
        }
        if (message.autoState === 'queued') outbound.set(message.id, thread.id);
      }
    });
    for (const [messageId, threadId] of outbound) await deliverAutomatic(threadId, messageId);
  }

  async function action(id, data) {
    let sendRequested = false;
    await store.update(async workspace => {
      const thread = workspace.whatsappThreads.find(row => row.id === id);
      if (!thread) throw new HttpError(404, 'WhatsApp conversation not found.');
      const status = thread.handoff?.status;
      switch (data.action) {
        case 'take-over':
          if (status !== 'waiting' && status !== 'owned') throw new HttpError(409, 'This chat is no longer waiting for takeover.');
          thread.handoff.status = 'owned';
          break;
        case 'resolve':
          if (status !== 'owned') throw new HttpError(409, 'Take over this chat before marking it handled.');
          thread.handoff.status = 'resolved';
          break;
        case 'resume':
          if (status !== 'resolved') throw new HttpError(409, 'Mark the handoff handled before returning it to Sylon.');
          thread.handoff = null;
          break;
        case 'reply': {
          if (status !== 'owned') throw new HttpError(409, 'Take over this chat before replying.');
          if (thread.phoneId !== phoneId || !canSend) throw new HttpError(503, 'WhatsApp sending is not configured for this chat.');
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          if (!text || text.length > 4096) throw new HttpError(400, 'Enter a reply of 1 to 4,096 characters.');
          if (typeof data.requestId !== 'string' || !/^[a-f\d-]{36}$/i.test(data.requestId)) throw new HttpError(400, 'Invalid reply identifier.');
          if (thread.messages.some(message => message.requestId === data.requestId)) return;
          if (!thread.messages.some(message => message.direction === 'incoming' && windowOpen(message.at))) {
            throw new HttpError(409, 'The WhatsApp reply window has closed. Continue in WhatsApp.');
          }
          // Record the attempt in a separate persisted update before sending below.
          thread.messages.push({ id: randomUUID(), requestId: data.requestId, direction: 'agent', text, at: new Date().toISOString(), delivery: 'attempted' });
          sendRequested = true;
          break;
        }
        default:
          throw new HttpError(400, 'Choose a valid WhatsApp action.');
      }
    });
    if (!sendRequested) return;
    await store.update(async workspace => {
      const thread = workspace.whatsappThreads.find(row => row.id === id);
      const message = thread.messages.find(row => row.requestId === data.requestId);
      if (thread.handoff?.status !== 'owned') {
        message.delivery = 'cancelled';
        return;
      }
      try {
        message.id = await sendText(thread.sender, message.text);
        message.delivery = 'accepted';
      } catch {
        message.delivery = 'uncertain';
      }
    });
  }

  return {
    status: { configured, canSend, autoReply },
    challenge(query) {
      if (!configured) throw new HttpError(404, 'WhatsApp is not configured.');
      const challenge = query.get('hub.challenge');
      if (query.get('hub.mode') !== 'subscribe' || !sameSecret(query.get('hub.verify_token'), verifyToken) ||
          !challenge || !/^\d{1,64}$/.test(challenge)) throw new HttpError(403, 'Invalid WhatsApp verification request.');
      return challenge;
    },
    receive,
    action
  };
}
