import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { HttpError } from './listing-details.mjs';
import { recordPreparedDraft } from './overview.mjs';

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
  const message = normalize(text.replace(/https?:\/\/\S+/gi, ' '));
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
    return { draftText: 'Hello! I’m Sylon, the agent’s assistant. Which property are you asking about?' };
  }
  if (listing) {
    const name = normalize(listing.title);
    const question = (' ' + message + ' ').replace(' ' + name + ' ', ' property ').trim();
    if (/^(?:hi )?(?:(?:what is|what s|can you tell me) (?:the )?)?(?:asking price|price|how much)(?: (?:for|of|is) (?:the )?property)?$/.test(question)) {
      return { draftText: 'The listed asking price for ' + listing.title + ' is ' + rand.format(listing.price) + '.' };
    }
    if (/^(?:hi )?(?:where is (?:the )?property|where is it|(?:what area is|what s the area of) (?:the )?property)$/.test(question)) {
      return { draftText: listing.title + ' is listed in ' + listing.area + '.' };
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

function property24Path(value) {
  try {
    const url = new URL(value.replace(/[).,;!?]+$/, ''));
    if (url.protocol === 'https:' && ['www.property24.com', 'property24.com'].includes(url.host) && !url.username && !url.password) {
      return url.pathname.replace(/\/$/, '');
    }
  } catch { /* Ignore links that are not valid URLs. */ }
  return null;
}

function listingContext(text, thread, listings) {
  const links = text.match(/https?:\/\/\S+/gi) ?? [];
  if (!links.length) return { listing: findListing(text, thread, listings) };
  const paths = links.map(property24Path);
  const matches = listings.filter(row => row.property24Url && paths.includes(property24Path(row.property24Url)));
  const listing = paths.every(Boolean) && matches.length === 1 && paths.every(path => path === property24Path(matches[0].property24Url)) ? matches[0] : undefined;
  return { listing, verifiedLink: Boolean(listing), hasLink: true };
}

function routineReply(message, listing, contact, decision) {
  if (!listing || decision.urgent || decision.noReply) return null;
  const query = normalize(message.text.replace(/https?:\/\/\S+/gi, ' '));
  if (/^(?:(?:hi|hey|hello) )?(?:is (?:it|this|this property|the property|this flat|the flat) (?:still )?available|still available)$/.test(query)) {
    const firstName = contact.match(/^[\p{L}][\p{L}'’-]{0,30}(?=\s|$)/u)?.[0];
    const greeting = firstName ? `Hi ${firstName}!` : 'Hi!';
    return listing.status === 'Active' ? `${greeting} Yes, it’s still listed as available. Would you like to arrange a time to view it?` :
      `${greeting} The property is currently listed as under offer. Would you like the agent to keep you updated?`;
  }
  return decision.draftText ?? null;
}

function modelMayReply(message) {
  return /\b(property|listing|house|flat|apartment|view|viewing|available|availability|bedrooms?|bathrooms?|parking|price|area|location|sqm)\b/i.test(message.text.replace(/https?:\/\/\S+/gi, ' '));
}

function requestHandoff(thread, decision, message) {
  const previous = thread.handoff;
  if (previous?.status === 'waiting' || previous?.status === 'owned') {
    if (previous.manual || (decision.urgent && !previous.urgent)) {
      thread.handoff = { ...previous, ...decision, manual: false, messageId: message.id };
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

export function createWhatsApp({ store, env = process.env, fetchMessage = fetch, brain = null, delay = wait, active = () => true }) {
  const { WHATSAPP_APP_SECRET: secret, WHATSAPP_VERIFY_TOKEN: verifyToken,
    WHATSAPP_PHONE_NUMBER_ID: phoneId, WHATSAPP_ACCESS_TOKEN: token, WHATSAPP_GRAPH_VERSION: version } = env;
  const configured = Boolean(secret && verifyToken && /^\d+$/.test(phoneId ?? ''));
  const canSend = configured && Boolean(token && /^v\d+\.\d+$/.test(version ?? ''));
  const autoReply = canSend && env.WHATSAPP_AUTO_REPLY === '1';
  const eligibleListings = workspace => workspace.listings.filter(row => row.status === 'Active' || row.status === 'Under offer');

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

  function saveDraft(workspace, thread, message, text, generatedBy) {
    const event = recordPreparedDraft(workspace, { source: 'whatsapp', recordId: thread.id, contact: thread.contact });
    thread.draft = { text, messageId: message.id, createdAt: event.createdAt, generatedBy };
  }

  async function prepareDraft({ threadId, messageId, localDraft }) {
    let text;
    let failed = false;
    try {
      text = await brain.draft(threadId, messageId);
    } catch {
      failed = true;
    }
    await store.update(workspace => {
      const thread = workspace.whatsappThreads.find(row => row.id === threadId);
      const message = thread?.messages.findLast(row => row.direction === 'incoming');
      if (thread?.brainAccess !== 'approved' || thread.handoff || message?.id !== messageId) return false;
      if (text) saveDraft(workspace, thread, message, text, 'model');
      else if (failed && localDraft) saveDraft(workspace, thread, message, localDraft, 'rules');
      else requestHandoff(thread, { title: 'Review WhatsApp enquiry', reason: 'Sylon couldn’t prepare a reliable reply for this message.', urgent: false }, message);
    });
  }

  const needsReview = { title: 'Review WhatsApp enquiry', reason: 'Sylon couldn’t verify a reply for this message.', urgent: false };
  const sendUnconfirmed = { title: 'Check WhatsApp reply', reason: 'Sylon couldn’t confirm the send. Check WhatsApp before replying again.', urgent: true };

  function pendingReply(workspace, threadId, messageId) {
    const thread = workspace.whatsappThreads.find(row => row.id === threadId);
    const message = thread?.messages.findLast(row => row.direction === 'incoming');
    if (thread?.pendingReply?.messageId !== messageId || message?.id !== messageId) return null;
    return { thread, message, ...listingContext(message.text, thread, eligibleListings(workspace)) };
  }

  function allowedToSend({ thread, message, listing, verifiedLink }) {
    return active() && !thread.handoff && thread.brainAccess !== 'excluded' &&
      (thread.brainAccess === 'approved' || verifiedLink) && listing && windowOpen(message.at);
  }

  async function sendRoutineReply({ threadId, messageId, dueAt }) {
    await delay(Math.max(0, dueAt - Date.now()));
    const before = pendingReply(store.snapshot(), threadId, messageId);
    if (!before) return;
    let modelText;
    let useFallback = !brain;
    if (brain && allowedToSend(before)) {
      try {
        modelText = await brain.draft(threadId, messageId, {
          automatic: true, verifiedListingId: before.verifiedLink ? before.listing.id : undefined
        });
      } catch { useFallback = true; }
      if (modelText && /https?:\/\/|www\.|\b\d{7,}\b/i.test(modelText)) modelText = null;
    }
    const attemptId = randomUUID();
    let attempted = false;
    await store.update(workspace => {
      const current = pendingReply(workspace, threadId, messageId);
      if (!current) return false;
      const { thread, message, listing } = current;
      delete thread.pendingReply;
      if (thread.handoff || thread.brainAccess === 'excluded' || !active()) return;
      const decision = routeMessage(message.text, listing);
      const text = allowedToSend(current) && !decision.urgent && (useFallback ?
        routineReply(message, listing, thread.contact, decision) :
        JSON.stringify(listing) === JSON.stringify(before.listing) && modelText);
      if (!text) return requestHandoff(thread, needsReview, message);
      thread.messages.push({ id: attemptId, direction: 'sylon', inReplyTo: messageId, text, at: new Date().toISOString(), delivery: 'attempted' });
      attempted = true;
    });
    if (!attempted) return;
    await store.update(async workspace => {
      const thread = workspace.whatsappThreads.find(row => row.id === threadId);
      const outbound = thread.messages.find(row => row.id === attemptId);
      const message = thread.messages.findLast(row => row.direction === 'incoming');
      const context = listingContext(message.text, thread, eligibleListings(workspace));
      if (message.id !== messageId || !allowedToSend({ thread, message, ...context }) ||
          JSON.stringify(context.listing) !== JSON.stringify(before.listing)) {
        outbound.delivery = 'cancelled';
        if (message.id === messageId && !thread.handoff && thread.brainAccess !== 'excluded' && active()) requestHandoff(thread, needsReview, message);
        return;
      }
      try {
        outbound.id = await sendText(thread.sender, outbound.text);
        outbound.delivery = 'accepted';
        (workspace.activity ??= []).push({ id: randomUUID(), type: 'reply_sent', source: 'whatsapp', recordId: thread.id,
          contact: thread.contact, createdAt: new Date().toISOString() });
      } catch {
        outbound.delivery = 'uncertain';
        requestHandoff(thread, sendUnconfirmed, message);
      }
    });
  }

  function recover() {
    const jobs = [];
    const recovered = store.update(workspace => {
      let changed = false;
      for (const thread of workspace.whatsappThreads.filter(row => row.phoneId === phoneId)) {
        for (const message of thread.messages.filter(row => row.direction === 'sylon' && row.delivery === 'attempted')) {
          message.delivery = 'uncertain';
          requestHandoff(thread, sendUnconfirmed, { id: message.inReplyTo });
          changed = true;
        }
        if (thread.pendingReply && autoReply) jobs.push({ threadId: thread.id, ...thread.pendingReply });
        if (thread.pendingReply && !autoReply) {
          requestHandoff(thread, needsReview, { id: thread.pendingReply.messageId });
          delete thread.pendingReply;
          changed = true;
        }
      }
      return changed;
    });
    return recovered.then(() => Promise.all(jobs.map(sendRoutineReply)));
  }

  async function receive(raw, signature) {
    if (!configured) throw new HttpError(404, 'WhatsApp is not configured.');
    const expected = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    if (!sameSecret(signature, expected)) throw new HttpError(403, 'Invalid WhatsApp signature.');
    let payload;
    try { payload = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid WhatsApp event.'); }
    const incoming = parseMessages(payload, phoneId);
    if (!incoming.length) return;
    const pendingDrafts = new Map();
    const scheduled = new Map();
    await store.update(workspace => {
      let changed = false;
      for (const input of incoming) {
        let thread = workspace.whatsappThreads.find(row => row.sender === input.sender && row.phoneId === phoneId);
        if (!thread) {
          thread = { id: randomUUID(), phoneId, sender: input.sender, contact: input.contact || '+' + input.sender, listingId: '', messages: [], handoff: null };
          workspace.whatsappThreads.unshift(thread);
        }
        if (thread.messages.some(row => row.id === input.id)) continue;
        const { id, at, text, type } = input;
        const message = { id, at, text, type, direction: 'incoming' };
        const latestIndex = thread.messages.findLastIndex(row => row.direction === 'incoming');
        const latest = thread.messages[latestIndex];
        if (at && latest?.at && at < latest.at) {
          thread.messages.splice(latestIndex, 0, message);
          changed = true;
          if (thread.pendingReply && thread.brainAccess !== 'excluded') {
            const lateDecision = routeMessage(text);
            if (type === 'attachment' || lateDecision.urgent) {
              delete thread.pendingReply;
              scheduled.delete(thread.id);
              requestHandoff(thread, type === 'attachment' ? { ...needsReview, urgent: true } : lateDecision, message);
            }
          }
          continue;
        }
        thread.messages.push(message);
        delete thread.pendingReply;
        scheduled.delete(thread.id);
        changed = true;
        thread.contact = input.contact || thread.contact;
        const { listing, verifiedLink, hasLink } = listingContext(text, thread, eligibleListings(workspace));
        if (listing || hasLink) thread.listingId = listing?.id ?? '';
        const decision = type === 'text' ? routeMessage(text, listing) : {
          title: 'Review WhatsApp attachment', reason: 'This message needs a person to review the attachment in WhatsApp.', urgent: true
        };
        if (decision.noReply || thread.brainAccess === 'excluded') continue;
        thread.draft = null;
        if (autoReply && listing && !thread.handoff && !decision.urgent && windowOpen(message.at) &&
            (thread.brainAccess === 'approved' || verifiedLink) && (routineReply(message, listing, thread.contact, decision) ||
              (brain && modelMayReply(message)))) {
          thread.pendingReply = { messageId: message.id, dueAt: Date.now() + 5000 };
          scheduled.set(thread.id, { threadId: thread.id, ...thread.pendingReply });
        } else if (brain && thread.brainAccess === 'approved' && !thread.handoff && !decision.urgent && !autoReply) {
          pendingDrafts.set(thread.id, { threadId: thread.id, messageId: message.id, localDraft: decision.draftText });
        } else if (!decision.draftText) {
          requestHandoff(thread, decision, message);
          if (autoReply && decision.urgent && type === 'text') {
            saveDraft(workspace, thread, message, 'Thanks for your message. I’ll review your request and get back to you.', 'rules');
          }
        } else if (thread.handoff?.status === 'resolved') {
          requestHandoff(thread, { title: 'New message in agent chat', reason: 'The contact replied while the agent still controls this conversation.', urgent: false }, message);
        } else if (!thread.handoff) {
          saveDraft(workspace, thread, message, decision.draftText, 'rules');
        }
      }
      return changed;
    });
    if (scheduled.size || pendingDrafts.size) {
      return { complete: Promise.all([...Array.from(scheduled.values(), sendRoutineReply), ...Array.from(pendingDrafts.values(), prepareDraft)]) };
    }
  }

  async function action(id, data) {
    let sendRequested = false;
    await store.update(async workspace => {
      const thread = workspace.whatsappThreads.find(row => row.id === id);
      if (!thread) throw new HttpError(404, 'WhatsApp conversation not found.');
      const status = thread.handoff?.status;
      switch (data.action) {
        case 'approve-ai':
          thread.brainAccess = 'approved';
          break;
        case 'exclude-ai':
          thread.brainAccess = 'excluded';
          thread.draft = null;
          delete thread.pendingReply;
          break;
        case 'take-over':
          delete thread.pendingReply;
          if (!status) {
            thread.handoff = { status: 'owned', manual: true };
          } else {
            if (status !== 'waiting' && status !== 'owned') throw new HttpError(409, 'This chat is no longer waiting for takeover.');
            thread.handoff.status = 'owned';
          }
          break;
        case 'resolve':
          if (status !== 'owned') throw new HttpError(409, 'Take over this chat before marking it handled.');
          thread.handoff.status = 'resolved';
          thread.draft = null;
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
        thread.draft = null;
      } catch {
        message.delivery = 'uncertain';
      }
    });
  }

  return {
    status: { configured, canSend, autoReply },
    recover,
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
