import { onboardingEmail } from './onboarding-email.mjs';
import { prepareTeamDatabaseURL } from './postgres-storage.mjs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { openJsonStore } from './store.mjs';
import { HttpError } from './listing-details.mjs';
import { assignableRoles } from './agency.mjs';
import { actorFor, can, must, normalizeRole } from './permissions.mjs';
import { createOnboardingMailer, publicDownload } from './onboarding-mail.mjs';
import { secretBox, secretToken, tokenHash, validToken } from './onboarding-secrets.mjs';
import { accountEmail } from './account-email.mjs';
import { mailProblem, notSent } from './mail-problems.mjs';
import { gmailConfirmation, htmlToText, mailbox, parseInboundEmail, verifyResendSignature } from './inbound-email.mjs';

const emailOf = accountEmail;
const displayName = value => typeof value === 'string' && value.trim().length <= 100 ? value.trim() : '';
const maxAge = 15 * 60_000;
const oauthCookie = 'sylon_oauth';
const safeEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(Buffer.from(tokenHash(a)), Buffer.from(tokenHash(b)));
const challengeOf = value => createHash('sha256').update(value).digest('base64url');
const stamp = () => new Date().toISOString();
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,100}$/.test(value) ? value : randomUUID();

function cookieValue(request, name) {
  return request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1) ?? '';
}

async function boundedJson(response) {
  if (!response.ok) throw new HttpError(503, 'Google sign-in is unavailable. Try again or use your email.');
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError(503, 'Google returned an unreadable sign-in response.');
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65_536) { await reader.cancel(); throw new Error(); }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw new HttpError(503, 'Google returned an unreadable sign-in response.'); }
  finally { reader.releaseLock(); }
}

export async function openOnboarding({ directory, accounts, origin, env = process.env,
  verifyDatabase, rollbackDatabase = async () => {},
  testDatabase = verifyDatabase, updateDatabasePassword = async () => {},
  fetchResponse = fetch, mailTransport, verifyGoogleIdentity, reloadWhatsApp = async () => {}, receiveEmail = async () => ({ ignored: true }) } = {}) {
  const enabled = env.SYLON_TEAM_ONBOARDING === '1';
  const site = origin instanceof URL ? origin : origin ? new URL(origin) : null;
  if (enabled && !site) throw new Error('Team setup needs Sylon’s public origin.');
  const box = secretBox(env.SYLON_SECRET_KEY);
  const registry = await openJsonStore(directory, 'onboarding', () => ({ connections: [], registrations: [], outbox: [], oauth: [], desktop: [], channels: [] }), state => {
    for (const key of ['connections', 'registrations', 'outbox', 'oauth', 'desktop', 'channels']) state[key] ??= [];
  });
  const mail = createOnboardingMailer({ env, transport: mailTransport, fetchResponse });
  const downloads = { mac: publicDownload(env.SYLON_MAC_INSTALLER_URL), windows: publicDownload(env.SYLON_WINDOWS_INSTALLER_URL) };
  const google = Boolean(env.SYLON_GOOGLE_CLIENT_ID && env.SYLON_GOOGLE_CLIENT_SECRET && site && box.ready);
  const callback = site && new URL('/api/auth/google/callback', site).href;
  const inboundDomain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(env.SYLON_INBOUND_EMAIL_DOMAIN?.trim() ?? '') ? env.SYLON_INBOUND_EMAIL_DOMAIN.trim().toLowerCase() : '';
  const inboundSecret = env.SYLON_RESEND_WEBHOOK_SECRET?.trim() ?? '';
  const resendKey = (env.SYLON_RESEND_RECEIVING_KEY || env.SYLON_RESEND_API_KEY)?.trim() ?? '';
  const inbound = Boolean(inboundDomain && inboundSecret.startsWith('whsec_') && resendKey);
  const active = new Set();
  const attempts = new Map();
  let googleClient;

  function limited(key, max = 10) {
    const now = Date.now();
    for (const [id, row] of attempts) if (row.until < now) attempts.delete(id);
    const row = attempts.get(key) ?? { count: 0, until: now + maxAge };
    if (row.count >= max || (!attempts.has(key) && attempts.size > 2000)) throw new HttpError(429, 'Too many attempts. Try again later.');
    row.count++; attempts.set(key, row);
  }
  const databaseChecks = new Map();
  async function lock(key, fn) {
    if (active.has(key)) throw new HttpError(409, 'This setup action is already running. Wait a moment.');
    active.add(key); try { return await fn(); } finally { active.delete(key); }
  }
  // Setup runs in agency workspaces: the member as they act there.
  const memberOf = info => actorFor({ id: info.account.id, role: info.role, agency: true });
  function signed(request, owner = false) {
    const info = accounts.setupState(request);
    if (owner) must(memberOf(info), 'agency.setup', undefined, 'Only the principal can change the team setup.');
    return info;
  }
  function manage(request, action = 'channel.settings') {
    const info = signed(request);
    must(memberOf(info), action, undefined, 'Team management access required.');
    return info;
  }
  // Invitations are for roles below the inviter's own; only the principal invites admins.
  const mayInvite = (info, role) => assignableRoles(memberOf(info)).includes(normalizeRole(role));
  // Which saved invitations a member may see and act on: those for branches they can invite to. Rows saved before
  // branches were recorded here follow the live invitation, or the agency's first branch once it has ended.
  function inviteReach(request) {
    const agency = accounts.agency(request);
    if (!agency) return () => true;
    return row => {
      if (!row.branchId && row.secret && accounts.isInviteActive(box.open(row.secret, 'invite/' + row.id), row.workspaceId)) {
        return agency.invites.some(item => item.email === row.email);
      }
      const known = agency.branches.some(branch => branch.id === row.branchId);
      return agency.inviteBranches.includes(known ? row.branchId : agency.branches[0].id);
    };
  }
  function sameScope(request, original, owner = false) {
    const current = signed(request, owner);
    if (current.workspaceId !== original.workspaceId || current.account.id !== original.account.id) throw new HttpError(401, 'Your workspace changed. Reopen setup.');
    return current;
  }
  function link(fragment) { return new URL('/#' + new URLSearchParams(fragment), site).href; }
  function connection(id) { return registry.snapshot().connections.find(row => row.workspaceId === id); }
  // Nothing saved for a closed agency is kept: its database connection, WhatsApp and email details and invitation
  // records. Safe to run again, so a server that stopped half way finishes the job when it starts.
  async function eraseClosed() {
    const closed = new Set(accounts?.closedAgencyIds?.() ?? []);
    if (!closed.size) return;
    const kinds = ['connections', 'channels', 'outbox'];
    const state = registry.snapshot();
    if (!kinds.some(key => state[key].some(row => closed.has(row.workspaceId)))) return;
    await registry.update(next => { for (const key of kinds) next[key] = next[key].filter(row => !closed.has(row.workspaceId)); });
    for (const id of closed) databaseChecks.delete(id);
  }
  // Before an account is deleted: links and invitation records that hold its email address.
  async function forgetEmail(email) {
    await registry.update(state => {
      for (const key of ['registrations', 'outbox']) state[key] = state[key].filter(row => row.email !== email);
    });
  }
  function databaseForWorkspace(id) {
    const saved = connection(id);
    return saved ? { connectionString: box.open(saved.secret, 'database/' + id), revision: saved.revision } : null;
  }
  // WhatsApp Business (Meta Cloud API) credentials, one number per team, stored encrypted.
  function channel(id) { return registry.snapshot().channels.find(row => row.workspaceId === id && row.kind === 'whatsapp'); }
  function channelSecrets(id) { const saved = channel(id); return saved ? JSON.parse(box.open(saved.secret, 'whatsapp/' + id)) : null; }
  function whatsappForWorkspace(id) {
    const saved = channel(id);
    if (!saved || !box.ready) return null;
    const secrets = channelSecrets(id);
    return { WHATSAPP_PHONE_NUMBER_ID: saved.phoneId, WHATSAPP_ACCESS_TOKEN: secrets.token, WHATSAPP_APP_SECRET: secrets.appSecret,
      WHATSAPP_VERIFY_TOKEN: secrets.verifyToken, WHATSAPP_GRAPH_VERSION: saved.graphVersion };
  }
  function channelSummary(id) {
    const saved = channel(id);
    const webhookUrl = new URL('/webhooks/whatsapp/' + id, site).href;
    return { whatsapp: saved ? { saved: true, phoneId: saved.phoneId, displayNumber: saved.displayNumber, verifiedName: saved.verifiedName,
      savedAt: saved.savedAt, webhookUrl, verifyToken: channelSecrets(id).verifyToken } : { saved: false, webhookUrl },
      email: emailSummary(id) };
  }
  // Email forwarding: each team gets a private address on Sylon's receiving domain.
  function emailChannel(id) { return registry.snapshot().channels.find(row => row.workspaceId === id && row.kind === 'email'); }
  function emailSummary(id) {
    if (!inbound) return { available: false };
    const saved = emailChannel(id);
    if (!saved) return { available: true, saved: false };
    return { available: true, saved: true, address: saved.local + '@' + inboundDomain, savedAt: saved.savedAt,
      received: saved.received ?? 0, lastReceivedAt: saved.lastReceivedAt ?? null, confirmation: saved.confirmation ?? null };
  }
  async function saveEmailChannel(request, action) {
    const info = manage(request);
    if (!inbound) throw new HttpError(503, 'Email forwarding isn’t switched on for this server yet.');
    limited('email-channel/' + info.workspaceId, 10);
    sameScope(request, info);
    await registry.update(state => {
      sameScope(request, info);
      const previous = state.channels.find(row => row.workspaceId === info.workspaceId && row.kind === 'email');
      state.channels = state.channels.filter(row => !(row.workspaceId === info.workspaceId && row.kind === 'email'));
      if (action === 'disconnect') return;
      if (previous && action !== 'rotate') { state.channels.push(previous); return; }
      state.channels.push({ workspaceId: info.workspaceId, kind: 'email', local: 'leads-' + secretToken().replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase(),
        savedAt: stamp(), received: 0, lastReceivedAt: null, confirmation: null });
    });
    return channelSummary(info.workspaceId);
  }
  async function rawBody(request, limit) {
    const chunks = []; let length = 0;
    for await (const chunk of request) { length += chunk.length; if (length <= limit) chunks.push(chunk); }
    if (length > limit) throw new HttpError(413, 'The request is too large.');
    return Buffer.concat(chunks);
  }
  async function receivedEmail(id) {
    let response;
    try {
      response = await fetchResponse('https://api.resend.com/emails/receiving/' + encodeURIComponent(id),
        { headers: { Authorization: 'Bearer ' + resendKey }, signal: AbortSignal.timeout(15_000) });
    } catch { throw new HttpError(503, 'Could not fetch the email from Resend.'); }
    if (!response.ok) throw new HttpError(503, 'Resend did not return the email.');
    return response.json();
  }
  async function inboundWebhook(request) {
    if (!inbound) throw new HttpError(404, 'Not found.');
    const raw = await rawBody(request, 256 * 1024);
    if (!verifyResendSignature(inboundSecret, request.headers, raw)) throw new HttpError(401, 'Invalid signature.');
    let event;
    try { event = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON.'); }
    const data = event?.data;
    if (event?.type !== 'email.received' || typeof data?.email_id !== 'string' || !/^[\w-]{8,80}$/.test(data.email_id)) return { ignored: true };
    const recipients = ['to', 'cc', 'bcc', 'received_for'].flatMap(key => Array.isArray(data[key]) ? data[key] : [])
      .map(value => mailbox(value).email).filter(value => value.endsWith('@' + inboundDomain));
    const channels = registry.snapshot().channels.filter(row => row.kind === 'email' && recipients.includes(row.local + '@' + inboundDomain));
    if (!channels.length) return { ignored: true };
    const email = await receivedEmail(data.email_id);
    const from = typeof email?.headers?.from === 'string' ? email.headers.from : email?.from ?? data.from;
    const subject = typeof email?.subject === 'string' ? email.subject : data.subject ?? '';
    const text = typeof email?.text === 'string' && email.text.trim() ? email.text : htmlToText(email?.html);
    const results = [];
    for (const row of channels) {
      const confirmation = gmailConfirmation({ from, subject, text });
      if (confirmation) {
        await registry.update(state => { const current = state.channels.find(item => item.workspaceId === row.workspaceId && item.kind === 'email'); if (current) current.confirmation = { ...confirmation, at: stamp() }; });
        results.push({ confirmation: true }); continue;
      }
      const lead = parseInboundEmail({ from, subject, text, teamEmails: accounts.memberEmails?.(row.workspaceId) ?? [] });
      const receipt = await receiveEmail(row.workspaceId, { externalId: 'resend:' + data.email_id, occurredAt: typeof data.created_at === 'string' ? data.created_at : undefined, lead });
      if (!receipt?.ignored && !receipt?.duplicate) await registry.update(state => {
        const current = state.channels.find(item => item.workspaceId === row.workspaceId && item.kind === 'email');
        if (current) { current.received = (current.received ?? 0) + 1; current.lastReceivedAt = stamp(); }
      });
      results.push(receipt);
    }
    return { received: true, results: results.length };
  }
  async function saveWhatsApp(request, data) {
    const info = manage(request);
    if (!box.ready) throw new HttpError(503, 'This server cannot store connection secrets yet. Ask its owner to set SYLON_SECRET_KEY.');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Enter your WhatsApp Business details.');
    const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
    const previous = channel(info.workspaceId) ? channelSecrets(info.workspaceId) : null;
    const phoneId = text(data.phoneNumberId, 40) || channel(info.workspaceId)?.phoneId || '';
    const token = text(data.accessToken, 1000) || previous?.token || '';
    const appSecret = text(data.appSecret, 100) || previous?.appSecret || '';
    const graphVersion = /^v\d{2}\.\d$/.test(text(data.graphVersion, 10)) ? text(data.graphVersion, 10) : channel(info.workspaceId)?.graphVersion ?? 'v23.0';
    if (!/^\d{5,30}$/.test(phoneId)) throw new HttpError(400, 'Enter the Phone number ID from Meta (digits only), not the phone number itself.');
    if (!/^[A-Za-z0-9_.|-]{20,1000}$/.test(token)) throw new HttpError(400, 'Enter the permanent access token from your Meta system user.');
    if (!/^[a-f0-9]{32}$/i.test(appSecret)) throw new HttpError(400, 'Enter the 32-character App secret from your Meta app (App settings → Basic).');
    if (registry.snapshot().channels.some(row => row.kind === 'whatsapp' && row.phoneId === phoneId && row.workspaceId !== info.workspaceId)) {
      throw new HttpError(409, 'This WhatsApp number is already connected to another Sylon team.');
    }
    limited('whatsapp/' + info.workspaceId, 10);
    let response;
    try {
      response = await fetchResponse('https://graph.facebook.com/' + graphVersion + '/' + phoneId + '?fields=display_phone_number,verified_name',
        { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(12_000) });
    } catch { throw new HttpError(503, 'Sylon could not reach Meta. Check your connection and try again.'); }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = typeof body?.error?.message === 'string' ? ': ' + body.error.message.slice(0, 160) : '.';
      throw new HttpError(400, 'Meta did not accept this Phone number ID and access token' + reason);
    }
    const verifyToken = previous?.verifyToken ?? secretToken();
    sameScope(request, info);
    await registry.update(state => {
      sameScope(request, info);
      state.channels = state.channels.filter(row => !(row.workspaceId === info.workspaceId && row.kind === 'whatsapp'));
      state.channels.push({ workspaceId: info.workspaceId, kind: 'whatsapp', phoneId, graphVersion, savedAt: stamp(),
        displayNumber: typeof body.display_phone_number === 'string' ? body.display_phone_number.slice(0, 40) : '',
        verifiedName: typeof body.verified_name === 'string' ? body.verified_name.slice(0, 100) : '',
        secret: box.seal(JSON.stringify({ token, appSecret, verifyToken }), 'whatsapp/' + info.workspaceId) });
    });
    await reloadWhatsApp(info.workspaceId, whatsappForWorkspace(info.workspaceId));
    return channelSummary(info.workspaceId);
  }
  async function removeWhatsApp(request) {
    const info = manage(request);
    await registry.update(state => { state.channels = state.channels.filter(row => !(row.workspaceId === info.workspaceId && row.kind === 'whatsapp')); });
    await reloadWhatsApp(info.workspaceId, {});
    return channelSummary(info.workspaceId);
  }
  async function status(request) {
    const info = signed(request);
    const saved = connection(info.workspaceId);
    let database = { connected: Boolean(saved), testedAt: saved?.testedAt ?? null };
    if (saved) {
      try { await verifyDatabase(info.workspaceId,box.open(saved.secret,'database/'+info.workspaceId)); }
      catch (error) {
        // Messages with a status are our own fixed text (databaseConnectionError); anything else stays private.
        database = { connected: false, saved: true, testedAt: saved.testedAt, error: error.status ? error.message : 'Reconnect the saved database before continuing.' };
      }
    }
    sameScope(request, info);
    return { ...info, database, ai: { optional:true, choices:['none','local','key'] },
      step: !database.connected ? 'database' : info.required ? 'team' : 'ready',
      mail: mail.status(), downloads };
  }
  // Everything about a connection string except its password. Only the password of a saved connection may change.
  function endpointOf(value) {
    const url = new URL(value);
    url.password = ''; url.port ||= '5432';
    return url.href;
  }
  const savedDatabase = id => box.open(connection(id).secret, 'database/' + id);
  // Proves the new password first; the saved connection is only replaced once it works.
  async function changePassword(request, info, connectionString) {
    limited('database-password/' + info.workspaceId, 8);
    await testDatabase(info.workspaceId, connectionString);
    sameScope(request, info, true);
    await registry.update(state => {
      sameScope(request, info, true);
      const current = state.connections.find(row => row.workspaceId === info.workspaceId);
      if (!current) throw new HttpError(409, 'This team’s database connection changed. Refresh and try again.');
      Object.assign(current, { secret: box.seal(connectionString, 'database/' + info.workspaceId), revision: randomUUID(), testedAt: stamp() });
    });
    await updateDatabasePassword(info.workspaceId, connectionString);
    sameScope(request, info, true);
    return info.required ? status(request) : { database: { connected: true } };
  }
  async function connectDatabase(request, data) {
    const info = signed(request, true);
    const passwordOnly = data.connectionString === undefined && Boolean(connection(info.workspaceId));
    const migration = () => new HttpError(409, info.required ? 'A database is already connected. Finish setup before requesting a migration.'
      : 'This team is already set up. Database migration needs a separate reviewed transfer.');
    if (!info.required && !connection(info.workspaceId)) throw migration();
    let connectionString;
    if (passwordOnly) {
      if (typeof data.databasePassword !== 'string' || !data.databasePassword || data.databasePassword.length > 1024) throw new HttpError(400, 'Enter your new database password.');
      const url = new URL(savedDatabase(info.workspaceId));
      url.password = encodeURIComponent(data.databasePassword);
      connectionString = url.href;
    } else {
      if (typeof data.connectionString !== 'string' || data.connectionString.length > 2048) throw new HttpError(400, 'Paste the Supabase session connection string.');
      connectionString = prepareTeamDatabaseURL(data.connectionString, data.databasePassword);
    }
    return lock('database/' + info.workspaceId, async () => {
      if (connection(info.workspaceId)) {
        const value = savedDatabase(info.workspaceId);
        const same = safeEqual(value, connectionString);
        if (!same && endpointOf(value) !== endpointOf(connectionString)) throw migration();
        if (!same || !info.required) return changePassword(request, info, connectionString);
        await verifyDatabase(info.workspaceId, value);
        sameScope(request, info, true);
        return status(request);
      }
      const secret = box.seal(connectionString, 'database/' + info.workspaceId);
      await verifyDatabase(info.workspaceId, connectionString);
      try {
        sameScope(request, info, true);
        await registry.update(state => {
          sameScope(request, info, true);
          if (state.connections.some(row => row.workspaceId === info.workspaceId)) throw new HttpError(409, 'This team’s database was connected elsewhere. Refresh setup.');
          state.connections.push({ workspaceId: info.workspaceId, secret, revision: randomUUID(), testedAt: stamp() });
        });
      } catch (error) { await rollbackDatabase(info.workspaceId); throw error; }
      sameScope(request, info, true);
      return status(request);
    });
  }
  // Every open app asks this while an agency's records cannot be reached. They share one check, and a failure stands for
  // 15 seconds, so a changed password is not retried until Supabase pauses sign-ins.
  function databaseProblem(id) {
    const value = savedDatabase(id), recent = databaseChecks.get(id);
    if (recent?.value === value && Date.now() < recent.until) return recent.problem;
    const check = { value, until: Infinity };
    check.problem = (async () => {
      let problem = '';
      // Testing alone would miss a lost writer lease; verifying also reopens the connection when it can.
      try { await testDatabase(id, value); await verifyDatabase(id, value); }
      catch (error) { problem = error.status ? error.message : 'Sylon could not connect to this database.'; }
      check.until = problem ? Date.now() + 15_000 : 0;
      return problem;
    })();
    databaseChecks.set(id, check);
    return check.problem;
  }
  // For a set-up team whose records cannot be reached: what is wrong, and whether this person can fix it.
  async function databaseHealth(request) {
    const info = signed(request);
    if (!connection(info.workspaceId)) return { unavailable: false };
    limited('database-check/' + info.account.id, 60);
    const problem = await databaseProblem(info.workspaceId);
    sameScope(request, info);
    if (!problem) return { unavailable: false };
    const canFix = can(memberOf(info), 'agency.setup');
    return { unavailable: true, canFix, ...(canFix ? { error: problem } : {}) };
  }
  async function deliver(id, collection, message, resend = false, workspaceId = null) {
    const matches = row => row.id === id && (collection !== 'outbox' || row.workspaceId === workspaceId);
    const deliveryKey = collection + '/' + (workspaceId ?? '') + '/' + id;
    return lock('mail/' + deliveryKey, async () => {
      let row = registry.snapshot()[collection].find(matches);
      if (!row || row.delivery === 'revoked' || row.expiresAt < Date.now()) throw new HttpError(400, 'This link is expired. Create a new one.');
      if (row.delivery === 'sent' && !resend) return row;
      const audience = collection === 'outbox' ? 'invitation' : 'own';
      // An email that certainly never left may be sent again as it is; one that may have left needs Resend.
      if (row.delivery === 'uncertain' && !resend && !notSent(row.problem)) throw mailProblem('unconfirmed', audience, 409);
      if (resend && row.sentAt && Date.now() - row.sentAt < 60_000) throw new HttpError(429, 'Wait a minute before resending this email.');
      if ((row.attempts ?? 0) >= 5) throw new HttpError(429, 'This link reached its email limit. Try again later.');
      await registry.update(state => {
        const current = state[collection].find(matches);
        if (!current) throw new HttpError(404, 'This link is no longer available.');
        current.attempts = (current.attempts ?? 0) + 1;
        current.delivery = 'sending';
        delete current.problem;
        if (resend) current.generation = (current.generation ?? 0) + 1;
      });
      row = registry.snapshot()[collection].find(matches);
      try {
        const result = await mail.send({ ...message, id: tokenHash(deliveryKey) + '-' + (row.generation ?? 0) });
        if (result.accepted !== true) throw mailProblem('unconfirmed');
        await registry.update(state => {
          const current = state[collection].find(matches);
          if (current && current.delivery !== 'revoked') { current.delivery = 'sent'; current.sentAt = Date.now(); }
        });
      } catch (error) {
        await registry.update(state => { const current = state[collection].find(matches); if (current && current.delivery !== 'revoked') Object.assign(current, { delivery: 'uncertain', problem: error.mail ?? 'unconfirmed' }); });
        throw error.mail ? mailProblem(error.mail, audience) : error;
      }
      return registry.snapshot()[collection].find(matches);
    });
  }
  async function register(data) {
    if (!mail.status().configured) throw new HttpError(503, 'Account email is not connected on this server yet. Ask its owner to configure the sender.');
    const email = emailOf(data.email), name = displayName(data.name);
    if (!email || !name) throw new HttpError(400, 'Enter your name and a valid email address.');
    if (data.inviteToken && accounts.inviteInfo(data.inviteToken).email !== email) throw new HttpError(400, 'Use the email address on this invitation.');
    limited('register/' + email, 4); limited('register-total', 50);
    const id = requestId(data.requestId);
    const previous = registry.snapshot().registrations.find(row => row.id === id);
    if (previous && (previous.email !== email || previous.name !== name || previous.inviteHash !== (data.inviteToken ? tokenHash(data.inviteToken) : undefined))) throw new HttpError(409, 'This request was already used for another account.');
    let row = registry.snapshot().registrations.find(row => row.id === id && row.email === email && row.expiresAt > Date.now());
    if (!row) {
      const value = secretToken();
      row = { id, email, name, hash: tokenHash(value), secret: box.seal(value, 'registration/' + id), expiresAt: Date.now() + 24 * 60 * 60_000, delivery: 'ready' };
      if (data.inviteToken) { row.inviteHash = tokenHash(data.inviteToken); row.inviteSecret = box.seal(data.inviteToken, 'registration-invite/' + id); }
      await registry.update(state => {
        state.registrations = state.registrations.filter(item => (item.email !== email || item.purpose === 'reset') && item.expiresAt > Date.now());
        state.registrations.push(row);
      });
    }
    const value = box.open(row.secret, 'registration/' + id);
    await deliver(id, 'registrations', { to: email, subject: 'Finish creating your Sylon account',
      ...onboardingEmail({heading:'Your workspace starts here.', greeting:'Hi '+row.name+',', body:'Verify your email to choose your password and set up Sylon.', action:'Verify email and continue', href:link({verify:value}), footer:'This link expires in 24 hours. If you did not request an account, ignore this email.'}),
      text: `Hi ${row.name},\n\nVerify your email and choose your password:\n${link({ verify: value })}\n\nThis link expires in 24 hours. If you did not request an account, ignore this email.\n\nSylon Systems` }, Boolean(data.resend));
    return { sent: true, message: 'Check your inbox and spam folder for the verification link. You’ll choose your password there.' };
  }
  async function finishRegistration(data) {
    if (!validToken(data.token)) throw new HttpError(400, 'This verification link is invalid or expired.');
    return lock('verify/' + tokenHash(data.token), async () => {
      const row = registry.snapshot().registrations.find(row => row.purpose !== 'reset' && row.hash === tokenHash(data.token) && row.expiresAt > Date.now() && !row.usedAt);
      if (!row) throw new HttpError(400, 'This verification link is invalid or expired.');
      const inviteToken = row.inviteSecret ? box.open(row.inviteSecret, 'registration-invite/' + row.id) : undefined;
      const result = await accounts.verifiedAccount({ email: row.email, name: row.name, password: data.password, inviteToken });
      await registry.update(state => { const current = state.registrations.find(item => item.id === row.id); if (current) { current.usedAt = stamp(); delete current.secret; delete current.inviteSecret; } });
      return result;
    });
  }
  async function requestPasswordReset(data) {
    if (!mail.status().configured) throw new HttpError(503, 'Account email is not connected on this server yet. Ask its owner to configure the sender.');
    const email = emailOf(data.email);
    if (!email) throw new HttpError(400, 'Enter a valid email address.');
    limited('reset/' + email, 4); limited('reset-total', 50);
    // The same answer whether or not the account exists, so the form cannot be used to discover accounts.
    const answer = { sent: true, message: 'If an account uses that email, a reset link is on its way. Check your spam folder too. It expires in 1 hour.' };
    if (!accounts.canResetPassword(email)) return answer;
    const id = requestId(data.requestId);
    let row = registry.snapshot().registrations.find(row => row.id === id && row.purpose === 'reset' && row.email === email && row.expiresAt > Date.now() && !row.usedAt);
    if (!row) {
      const value = secretToken();
      row = { id, email, name: '', purpose: 'reset', hash: tokenHash(value), secret: box.seal(value, 'reset/' + id), expiresAt: Date.now() + 60 * 60_000, delivery: 'ready' };
      await registry.update(state => {
        state.registrations = state.registrations.filter(item => !(item.email === email && item.purpose === 'reset') && item.expiresAt > Date.now());
        state.registrations.push(row);
      });
    }
    const value = box.open(row.secret, 'reset/' + id);
    try {
      await deliver(id, 'registrations', { to: email, subject: 'Reset your Sylon password',
        text: `Choose a new password for your Sylon account:\n${link({ reset: value })}\n\nThis link expires in 1 hour and signs you out on your other devices. If you did not ask for this, ignore this email — your password stays the same.\n\nSylon Systems` }, Boolean(data.resend));
    } catch (error) {
      console.error('Password reset email could not be sent:', error.message);
    }
    return answer;
  }
  async function finishPasswordReset(data) {
    if (!validToken(data.token)) throw new HttpError(400, 'This reset link is invalid or expired.');
    return lock('reset/' + tokenHash(data.token), async () => {
      const row = registry.snapshot().registrations.find(row => row.purpose === 'reset' && row.hash === tokenHash(data.token) && row.expiresAt > Date.now() && !row.usedAt);
      if (!row) throw new HttpError(400, 'This reset link is invalid or expired. Ask for a new one.');
      const result = await accounts.resetPassword({ email: row.email, password: data.password });
      await registry.update(state => { const current = state.registrations.find(item => item.id === row.id); if (current) { current.usedAt = stamp(); delete current.secret; } });
      return result;
    });
  }
  const inviteSummary = row => {
    const delivery = row.delivery === 'revoked' ? 'revoked' : row.expiresAt <= Date.now() ? 'expired' :
      row.secret && !accounts.isInviteActive(box.open(row.secret, 'invite/' + row.id), row.workspaceId) ? 'no longer active' : row.delivery;
    return { id: row.id, email: row.email, role: row.role, expiresAt: new Date(row.expiresAt).toISOString(), delivery,
      sentAt: row.sentAt ? new Date(row.sentAt).toISOString() : null };
  };
  async function invite(request, data) {
    const info = manage(request, 'member.invite');
    if (info.required) throw new HttpError(409, 'Finish your team setup before inviting members.');
    const email = emailOf(data.email), role = data.role ?? 'agent';
    if (!email) throw new HttpError(400, 'Enter a valid email address.');
    if (!mayInvite(info, role)) throw new HttpError(403, 'You can invite only roles below your own.');
    const clientId = requestId(data.requestId);
    let row;
    await registry.update(async state => {
      sameScope(request, info);
      row = state.outbox.find(row => row.workspaceId === info.workspaceId && (row.requestId ?? row.id) === clientId);
      if (row && (row.email !== email || row.role !== role)) throw new HttpError(409, 'This request was already used for another invitation.');
      const inReach = inviteReach(request);
      row ??= state.outbox.find(row => row.workspaceId === info.workspaceId && row.email === email && row.role === role && (!data.branchId || !row.branchId || row.branchId === data.branchId) && inReach(row) && row.expiresAt > Date.now() && row.delivery !== 'revoked' && accounts.isInviteActive(box.open(row.secret, 'invite/' + row.id), info.workspaceId));
      if (row) return;
      const invitation = await accounts.inviteAgency(request, { email, role, branchId: data.branchId });
      sameScope(request, info);
      const id = randomUUID();
      row = { id, requestId: clientId, workspaceId: info.workspaceId, email, role, branchId: invitation.branchId, expiresAt: Date.parse(invitation.expiresAt),
        secret: box.seal(invitation.token, 'invite/' + id), delivery: 'ready', createdAt: stamp() };
      state.outbox.push(row);
      state.outbox = state.outbox.filter(item => item.expiresAt > Date.now()).slice(-1000);
    });
    sameScope(request, info);
    return sendInvite(request, row.id, Boolean(data.resend));
  }
  async function sendInvite(request, id, resend = false) {
    const info = manage(request, 'member.invite');
    const row = registry.snapshot().outbox.find(row => row.id === id && row.workspaceId === info.workspaceId);
    if (!row || row.delivery === 'revoked' || !inviteReach(request)(row)) throw new HttpError(404, 'Invitation not found.');
    const value = box.open(row.secret, 'invite/' + row.id);
    if (!accounts.isInviteActive(value, info.workspaceId)) throw new HttpError(409, 'This invitation has expired or has already been accepted.');
    if (!mail.status().configured) return { ...inviteSummary(row), delivery: 'not-configured', copyAvailable: true };
    const onPhone = 'You can also use Sylon on your phone: open ' + site.origin + ' in your phone’s browser and add it to your home screen.';
    const text = [`You have been invited to ${info.name} on Sylon Systems.`, '',
      'Accept your invitation:', link({ invite: value }), '',
      ...(downloads.mac ? ['Download for Mac: ' + downloads.mac] : []),
      ...(downloads.windows ? ['Download for Windows: ' + downloads.windows] : []),
      ...(!downloads.mac && !downloads.windows ? ['Open the invitation link to use the browser or get the app when downloads are ready.'] : []), '',
      'Sign in or create an account using ' + row.email + '. Your team’s shared database is ready. Local AI is optional on each desktop.',
      onPhone,
      'This invitation expires in 72 hours and can be accepted once.', '', 'Sylon Systems'].join('\n');
    const sent = await deliver(row.id, 'outbox', { to: row.email, subject: 'Your Sylon Systems team invitation', text, ...onboardingEmail({heading:'Join your team.', greeting:'You’re invited to '+info.name+'.', body:'Sign in or create your Sylon account using '+row.email+'. Your team’s shared database is ready. '+onPhone, action:'Accept invitation', href:link({invite:value}), footer:'This invitation expires in 72 hours and can be accepted once.'}) }, resend, info.workspaceId);
    sameScope(request, info);
    return inviteSummary(sent);
  }
  async function googleStart(request, desktopId, inviteToken) {
    if (!google) throw new HttpError(503, 'Google sign-in is not configured. Use email sign-in.');
    limited('google-total', 100);
    let desktopFlow;
    if (desktopId) {
      desktopFlow = registry.snapshot().desktop.find(row => row.id === desktopId && row.expiresAt > Date.now() && !row.usedAt && !row.accountId && Number.isInteger(row.returnPort));
      if (!desktopFlow) throw new HttpError(400, 'This sign-in request expired. Return to Sylon and try again.');
      if (desktopFlow.inviteSecret) inviteToken = box.open(desktopFlow.inviteSecret, 'desktop-invite/' + desktopFlow.id);
    }
    if (inviteToken) accounts.inviteInfo(inviteToken);
    const state = secretToken(), browser = secretToken(), verifier = secretToken(), nonce = secretToken(), id = randomUUID();
    await registry.update(next => {
      next.oauth = next.oauth.filter(row => row.expiresAt > Date.now() && !row.usedAt);
      next.oauth.push({ id, hash: tokenHash(state), browser: tokenHash(browser),
        secret: box.seal(JSON.stringify({ verifier, nonce, inviteToken }), 'google/' + id), expiresAt: Date.now() + 10 * 60_000,
        desktopId: desktopFlow?.id ?? null });
    });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: env.SYLON_GOOGLE_CLIENT_ID, redirect_uri: callback, response_type: 'code',
      scope: 'openid email profile', state, nonce, code_challenge: challengeOf(verifier), code_challenge_method: 'S256', prompt: 'select_account' });
    return { url: url.href, cookie: oauthCookie + '=' + browser + '; Path=/api/auth/google; HttpOnly; SameSite=Lax; Max-Age=600' + (site.protocol === 'https:' ? '; Secure' : '') };
  }
  async function googleCallback(request, searchParams) {
    const value = searchParams.get('state'), code = searchParams.get('code');
    if (!google || !validToken(value) || typeof code !== 'string' || !code || code.length > 4096) throw new HttpError(400, 'Google sign-in was cancelled or expired. Try again.');
    return lock('google/' + tokenHash(value), async () => {
      const row = registry.snapshot().oauth.find(row => row.hash === tokenHash(value) && row.expiresAt > Date.now() && !row.usedAt);
      if (!row || !safeEqual(row.browser, tokenHash(cookieValue(request, oauthCookie)))) throw new HttpError(400, 'Google sign-in could not be verified. Start again in the same browser.');
      const { verifier, nonce, inviteToken } = JSON.parse(box.open(row.secret, 'google/' + row.id));
      let tokens;
      try {
        const response = await fetchResponse('https://oauth2.googleapis.com/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code,
            client_id: env.SYLON_GOOGLE_CLIENT_ID, client_secret: env.SYLON_GOOGLE_CLIENT_SECRET, redirect_uri: callback,
            grant_type: 'authorization_code', code_verifier: verifier }).toString() });
        tokens = await boundedJson(response);
      } catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(503, 'Google sign-in is unavailable. Use email or try again.'); }
      if (typeof tokens.id_token !== 'string' || tokens.id_token.length > 20_000) throw new HttpError(401, 'Google did not verify your account.');
      let identity;
      try {
        if (verifyGoogleIdentity) identity = await verifyGoogleIdentity(tokens.id_token, env.SYLON_GOOGLE_CLIENT_ID);
        else {
          if (!googleClient) { const { OAuth2Client } = await import('google-auth-library'); googleClient = new OAuth2Client(env.SYLON_GOOGLE_CLIENT_ID); }
          const ticket = await googleClient.verifyIdToken({ idToken: tokens.id_token, audience: env.SYLON_GOOGLE_CLIENT_ID });
          identity = ticket.getPayload();
        }
      } catch { throw new HttpError(401, 'Google did not verify your account.'); }
      if (!identity || identity.aud !== env.SYLON_GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(identity.iss) ||
          identity.email_verified !== true || !emailOf(identity.email) || typeof identity.sub !== 'string' || !identity.sub ||
          !safeEqual(identity.nonce, nonce) || !Number.isFinite(identity.exp) || identity.exp * 1000 <= Date.now() ||
          (identity.azp && identity.azp !== env.SYLON_GOOGLE_CLIENT_ID)) throw new HttpError(401, 'Google did not verify your account.');
      if (!identity.email.toLowerCase().endsWith('@gmail.com') && !identity.hd) throw new HttpError(401, 'Verify this email using the email sign-up option.');
      const result = await accounts.verifiedAccount({ email: identity.email, name: displayName(identity.name) || identity.email.split('@')[0], googleSubject: identity.sub, inviteToken });
      const localProof = row.desktopId ? secretToken() : null;
      let returnPort;
      await registry.update(next => {
        const current = next.oauth.find(item => item.id === row.id);
        current.usedAt = stamp(); delete current.secret;
        if (row.desktopId) {
          const flow = next.desktop.find(item => item.id === row.desktopId && item.expiresAt > Date.now() && !item.usedAt && !item.accountId && Number.isInteger(item.returnPort));
          if (!flow) throw new HttpError(400, 'Desktop sign-in expired. Return to Sylon and try again.');
          flow.accountId = result.info.account.id;
          flow.proofHash = tokenHash(localProof);
          returnPort = flow.returnPort;
        }
      });
      const desktopReturn = row.desktopId ? 'http://127.0.0.1:' + returnPort + '/sylon-google-callback?' + new URLSearchParams({ flowId: row.desktopId, localProof }) : null;
      return { ...result, desktopReturn };
    });
  }
  async function handle({ request, response, method, pathname, searchParams, input, reply }) {
    if (!enabled || !accounts) return false;
    if (pathname === '/api/onboarding' || pathname.startsWith('/api/onboarding/') || pathname === '/api/team-invitations' || pathname.startsWith('/api/team-invitations/') || pathname === '/api/channels' || pathname.startsWith('/api/channels/')) {
      const initial = signed(request);
      request.headers = { ...request.headers, 'x-sylon-workspace': initial.workspaceId };
    }
    if (method === 'GET' && pathname === '/api/auth/config') {
      reply(response, 200, { enabled: true, registration: mail.status().configured && box.ready, google, downloads }); return true;
    }
    if (method === 'POST' && pathname === '/api/auth/register') { reply(response, 202, await register(await input(request))); return true; }
    if (method === 'GET' && pathname === '/api/channels') { reply(response, 200, channelSummary(manage(request).workspaceId)); return true; }
    if (method === 'POST' && pathname === '/api/channels/whatsapp') {
      const data = await input(request);
      reply(response, 200, data?.action === 'disconnect' ? await removeWhatsApp(request) : await saveWhatsApp(request, data)); return true;
    }
    if (method === 'POST' && pathname === '/api/channels/email') {
      const data = await input(request);
      reply(response, 200, await saveEmailChannel(request, ['disconnect', 'rotate'].includes(data?.action) ? data.action : 'create')); return true;
    }
    if (method === 'POST' && pathname === '/webhooks/email') { reply(response, 200, await inboundWebhook(request)); return true; }
    if (method === 'POST' && pathname === '/api/auth/password-reset') { reply(response, 202, await requestPasswordReset(await input(request))); return true; }
    if (method === 'POST' && pathname === '/api/auth/password-reset/finish') {
      const result = await finishPasswordReset(await input(request)); response.setHeader('Set-Cookie', accounts.sessionCookie(result.token));
      reply(response, 200, result.info); return true;
    }
    if (method === 'POST' && pathname === '/api/auth/invite-info') { reply(response, 200, { ...accounts.inviteInfo((await input(request)).token), downloads }); return true; }
    if (method === 'POST' && pathname === '/api/auth/verify-email') {
      const result = await finishRegistration(await input(request)); response.setHeader('Set-Cookie', accounts.sessionCookie(result.token));
      reply(response, 200, result.info); return true;
    }
    if (method === 'POST' && pathname === '/api/auth/desktop/start') {
      if (!google) throw new HttpError(503, 'Google sign-in is not configured. Use email sign-in.');
      limited('desktop-start-total', 100);
      const data = await input(request);
      if (!validToken(data.challenge) || !Number.isInteger(data.returnPort) || data.returnPort < 1 || data.returnPort > 65535) throw new HttpError(400, 'Start Google sign-in from Sylon.');
      const id = secretToken(), expiresAt = Date.now() + 10 * 60_000;
      if (data.inviteToken) accounts.inviteInfo(data.inviteToken);
      await registry.update(state => { state.desktop = state.desktop.filter(row => row.expiresAt > Date.now() && !row.usedAt); state.desktop.push({ id, challenge: data.challenge, returnPort: data.returnPort, expiresAt,
        ...(data.inviteToken ? { inviteSecret: box.seal(data.inviteToken, 'desktop-invite/' + id) } : {}) }); });
      reply(response, 201, { flowId: id, startUrl: new URL('/api/auth/google/start?desktop=' + id, site).href, expiresAt: new Date(expiresAt).toISOString() }); return true;
    }
    if (method === 'POST' && pathname === '/api/auth/desktop/exchange') {
      const data = await input(request);
      if (!validToken(data.flowId) || !validToken(data.verifier)) throw new HttpError(400, 'Invalid sign-in request.');
      const result = await lock('desktop/' + data.flowId, async () => {
        const flow = registry.snapshot().desktop.find(row => row.id === data.flowId && row.expiresAt > Date.now() && !row.usedAt);
        if (!flow || !safeEqual(flow.challenge, challengeOf(data.verifier))) throw new HttpError(401, 'This sign-in request is invalid or expired.');
        if (!flow.accountId) return null;
        if (!validToken(data.localProof) || !safeEqual(flow.proofHash, tokenHash(data.localProof))) throw new HttpError(401, 'Complete sign-in in the browser on this computer.');
        const signedIn = await accounts.startVerifiedSession(flow.accountId);
        await registry.update(state => { const current = state.desktop.find(row => row.id === flow.id); current.usedAt = stamp(); delete current.proofHash; delete current.inviteSecret; });
        return signedIn;
      });
      if (!result) reply(response, 202, { pending: true });
      else { response.setHeader('Set-Cookie', accounts.sessionCookie(result.token)); reply(response, 200, result.info); }
      return true;
    }
    if (method === 'GET' && pathname === '/api/auth/google/start') {
      const result = await googleStart(request, searchParams.get('desktop'));
      response.writeHead(302, { Location: result.url, 'Set-Cookie': result.cookie, 'Referrer-Policy': 'no-referrer' }); response.end(); return true;
    }
    if (method === 'POST' && pathname === '/api/auth/google/start') {
      const data = await input(request), result = await googleStart(request, null, data.inviteToken);
      response.setHeader('Set-Cookie', result.cookie); reply(response, 200, { url: result.url }); return true;
    }
    if (method === 'GET' && pathname === '/api/auth/google/callback') {
      const result = await googleCallback(request, searchParams);
      const cleared = oauthCookie + '=; Path=/api/auth/google; HttpOnly; SameSite=Lax; Max-Age=0' + (site.protocol === 'https:' ? '; Secure' : '');
      response.setHeader('Set-Cookie', result.desktopReturn ? [cleared] : [accounts.sessionCookie(result.token), cleared]);
      response.writeHead(302, { Location: result.desktopReturn ?? '/', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); response.end(); return true;
    }
    if (method === 'GET' && pathname === '/api/onboarding') { reply(response, 200, await status(request)); return true; }
    if (method === 'GET' && pathname === '/api/onboarding/database') { reply(response, 200, await databaseHealth(request)); return true; }
    if (method === 'POST' && pathname === '/api/onboarding/database') { reply(response, 200, await connectDatabase(request, await input(request))); return true; }
    if (method === 'POST' && pathname === '/api/onboarding/team') {
      const data = await input(request), before = await status(request);
      sameScope(request, before, true);
      if (!before.database.connected) throw new HttpError(409, 'Verify your database before creating your team.');
      await accounts.finishSetup(request, data.name, before.workspaceId);
      sameScope(request, before, true);
      reply(response, 200, await status(request)); return true;
    }
    if (method === 'GET' && pathname === '/api/team-invitations') {
      const info = manage(request, 'member.invite'), inReach = inviteReach(request);
      reply(response, 200, { invitations: registry.snapshot().outbox.filter(row => row.workspaceId === info.workspaceId && inReach(row)).map(inviteSummary), mail: mail.status(), downloads }); return true;
    }
    if (method === 'POST' && pathname === '/api/team-invitations') { reply(response, 200, await invite(request, await input(request))); return true; }
    if (method === 'POST' && ['/api/team-invitations/resend', '/api/team-invitations/copy', '/api/team-invitations/revoke'].includes(pathname)) {
      const info = manage(request, 'member.invite'), data = await input(request);
      sameScope(request, info);
      const row = registry.snapshot().outbox.find(row => row.id === data.id && row.workspaceId === info.workspaceId);
      if (!row || row.delivery === 'revoked' || !inviteReach(request)(row)) throw new HttpError(404, 'Invitation not found.');
      if (!mayInvite(info, row.role)) throw new HttpError(403, 'You can manage invitations only for roles below your own.');
      if (pathname.endsWith('/resend')) { reply(response, 200, await sendInvite(request, row.id, true)); return true; }
      const value = box.open(row.secret, 'invite/' + row.id);
      if (!accounts.isInviteActive(value, info.workspaceId)) throw new HttpError(409, 'This invitation is expired or already accepted.');
      if (pathname.endsWith('/copy')) { await accounts.markInviteShared(value); reply(response, 200, { url: link({ invite: value }) }); }
      else {
        await accounts.updateAgency(request, { action: 'revoke-invite', email: row.email });
        await registry.update(state => { sameScope(request, info); const current = state.outbox.find(item => item.id === row.id && item.workspaceId === info.workspaceId); current.delivery = 'revoked'; delete current.secret; });
        sameScope(request, info);
        reply(response, 200, { revoked: true });
      }
      return true;
    }
    return false;
  }
  await eraseClosed();
  return { enabled, eraseClosed, forgetEmail, hasDatabase: id => Boolean(connection(id)), handle, status, databaseForWorkspace, whatsappForWorkspace, connectDatabase, register, finishRegistration, googleStart, googleCallback };
}
