import { createWorkflowHttp } from './workflow-http.mjs';
import { createDocumentHttp } from './documents.mjs';
import { addWorkflowEvent, settleWorkflows } from './workflows.mjs';
import { createWorkHttp, rekeyWorkContact, workLinks } from './work-http.mjs';
import { calendarVisible, calendarWorkRefs, canReadWork, canSendToContact, queue, safeWorkLinks, visibleWorkActivity } from './work.mjs';
import { byId } from './record-index.mjs';
import { pageOf, pageSizes } from './paging.mjs';
import { searcher, searchFields } from './search.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { demoProvider } from './assistant.mjs';
import { addDemoData, demoDataStatus, removeDemoData } from './demo-data.mjs';
import { openWorkspaces, workspaceIdPattern } from './workspaces.mjs';
import { localDay, overviewData, recordPreparedDraft, validDate } from './overview.mjs';
import { HttpError, listingDetails, decodePhoto, MAX_LISTING_BODY_BYTES } from './listing-details.mjs';
import { importContacts, inspectContacts, readContactFile } from './contact-import.mjs';
import { importListings, inspectListings, readListingFile } from './listing-import.mjs';
import { maxImportBody } from './table-import.mjs';
import { canEditListing, listingAgentChoices, listingAgentMatches, listingAgentView, listingTeam, reassignListings, saveListingAgents } from './listing-agents.mjs';
import { calendarEvent, calendarFile } from './calendar.mjs';
import { activityAgents, activityCsv, actorName, countPeriod, dailyAgentCounts, historyQuery, recordActivity } from './history.mjs';
import { actorFor, agentFilter, can, filterAgents, holdersOf, must, permissionsFor } from './permissions.mjs';
import { createLeadHttp } from './lead-http.mjs';
import {
  applyInboxAction, authorizeWhatsApp, canReadThread, contactInboxThreads, inboxActor, inboxDetail, inboxList,
  rekeyInboxContact, scopedMessages
} from './inbox.mjs';
import { contactLeadHistory, rekeyContactLeads } from './leads.mjs';
import { bulkContacts, contactAction, contactList, contactOptions, contactsCsv, linkConversation, mergeContacts, profile, saveContact } from './contacts.mjs';
import { reachFor } from './reach.mjs';
import { readWorkspaceAsset, workspaceContentSecurity } from './workspace-assets.mjs';
import { initializeDatabase, databaseStatus, closeDatabases, eraseConverted } from './postgres-storage.mjs';
import { closeSqlite, registerSqlite } from './sqlite-storage.mjs';
import { blobLink, readBlob, writeBlob, removeBlob } from './blob-storage.mjs';
import { fileStorageSettings, supabaseFileStorage } from './object-storage.mjs';
import { openOnboarding } from './onboarding.mjs';
import {waitForBackgroundWork} from './background-work.mjs';
import {openAssistantTickets,authorizedAssistantSnapshot} from './assistant-context.mjs';
import {errorReporter,reportCrashes} from './error-reports.mjs';
import {scheduleBackups} from './backups.mjs';
import { createDepartures } from './departures.mjs';
import {createNotifier,notificationSettings,notificationTypes,saveNotificationSettings} from './notifications.mjs';
import { createFeatureHttp } from './feature-http.mjs';
import { createAttachmentHttp, exportedAttachments, recordChanged } from './attachments.mjs';
import { featureNotificationTypes, hasReminders, registeredFeatures, remindersFor } from './feature-registry.mjs';
import './features.mjs';

const appVersion=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
// Error monitoring (Sentry) is on only when SENTRY_DSN is set; see error-reports.mjs.
const errorReports=errorReporter({release:appVersion});
reportCrashes(errorReports);
const port = Number(process.env.PORT ?? 4317);
const address = process.env.SYLON_LISTEN_HOST ?? '127.0.0.1';
const desktop = process.env.SYLON_MODE === 'desktop';
const desktopKey = Buffer.from(process.env.SYLON_DESKTOP_KEY ?? '');
if (desktop && (desktopKey.length !== 64 || !process.env.SYLON_DATA_DIR)) throw new Error('Start the local workspace from Sylon Systems.');
const dataDirectory = process.env.SYLON_DATA_DIR ?? fileURLToPath(new URL('../.data', import.meta.url));
if (!process.env.SYLON_PUBLIC_ORIGIN && process.env.RENDER_EXTERNAL_URL) process.env.SYLON_PUBLIC_ORIGIN = process.env.RENDER_EXTERNAL_URL;
if(process.env.SYLON_REQUIRE_DATABASE==='1'&&(process.env.SYLON_MODE!=='pilot'||!process.env.DATABASE_URL))throw new Error('Configure pilot mode and DATABASE_URL before starting the shared server.');
const database = await initializeDatabase({ directory:dataDirectory, connectionString:process.env.SYLON_MODE==='pilot'?process.env.DATABASE_URL:undefined,
  namespace:process.env.SYLON_DATABASE_NAMESPACE, insecureLocal:process.env.SYLON_DATABASE_LOCAL_TEST === '1',leaseWaitMilliseconds:Number(process.env.SYLON_LEASE_WAIT_MS||0) });
// Hosted photos and PDFs go to Supabase Storage when it is configured (object-storage.mjs).
const fileStorage = fileStorageSettings();
if (fileStorage && !database) throw new Error('SYLON_FILE_STORAGE_URL is only used with pilot mode and DATABASE_URL.');
if (fileStorage) {
  database.files = supabaseFileStorage(fileStorage);
  await database.files.prepare();
}
const contentSecurity = fileStorage ? workspaceContentSecurity.replace("img-src 'self' blob:", "img-src 'self' blob: " + fileStorage.origin) : workspaceContentSecurity;
// Desktop workspaces keep their records in SQLite (one row per record); demo folders stay JSON unless
// SYLON_STORAGE=sqlite. Hosted pilot folders use Postgres when DATABASE_URL is set.
if ((desktop || process.env.SYLON_STORAGE === 'sqlite') && !database) await registerSqlite(dataDirectory);
const closeStorage = async () => { await closeDatabases(); closeSqlite(); };
// Desktop notifications for hosted teams (notifications.mjs): every opened team store is watched for events.
let notificationAccounts=null;
const notifier=process.env.SYLON_MODE==='pilot'?createNotifier({roster:id=>notificationAccounts?.routingRoster(id)??{members:[],teams:[]},
  onError:error=>{console.error('A notification could not be sent.',error.code??error.name);errorReports.capture(error,{source:'notifications'});}}):null;
// Deadline checks for hosted teams: a team is checked when its records have changed, and otherwise every 30 seconds.
// Checking every team every 5 seconds used a large share of a small host once there were a few dozen.
const changedTeams=new Set(),checkedTeams=new Map();
const quietCheckMilliseconds=30_000;
let settleOpened;
const workspaces = await openWorkspaces(dataDirectory,process.env,{onContext:async(id,context)=>{
  if(!notifier)return;
  notifier.attach(id,context.store);
  context.store.observe?.(()=>changedTeams.add(id));
  await settleOpened?.(id,context);
}});
notificationAccounts=workspaces.accounts;
const onboarding=workspaces.accounts?await openOnboarding({directory:join(dataDirectory,'pilot'),accounts:workspaces.accounts,origin:workspaces.origin,
  env:process.env,verifyDatabase:(id,url)=>workspaces.verifyTeamDatabase(id,url),rollbackDatabase:id=>workspaces.disconnectTeamDatabase(id),
  testDatabase:(id,url)=>workspaces.testTeamDatabase(id,url),updateDatabasePassword:(id,url)=>workspaces.updateTeamDatabasePassword(id,url),
  reloadWhatsApp:(id,env)=>workspaces.reloadWhatsApp(id,env),receiveEmail:(id,data)=>leads.inboundEmail(id,data)
}):null;
if(onboarding?.enabled){workspaces.setTeamResolver(onboarding.databaseForWorkspace);workspaces.setChannelResolver(onboarding.whatsappForWorkspace);}
const leads = createLeadHttp({ workspaces, reply, input });
const workHttp = createWorkHttp({ input, reply });
const workflowHttp = createWorkflowHttp({ input, reply });
const documentHttp = createDocumentHttp({ input, reply });
const attachmentHttp = createAttachmentHttp({ input, reply });
const featureHttp = createFeatureHttp({ input, reply });
const allNotificationTypes = () => [...notificationTypes, ...featureNotificationTypes()];
// Desktop and demo have one person, who may do everything (F6).
const everything = permissionsFor(actorFor());
const departures = createDepartures({ workspaces, onboarding, notifier, input, reply,
  eraseConverted: () => eraseConverted(join(dataDirectory, 'pilot'), ['accounts', 'onboarding']) });
const demoSession = { mode: 'demo', account: null, expiresAt: null, permissions: everything };
const signedOut = { mode: 'pilot', account: null, expiresAt: null };
const assistantTickets=openAssistantTickets();
const pilotWebhook = new RegExp('^/webhooks/whatsapp/(' + workspaceIdPattern + ')$');
const exportRoute = new RegExp('^/api/workspaces/(' + workspaceIdPattern + ')/export$');
const revokeRoute = new RegExp('^/api/pilot/accounts/(' + workspaceIdPattern + ')/revoke$');

// The workspace every page starts from. Its size stays bounded however large the agency grows: listings, the
// WhatsApp chats waiting for someone (most urgent first, with their latest messages), today's appointments and the
// first logged follow-ups. Pages fetch longer lists a page at a time (paging.mjs) and contacts by search.
const attentionLimit = 100;
const attentionMessages = 20;
const followUpLimit = 100;
const needsAttention = thread => !thread.handoff?.manual && ['waiting', 'owned'].includes(thread.handoff?.status);
const attentionOrder = (a, b) => Number(Boolean(b.handoff.urgent)) - Number(Boolean(a.handoff.urgent)) ||
  String(a.handoff.openedAt ?? '').localeCompare(String(b.handoff.openedAt ?? '')) || a.id.localeCompare(b.id);
function recentMessages(thread, count) {
  const messages = thread.messages ?? [];
  return { ...thread, messages: messages.slice(-count), earlierMessages: Math.max(0, messages.length - count) };
}
const listingView = (row, team) => ({ ...row, ...listingDetails({}, row), photo: row.photo ?? null, ...listingAgentView(row, team), version: versionOf(row) });
// The listing rules for this person (F5), naming anyone who has left the team but still holds listings.
function teamForListings(workspace, actor) {
  const team = listingTeam(actor);
  if (!team.agency) return team;
  const held = new Set(workspace.listings.flatMap(row => [row.ownerId, ...(row.coAgentIds ?? [])]).filter(id => id && !team.names.has(id)));
  return held.size ? listingTeam(actor, workspaces.accounts?.accountNames([...held]) ?? new Map()) : team;
}
const conversationView = row => ({ ...row, version: versionOf(row) });
const appointmentView = (workspace, row, actor) => ({ ...safeWorkLinks(workspace, row, actor), version: versionOf(row) });
function recordView(workspace, collection, id, actor) {
  const row = byId(workspace[collection]).get(id);
  if (!row) return null;
  return collection === 'listings' ? listingView(row, teamForListings(workspace, actor)) : collection === 'calendar' ? appointmentView(workspace, row, actor) : conversationView(row);
}

// Logged conversations, follow-ups due first (as the inbox lists them), a page at a time.
function conversationPage(workspace, query) {
  const today = localDay();
  const matches = searcher(query.get('q'), 'conversations', searchFields.conversations);
  const channel = query.get('channel') ?? '';
  const priority = row => validDate(row.followUp) && row.followUp <= today ? (row.followUp < today ? 2 : 1) : 0;
  const rows = workspace.conversations.filter(row => (!channel || row.channel === channel) && matches(row))
    .map(row => [priority(row), row])
    .sort(([a, x], [b, y]) => b - a || String(y.updatedAt ?? '').localeCompare(String(x.updatedAt ?? '')) || String(x.contact).localeCompare(String(y.contact)));
  const page = pageOf(rows, query, pageSizes.conversations);
  return { ...page, rows: page.rows.map(([level, row]) => ({ ...conversationView(row), followUpPriority: ['', 'today', 'overdue'][level] })) };
}

// Remembered list filters (F7): the pages, and the values each keeps besides the agent.
const filterPages = {
  leads: { filter: ['', 'mine', 'pool', 'overdue', 'review', 'worked', 'deleted'] },
  people: { stage: ['', 'New', 'Working', 'Nurture', 'Client', 'Closed'], sort: ['name', 'recent'], archived: ['0', '1'] },
  tasks: { status: ['open', 'completed'] },
  deals: {},
  inbox: { scope: ['team', 'mine'], folder: ['open', 'new', 'assigned', 'drafts', 'sent', 'closed'],
    channel: ['all', 'connected', 'logged', 'WhatsApp', 'Email', 'Phone', 'In person', 'Other'] },
  calendar: {}
};
function savedFilter(actor, data) {
  const page = filterPages[data?.page];
  if (!page) throw new HttpError(400, 'Choose a page to save filters for.');
  const values = data.values && typeof data.values === 'object' ? data.values : {};
  const saved = { agent: agentFilter(actor, values.agent ?? '') };
  for (const [key, choices] of Object.entries(page)) {
    if (values[key] === undefined || values[key] === '') continue;
    if (!choices.includes(values[key])) throw new HttpError(400, 'Choose valid filters.');
    saved[key] = values[key];
  }
  return saved;
}

// Appointments and logged follow-ups between two dates (at most about two months), for the calendar.
// Listings in workspace order, searched on title, area, status, description and reference, a page at a time.
// `agent` keeps the listings where that member is the listing agent or a co-agent.
function listingPage(workspace, query, actor) {
  const status = query.get('status') ?? '';
  if (status && !statuses.includes(status)) throw new HttpError(400, 'Choose a listing status.');
  const agent = query.get('agent') ?? '';
  if (agent && !/^[\w-]{1,80}$/.test(agent)) throw new HttpError(400, 'Choose a valid agent.');
  const team = teamForListings(workspace, actor);
  const matches = searcher(query.get('q'), 'listings', searchFields.listings);
  const rows = workspace.listings.filter(row => (!status || row.status === status) && listingAgentMatches(row, agent, team) && matches(row));
  const page = pageOf(rows, query, pageSizes.listings);
  return { ...page, rows: page.rows.map(row => listingView(row, team)), agency: team.agency, canAssign: team.agency && team.manage,
    agents: team.agency ? listingAgentChoices(workspace.listings, team) : [] };
}

function calendarRange(workspace, query, actor) {
  const from = query.get('from');
  const to = query.get('to');
  if (!validDate(from) || !validDate(to) || to < from || Date.parse(to) - Date.parse(from) > 62 * 86_400_000) {
    throw new HttpError(400, 'Choose a date range of up to two months.');
  }
  const inRange = date => typeof date === 'string' && date >= from && date <= to;
  // `agent` (F7) keeps one member's appointments: someone within the asker's reach.
  const agent = agentFilter(actor, query.get('agent') ?? '');
  const rows = workspace.calendar.filter(row => inRange(row.date) && calendarVisible(workspace, row, actor) && (!agent || row.ownerId === agent));
  // Logged follow-ups belong to no one, so a calendar narrowed to one agent leaves them out.
  const followUps = workspace.conversations.filter(row => !agent && inRange(row.followUp))
    .map(({ id, contact, nextAction, followUp }) => ({ id, contact, nextAction, followUp }));
  const limit = pageSizes.calendar;
  return { rows: rows.slice(0, limit).map(row => appointmentView(workspace, row, actor)), followUps: followUps.slice(0, limit),
    truncated: rows.length > limit || followUps.length > limit };
}

function snapshot({ store, whatsapp, brain, localAI, hostedAI }, actor) {
  const workspace = scopedMessages(store.snapshot(), actor, { includeExcluded: true });
  workspace.activity = visibleWorkActivity(workspace, actor);
  const team = teamForListings(workspace, actor);
  const overview = overviewData(workspace);
  const followUps = overview.followUps.slice(0, followUpLimit);
  const conversations = byId(workspace.conversations);
  const attention = workspace.whatsappThreads.filter(needsAttention).sort(attentionOrder);
  const tasksDue = queue(workspace, actor).filter(row => (row.due && row.due <= overview.today) || row.priority === 'Urgent');
  return {
    listings: workspace.listings.map(row => listingView(row, team)),
    // Overview's getting started list ticks itself from these.
    // Example records tick nothing off.
    started: { listing: workspace.listings.some(row => !row.demoDataset), contact: workspace.contacts.some(row => !row.mergedInto && !row.demoDataset),
      enquiry: workspace.leads.some(row => !row.deletedAt && !row.demoDataset), team: actor.agency && actor.members.length > 1 },
    examples: Boolean(workspace.demoDatasets && demoDataStatus(workspace).loaded && !demoDataStatus(workspace).removed),
    // Who can be named on a listing (F5): the editor offers these members.
    listingTeam: { agency: team.agency, canAssign: team.agency && team.manage, members: team.agency ? [...team.names].map(([id, name]) => ({ id, name })) : [] },
    conversations: followUps.map(row => conversationView(conversations.get(row.conversationId))),
    conversationTotal: workspace.conversations.length,
    calendar: workspace.calendar.filter(row => row.date === overview.today && calendarVisible(workspace, row, actor)).map(row => appointmentView(workspace, row, actor)),
    tasksDue: tasksDue.slice(0, followUpLimit).map(({ id, title, due, priority, kind }) => ({ id, title, due, priority, kind })),
    tasksDueTotal: tasksDue.length,
    ...(hasReminders() ? { reminderCount: remindersFor(workspace, actor, overview.today).length } : {}),
    whatsappThreads: attention.slice(0, attentionLimit).map(thread => recentMessages(thread, attentionMessages)),
    attentionTotal: attention.length,
    whatsappStatus: whatsapp.connectionStatus(workspace),
    brainStatus: workspaces.mode==='pilot'&&process.env.SYLON_TEAM_ONBOARDING==='1'?(hostedAI?.status().enabled?hostedAI.status():{provider:'LM Studio',local:true,deviceRequired:true,connected:false,enabled:false}):hostedAI?.status().enabled ? hostedAI.status() : localAI ? localAI.status() : localAI?.status() ?? hostedAI?.status() ?? brain?.status() ?? { connected: false, demo: workspaces.mode === 'demo', local: desktop },
    overview: { ...overview, followUps, followUpTotal: overview.followUps.length, dueTotal: overview.followUps.filter(row => row.priority !== 'later').length }
  };
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// A saved record is frozen and never changes (draft.mjs), so its version is worked out once.
const versions = new WeakMap();
function versionOf(row) {
  if (!Object.isFrozen(row)) return hash(row);
  let version = versions.get(row);
  if (!version) versions.set(row, version = hash(row));
  return version;
}
const requestLifetime = 24 * 60 * 60 * 1000;
const requestLimit = 250;
const statuses = ['Draft', 'Active', 'Under offer', 'Sold'];
const channels = ['WhatsApp', 'Email', 'Phone', 'In person', 'Other'];

// Deal documents carry the upload's identifier and a fingerprint of the file; neither is a record.
const exportedDeal = deal => deal.documents ? { ...deal, documents: deal.documents.map(({ key, digest, ...row }) => row) } : deal;

// Large answers are sent compressed (a save answers with the whole workspace): a workspace is about a tenth of its size that way, and hosting counts bytes sent.
const compressible = new WeakSet();
function reply(response, status, data) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  let body = JSON.stringify(data);
  if (compressible.has(response) && body.length > 4096) {
    body = gzipSync(body, { level: 1 });
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  response.writeHead(status, headers);
  response.end(body);
}

async function jsonBody(request, limit) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Send the request as JSON.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    // Drain oversized requests without retaining their contents, so clients receive
    // a useful 413 response instead of a reset connection midway through upload.
    if (length <= limit) chunks.push(chunk);
  }
  if (length > limit) throw new HttpError(413, 'The request is too large.');
  return Buffer.concat(chunks);
}

async function input(request, limit = 32_768) {
  const raw = await jsonBody(request, limit);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'The request contains invalid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Expected an object.');
  return data;
}

function field(data, key, label, max, optional = false) {
  const value = data[key] === undefined && optional ? '' : data[key];
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw new HttpError(400, label + ' must ' + (optional ? 'be at most ' : 'contain 1 to ') + max + ' characters.');
  }
  return value.trim();
}

function recordFor(collection, data, workspace, id) {
  if (collection === 'calendar') return calendarEvent(data, workspace, id);
  if (collection === 'listings') {
    const { price, status } = data;
    if (!Number.isSafeInteger(price) || price < 0 || price > 1_000_000_000_000) {
      throw new HttpError(400, 'Price must be a whole rand amount from 0 to 1 trillion.');
    }
    if (!statuses.includes(status)) throw new HttpError(400, 'Choose a listing status.');
    const previous = workspace.listings.find(row => row.id === id);
    return { id, title: field(data, 'title', 'Property', 120), area: field(data, 'area', 'Area', 120), price, status,
      ...listingDetails(data, previous), photo: previous?.photo ?? null };
  }

  const { channel } = data;
  if (!channels.includes(channel)) throw new HttpError(400, 'Choose a conversation channel.');
  const listingId = field(data, 'listingId', 'Listing', 80, true);
  if (listingId && !workspace.listings.some(row => row.id === listingId)) {
    throw new HttpError(400, 'Choose a listing from your workspace.');
  }
  const followUp = field(data, 'followUp', 'Follow-up date', 10, true);
  if (followUp && !validDate(followUp)) throw new HttpError(400, 'Choose a valid follow-up date.');
  return {
    id, contact: field(data, 'contact', 'Contact', 100), channel, listingId,
    notes: field(data, 'notes', 'Notes', 4000),
    nextAction: field(data, 'nextAction', 'Next step', 180, true),
    followUp, updatedAt: new Date().toISOString()
  };
}

let draining=false,drained=false,drainInProgress=false,inflight=0;
// Public uptime check: 200 only when this backend can serve requests and its database answers within 5 s.
// It names no workspace, account or configuration detail.
async function healthReport(){
  const report=status=>({status,version:appVersion,environment:process.env.SYLON_ENVIRONMENT||undefined});
  if(draining)return [503,report('draining')];
  if(!database)return [200,report('ok')];
  let timer;
  try{
    await Promise.race([database.query('SELECT 1'),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),5000);})]);
    return [200,report('ok')];
  }catch{return [503,report('database unavailable')];}
  finally{clearTimeout(timer);}
}
const detachedWork=workspaces.backgroundWork;
const server = createServer(async (request, response) => {
  inflight++;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', contentSecurity);
  if (process.env.SYLON_PUBLIC_ORIGIN?.startsWith('https:')) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    if (desktop) {
      const supplied = Buffer.from(request.headers['x-sylon-desktop-key'] ?? '');
      if (supplied.length !== desktopKey.length || !timingSafeEqual(supplied, desktopKey)) {
        throw new HttpError(403, 'Open this workspace in Sylon Systems.');
      }
    }
    const localPort = server.address().port;
    const hosts = [...new Set([address,'127.0.0.1','localhost'])].map(name=>name+':'+localPort);
    const host = request.headers.host;
    const origin = workspaces.origin;
    const localHost = hosts.includes(host);
    if (typeof host !== 'string' || (!localHost && host !== origin?.host)) throw new HttpError(403, 'Unrecognised workspace address.');
    if (request.headers.origin && request.headers.origin !== (origin?.origin ?? 'http://' + host)) {
      throw new HttpError(403, 'Open Sylon from its workspace address.');
    }
    const method = request.method;
    if (/\bgzip\b/.test(request.headers['accept-encoding'] ?? '')) compressible.add(response);
    const { pathname, searchParams } = new URL(request.url, 'http://' + host);

    if(method==='POST'&&pathname==='/api/operator/drain'){
      if(!workspaces.accounts)throw new HttpError(403,'Operator access required.');
      workspaces.accounts.requireAdmin(request);
      if(drained)return reply(response,200,{drained:true});
      if(drainInProgress)throw new HttpError(409,'The backend handoff is already running. Wait for it to finish.');
      drainInProgress=true;
      try{
        draining=true;clearInterval(timer);notifier?.closeAll();
        await waitForBackgroundWork({work:detachedWork,active:()=>inflight>1||Boolean(settling)});
        await closeStorage();drained=true;
        return reply(response,200,{drained:true});
      }finally{drainInProgress=false;}
    }
    if (method === 'GET' && pathname === '/health') return reply(response, ...await healthReport());
    if(draining)throw new HttpError(503,'This workspace is being updated. Try again shortly.');

    if (method === 'GET' && pathname === '/api/server') return reply(response,200,{ product:'Sylon Systems', protocol:1, mode:workspaces.mode, storage:databaseStatus().kind, setupRequired:workspaces.accounts?.needsSetup() ?? false,features:{managedOnboarding:onboarding?.enabled===true,notifications:Boolean(notifier)}, version:JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version });
    database?.requireReady();

    if (method === 'GET' && pathname === '/healthz' && localHost) return reply(response, 200, { status: 'ok' });
    // Browser errors, forwarded to monitoring only for signed-in pilot sessions; otherwise dropped quietly.
    if (method === 'POST' && pathname === '/api/client-errors') {
      if (errorReports.enabled && (!workspaces.accounts || workspaces.accounts.session(request))) {
        const data = await input(request, 16_384);
        if (typeof data.message === 'string' && data.message) errorReports.capture({ type: String(data.type ?? 'Error'), message: data.message,
          stack: typeof data.stack === 'string' ? data.stack : '' }, { source: 'app', tags: { page: typeof data.page === 'string' ? data.page : '',
          kind: typeof data.kind === 'string' ? data.kind : '', client: String(request.headers['user-agent'] ?? '').includes('Electron/') ? 'desktop' : 'browser' } });
      } else request.resume();
      response.writeHead(204);
      return response.end();
    }

    const asset = method === 'GET' && await readWorkspaceAsset(pathname, { accepts: request.headers['accept-encoding'], known: request.headers['if-none-match'] });
    if (asset) {
      response.writeHead(asset.status, asset.headers);
      return response.end(asset.body);
    }
    if(onboarding&&await onboarding.handle({request,response,method,pathname,searchParams,input,reply}))return;
    // Before any workspace is opened: closing an agency must work when its database cannot be reached.
    if (await departures(request, response, method, pathname)) return;

    const webhookMatch = pathname.match(pilotWebhook);
    if (pathname === '/webhooks/whatsapp' || webhookMatch) {
      const context = workspaces.mode === 'pilot'
        ? webhookMatch && await workspaces.webhook(webhookMatch[1])
        : !webhookMatch && workspaces.local;
      const whatsapp = context?.whatsapp;
      if (!whatsapp?.status.configured) throw new HttpError(404, 'WhatsApp is not configured.');
      if (method === 'GET') {
        const challenge = whatsapp.challenge(searchParams);
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return response.end(challenge);
      }
      if (method === 'POST') {
        const receipt = await whatsapp.receive(await jsonBody(request, 1024 * 1024), request.headers['x-hub-signature-256']);
        if(receipt?.complete){const work=receipt.complete;detachedWork.add(work);work.catch(()=>console.error('WhatsApp reply processing failed.')).finally(()=>detachedWork.delete(work));}
        return reply(response, 200, { received: true });
      }
      throw new HttpError(405, 'Method not allowed.');
    }

    if (await leads.external(request, response, pathname)) return;
    const accounts = workspaces.accounts;
    if (accounts && method === 'POST' && pathname === '/api/setup') {
      accounts.requireAdmin(request);
      const result = await accounts.bootstrap(await input(request));
      response.setHeader('Set-Cookie',accounts.sessionCookie(result.token));
      return reply(response,201,result.info);
    }
    if (method === 'GET' && pathname === '/api/session') {
      const localSession = desktop ? { mode: 'desktop', account: null, expiresAt: null, permissions: everything } : demoSession;
      const signed=accounts?.session(request);
      return reply(response, 200, accounts ? signed?{...signed,aiScope:accounts.assistantFingerprint(request)}:accounts.lobby(request)??signedOut : localSession);
    }
    if (accounts && method === 'GET' && pathname === '/api/pilot/accounts') {
      accounts.requireAdmin(request);
      return reply(response, 200, { accounts: accounts.list() });
    }
    if (accounts && method === 'POST') {
      if (pathname === '/api/session/accept-invite' || pathname === '/api/session/sign-in') {
        const data = await input(request);
        const result = pathname.endsWith('/accept-invite') ? await accounts.accept(data) : await accounts.signIn(data);
        response.setHeader('Set-Cookie', accounts.sessionCookie(result.token));
        return reply(response, 200, result.info);
      }
      if (pathname === '/api/session/workspace' || pathname === '/api/session/join-agency') {
        const data = await input(request);
        if (pathname.endsWith('/workspace')) await accounts.switchWorkspace(request, data.id);
        else await accounts.join(request, data.token);
        return reply(response, 200, { changed: true });
      }
      if (pathname === '/api/session/sign-out') {
        await accounts.signOut(request);
        response.setHeader('Set-Cookie', accounts.clearCookie);
        return reply(response, 200, signedOut);
      }
      const revoke = pathname.match(revokeRoute);
      if (pathname === '/api/pilot/invites' || revoke) {
        accounts.requireAdmin(request);
        if (revoke) {
          await accounts.revoke(revoke[1]);
          return reply(response, 200, { revoked: true });
        }
        return reply(response, 201, await accounts.invite(await input(request)));
      }
    }

    // Every workspace route resolves its context from the session before touching data.
    // The optional browser header prevents stale tabs from writing under a switched account.
    let context = workspaces.local;
    let scopedWorkspaceId;
    let session;
    if (accounts) {
      session = accounts.session(request);
      const expected = request.headers['x-sylon-workspace'];
      if (!session || (expected !== undefined && expected !== session.account.workspaceId)) {
        throw new HttpError(401, 'Sign in to your workspace.');
      }
      scopedWorkspaceId = session.account.workspaceId;
      context = await workspaces.get(scopedWorkspaceId);
      if (!context) throw new HttpError(401, 'Sign in to your workspace.');
      // Last active (F4). The desktop's notification stream stays open with the window closed, so it does not count.
      if (pathname !== '/api/events') await accounts.touch(session).catch(error => errorReports.capture(error, { source: 'last-active' }));
    }
    const { store, photoDirectory, whatsapp } = context;
    // Every check below goes through the permission table (F6): requireManager names the action it needs.
    const requireManager = action => must(inboxUser(), action, undefined, 'Agency management access required.');
    const verifyScope = () => {
      if (!accounts) return;
      const current = accounts.session(request);
      if (!current || current.workspace.id !== scopedWorkspaceId || current.workspace.role !== session.workspace.role) {
        throw new HttpError(401, 'Sign in to your workspace.');
      }
    };
    const scopedUpdate = change => store.update(next => {
      verifyScope();
      return change(next);
    });

    verifyScope();
    const inboxUser = () => inboxActor(session, leads.actor(session));
    // Contacts made or changed on desktop and demo keep an empty owner, as they always have.
    const contactUser = () => ({ ...inboxUser(), id: session ? session.account.id : '' });
    const assistantAccess={binding:()=>{verifyScope();return accounts.assistantFingerprint(request);},snapshot:()=>{verifyScope();return authorizedAssistantSnapshot(store.snapshot(),inboxUser());}};
    // The desktop app keeps this stream open for notifications; open app pages use its change events to refresh.
    if (notifier && session && pathname === '/api/events') {
      if (method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      const lastEventId = request.headers['last-event-id'] ?? searchParams.get('after') ?? undefined;
      notifier.open({ workspaceId: scopedWorkspaceId, memberId: session.account.id, response, lastEventId,
        client: searchParams.get('client') === 'desktop' ? 'desktop' : 'app',
        valid: () => { if (draining) return false; try { verifyScope(); return true; } catch { return false; } } });
      return;
    }
    if (notifier && session && pathname === '/api/notifications/settings') {
      if (method === 'GET') return reply(response, 200, { ...notificationSettings(store.snapshot(), session.account.id), types: allNotificationTypes(), desktopApps: notifier.desktopApps(scopedWorkspaceId, session.account.id) });
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      const data = await input(request);
      let saved;
      await scopedUpdate(state => { saved = saveNotificationSettings(state, session.account.id, data); });
      return reply(response, 200, { ...saved, types: allNotificationTypes(), desktopApps: notifier.desktopApps(scopedWorkspaceId, session.account.id) });
    }
    if (notifier && session && method === 'POST' && pathname === '/api/notifications/test') {
      const [sent] = await notifier.notify(scopedWorkspaceId, [{ memberId: session.account.id, type: 'test', key: 'test:' + randomUUID(),
        title: 'Sylon notifications are on', body: 'New leads, WhatsApp handoffs and reminders will show here.', page: '' }]);
      return reply(response, 200, { sent: Boolean(sent), desktopApps: notifier.desktopApps(scopedWorkspaceId, session.account.id) });
    }
    if(accounts&&method==='POST'&&pathname==='/api/assistant/local-context')return reply(response,200,assistantTickets.issue(await input(request),assistantAccess));
    if(accounts&&method==='POST'&&pathname==='/api/assistant/local-context/validate')return reply(response,200,assistantTickets.validate(await input(request),assistantAccess));
    const privateRoutes = { store, getActor: inboxUser, scopedUpdate, verifyScope, documentDirectory: context.documentDirectory };
    if (await workflowHttp(request, response, pathname, searchParams, privateRoutes)) return;
    if (await documentHttp(request, response, pathname, privateRoutes)) return;
    if (await attachmentHttp(request, response, pathname, searchParams, privateRoutes)) return;
    if (await featureHttp(request, response, pathname, searchParams, privateRoutes)) return;
    if (await workHttp(request, response, pathname, searchParams, { store, getActor: inboxUser, scopedUpdate })) return;

    const inboxRoute = pathname.match(/^\/api\/inbox(?:\/([\w-]+))?$/);
    if (inboxRoute) {
      const id = inboxRoute[1];
      if (method === 'GET') {
        const state = store.snapshot();
        const actor = inboxUser();
        if (!id) return reply(response, 200, inboxList(state, actor, searchParams));
        const thread = state.whatsappThreads.find(row => row.id === id);
        const before = searchParams.has('before') ? Number(searchParams.get('before')) : undefined;
        const detail = inboxDetail(state, thread, actor, whatsapp.connectionStatus(state).canSend, before);
        if (!canSendToContact(state, thread)) Object.assign(detail, { canReply: false, replyStatus: 'This contact has opted out of WhatsApp.' });
        return reply(response, 200, { ...detail, ...workLinks(state, 'threadId', id, actor), listingId: thread.listingId ?? '' });
      }
      if (method !== 'POST' || !id) throw new HttpError(405, 'Method not allowed.');
      const data = await input(request);
      if (data.action === 'reply') {
        await whatsapp.action(id, data, {
          agentId: session?.account.id,
          authorize(thread, state) {
            verifyScope();
            authorizeWhatsApp(thread, inboxUser(), data.action);
            if (data.action === 'reply' && !canSendToContact(state, thread)) throw new HttpError(409, 'This contact has opted out of WhatsApp.');
          }
        });
      } else {
        await scopedUpdate(state => applyInboxAction(state, state.whatsappThreads.find(row => row.id === id), inboxUser(), data));
      }
      verifyScope();
      return reply(response, 200, { saved: true });
    }

    if (await leads.scoped(request, response, { pathname, query: searchParams, context, session, scopedUpdate, verifyScope })) return;

    if (pathname === '/api/agency' || pathname === '/api/agency/invites') {
      if (!accounts) throw new HttpError(403, 'Sign in to manage an agency.');
      if (method === 'GET' && pathname === '/api/agency') return reply(response, 200, { agency: accounts.agency(request) });
      if (method === 'POST') {
        const data = await input(request);
        // Accepting an invitation proves its mailbox, so on the hosted service its token is only ever emailed, or copied
        // through /api/team-invitations/copy, which withdraws that proof. This older route hands the token to the inviter.
        if (pathname.endsWith('/invites') && onboarding?.enabled) throw new HttpError(409, 'Update Sylon to invite people. Invitations are sent by email.');
        if (pathname.endsWith('/invites')) return reply(response, 201, await accounts.inviteAgency(request, data));
        if (data.action === 'create') {
          await accounts.createAgency(request, data);
          return reply(response, 201, { changed: true });
        }
        await accounts.updateAgency(request, data);
        // Their files stay: a certificate is still a record after someone leaves.
        if (data.action === 'remove-member') await scopedUpdate(state => { recordChanged(state, { recordType: 'member', recordId: data.id, reason: 'archive', actor: inboxUser() }); });
        return reply(response, 200, { agency: accounts.agency(request) });
      }
    }

    // Each member's remembered list filters (F7), and the people they can narrow lists to.
    if (pathname === '/api/filters') {
      const actor = inboxUser();
      if (method === 'GET') {
        return reply(response, 200, { saved: store.snapshot().savedFilters?.[actor.id] ?? {},
          agents: filterAgents(actor).map(({ id, name }) => ({ id, name })) });
      }
      if (method === 'PUT') {
        const data = await input(request);
        const values = savedFilter(actor, data);
        let saved;
        await scopedUpdate(state => {
          state.savedFilters ??= {};
          saved = state.savedFilters[actor.id] = { ...(state.savedFilters[actor.id] ?? {}), [data.page]: values };
        });
        return reply(response, 200, { saved });
      }
    }
    // Importing (docs/importing.md): look at the columns, preview, then save. The file is read before the workspace is
    // held for saving, and the preview saves nothing.
    async function importRoute({ action, refusal, actor: who, read, inspect, apply }) {
      must(who(), action, undefined, refusal);
      const data = await input(request, maxImportBody);
      const file = await read(data);
      verifyScope();
      if (data.inspect === true) return reply(response, 200, inspect(file, data));
      if (data.commit !== true) return reply(response, 200, apply(store.snapshot(), file, data, who()));
      let output;
      await scopedUpdate(next => {
        output = apply(next, file, data, who());
        return output.added ? undefined : false;
      });
      return reply(response, 200, output);
    }
    const importContactKind = { action: 'contact.import', refusal: 'Only an agency manager can import contacts.', actor: contactUser,
      read: readContactFile, inspect: inspectContacts, apply: importContacts };
    const importListingKind = { action: 'listing.import', refusal: 'Only an agency manager can import listings.', actor: inboxUser,
      read: readListingFile, inspect: inspectListings, apply: importListings };

    if (method === 'GET' && pathname === '/api/contact-options') return reply(response, 200, contactOptions(store.snapshot(), searchParams));
    const personRoute = pathname.match(/^\/api\/people(?:\/([\w-]+))?$/);
    if (personRoute || pathname === '/api/people.csv') {
      const id = personRoute?.[1];
      if (method === 'GET') {
        const state = store.snapshot();
        if (id) {
          const result = profile(state, id);
          const actor = inboxUser();
          const links = workLinks(state, 'contactId', id, actor);
          const appointments = [...new Map([
            ...result.appointments.filter(row => calendarVisible(state, row, actor)).map(row => safeWorkLinks(state, row, actor)),
            ...links.appointments
          ].map(row => [row.id, row])).values()];
          const holders = holdersOf.contact(result.contact);
          return reply(response, 200, { ...result, ...contactLeadHistory(state, id, leads.actor(session)),
            reach: result.contact.archivedAt || result.contact.mergedInto ? undefined : reachFor(state, actor, { contact: result.contact }),
            canEdit: can(actor, 'contact.edit', holders), canAssign: can(actor, 'contact.assign', holders),
            inboxThreads: contactInboxThreads(state, id, actor), ...links, appointments, version: hash(result.contact) });
        }
        const { results, page, pageSize } = contactList(state, searchParams, agentFilter(inboxUser(), searchParams.get('agent') ?? ''));
        if (pathname.endsWith('.csv')) {
          requireManager('contact.export');
          response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="sylon-contacts.csv"' });
          return response.end(contactsCsv(results));
        }
        return reply(response, 200, { items: results.slice((page - 1) * pageSize, page * pageSize), total: results.length, page, pageSize });
      }
      if (method === 'POST' && id === 'import') return await importRoute(importContactKind);
      if (personRoute && (method === 'POST' || (method === 'PUT' && id))) {
        const data = await input(request);
        verifyScope();
        const actor = contactUser();
        const version = request.headers['if-match'];
        const matches = row => !version || version === '"' + hash(row) + '"';
        // A new contact carries the same retry key as tasks and deals, so saving again after a lost answer adds nothing.
        const key = method === 'POST' && !id ? request.headers['idempotency-key'] : undefined;
        if (key !== undefined && !/^[\w-]{16,100}$/.test(key)) throw new HttpError(400, 'Invalid save identifier.');
        const signature = key && hash([method, pathname, data]);
        let output;
        await scopedUpdate(next => {
          const replay = key && next.workWrites.find(entry => entry.actorId === actor.id && entry.key === key);
          if (replay) {
            if (replay.signature !== signature) throw new HttpError(409, 'This save identifier was already used.');
            const contact = next.contacts.find(row => row.id === replay.result.id);
            if (!contact) throw new HttpError(404, 'Contact not found.');
            output = { id: contact.id, contact, version: hash(contact) };
            return false;
          }
          if (method === 'POST' && id === 'bulk') output = bulkContacts(next, data, actor);
          else if (method === 'POST' && id === 'merge') {
            const primaryId = mergeContacts(next, data, actor, hash);
            rekeyContactLeads(next, primaryId, data.duplicateId);
            rekeyInboxContact(next, primaryId, data.duplicateId);
            rekeyWorkContact(next, primaryId, data.duplicateId);
            recordChanged(next, { recordType: 'contact', recordId: data.duplicateId, reason: 'merge', into: primaryId, actor });
            for (const item of [...next.workflowRuns, ...next.workflowEvents]) {
              if (item.contactId === data.duplicateId) item.contactId = primaryId;
            }
            output = { id: primaryId };
          }
          else if (method === 'POST' && id) {
            const contact = contactAction(next, id, data, actor, matches);
            recordChanged(next, { recordType: 'contact', recordId: id, reason: data.action, actor });
            output = { id, version: hash(contact) };
          } else {
            const previous = id && next.contacts.find(row => row.id === id);
            const contact = saveContact(next, id, data, actor, matches);
            if (previous && (previous.stage !== contact.stage || JSON.stringify(previous.tags) !== JSON.stringify(contact.tags))) {
              addWorkflowEvent(next, { trigger: 'contact-updated', contactId: contact.id, ownerId: contact.ownerId, at: contact.updatedAt });
            }
            output = { id: contact.id, contact, version: hash(contact) };
            if (key) next.workWrites = [...next.workWrites, { key, signature, actorId: actor.id, result: { id: contact.id } }].slice(-500);
          }
        });
        return reply(response, id ? 200 : 201, output);
      }
    }

    // /api/export is the signed-in workspace's own file; Just me has no workspace id to name.
    const exportMatch = pathname.match(exportRoute);
    if (method === 'GET' && (exportMatch || pathname === '/api/export')) {
      if (exportMatch && exportMatch[1] !== scopedWorkspaceId) throw new HttpError(404, 'Workspace export not found.');
      requireManager('workspace.export');
      const { listings, conversations, whatsappThreads, calendar, contacts, tasks, deals, savedLists, goals, crmAudit = [], activity = [], leads: enquiries } = scopedMessages(store.snapshot(), inboxUser());
      response.setHeader('Content-Disposition', 'attachment; filename="sylon-workspace.json"');
      const state = store.snapshot(), actor = inboxUser();
      const features = Object.fromEntries(registeredFeatures().filter(row => row.exportData).map(row => [row.name, row.exportData(state, actor)]));
      return reply(response, 200, { workspaceId: scopedWorkspaceId, listings, conversations,
        whatsappThreads: whatsappThreads.filter(row => !row.excluded), calendar, contacts, tasks, deals: deals.map(exportedDeal), savedLists, goals, crmAudit, activity, leads: enquiries,
        attachments: exportedAttachments(state, actor), ...(Object.keys(features).length ? { features } : {}) });
    }
    if (method === 'POST' && pathname === '/api/whatsapp/connection') {
      requireManager('channel.settings');
      const data = await input(request);
      verifyScope();
      await whatsapp.configure(data);
      return reply(response, 200, snapshot(context, inboxUser()));
    }
    if (method === 'GET' && (pathname === '/api/activity' || pathname === '/api/activity.csv')) {
      const actor = inboxUser();
      const state = scopedMessages(store.snapshot(), actor);
      state.activity = visibleWorkActivity(state, actor);
      const scope = searchParams.get('scope') || '';
      if (scope && scope !== 'whatsapp') throw new HttpError(400, 'Choose a valid activity scope.');
      if (scope === 'whatsapp') {
        const threads = new Set(state.whatsappThreads.map(row => row.id));
        state.activity = state.activity.filter(row => row.source === 'whatsapp' && threads.has(row.recordId));
      }
      const { rows, page } = historyQuery(state, searchParams);
      // Member names (F4): current members from the roster, plus anyone else named in this activity (a former member).
      const members = new Map(session ? (actor.members ?? []).map(row => [row.id, row.name]) : [['local', 'You']]);
      const names = new Map([...(accounts?.accountNames(state.activity.flatMap(row => [row.actorId, row.type === 'principal_changed' ? row.recordId : '']).filter(Boolean)) ?? []), ...members]);
      if (pathname.endsWith('.csv')) {
        requireManager('activity.export');
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="sylon-activity.csv"' });
        return response.end(activityCsv(rows, names));
      }
      const period = countPeriod(searchParams, localDay());
      const agent = searchParams.get('agent') || '';
      // Agents see their own counts; team leaders their team's, branch managers their branch's, the rest everyone's.
      const counts = { ...period, rows: dailyAgentCounts(state.activity, { ...period, names })
        .filter(row => (!agent || row.actorId === agent) && can(actor, 'activity.counts', holdersOf.member(row.actorId))) };
      const pageSize = 25;
      const start = (page - 1) * pageSize;
      // Whether each event's record can still be opened (the page no longer holds every chat and conversation).
      const threads = byId(state.whatsappThreads);
      const conversations = byId(state.conversations);
      const available = event => event.source === 'whatsapp' ? Boolean(threads.get(event.recordId) && !threads.get(event.recordId).excluded)
        : ['tasks', 'deals', 'calendar'].includes(event.source) || conversations.has(event.recordId);
      return reply(response, 200, { items: rows.slice(start, start + pageSize).map(event => ({ ...event, actorName: actorName(event, names), available: available(event),
        // Named when read, so a deleted account's name is not kept in the activity.
        ...(event.type === 'principal_changed' ? { contact: names.get(event.recordId) ?? 'Former member' } : {}) })),
        total: rows.length, page, pageSize, agents: activityAgents(members), counts });
    }
    const eventFile = pathname.match(/^\/api\/calendar\/([\w-]+)\.ics$/);
    if (method === 'GET' && eventFile) {
      const state = store.snapshot();
      const event = state.calendar.find(row => row.id === eventFile[1] && calendarVisible(state, row, inboxUser()));
      if (!event) throw new HttpError(404, 'Appointment not found.');
      response.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="sylon-appointment.ics"' });
      return response.end(calendarFile(event));
    }
    const whatsappRoute = pathname.match(/^\/api\/whatsapp\/threads\/([\w-]+)$/);
    const threadView = () => {
      const thread = scopedMessages(store.snapshot(), inboxUser(), { includeExcluded: true }).whatsappThreads.find(row => row.id === whatsappRoute[1]);
      return thread ? recentMessages(thread, pageSizes.chat) : null;
    };
    if (method === 'GET' && whatsappRoute) {
      const thread = threadView();
      if (!thread) throw new HttpError(404, 'Conversation not found.');
      return reply(response, 200, { thread });
    }
    if (method === 'POST' && whatsappRoute) {
      const data = await input(request);
      verifyScope();
      await whatsapp.action(whatsappRoute[1], data, {
        agentId: session?.account.id,
        authorize(thread, state) {
            verifyScope();
            authorizeWhatsApp(thread, inboxUser(), data.action);
            if (data.action === 'reply' && !canSendToContact(state, thread)) throw new HttpError(409, 'This contact has opted out of WhatsApp.');
          }
      });
      verifyScope();
      return reply(response, 200, { ...snapshot(context, inboxUser()), thread: threadView() });
    }

    if (method === 'GET' && pathname.startsWith('/photos/')) {
      const photo = store.snapshot().listings.find(row => row.photo?.url === pathname)?.photo;
      if (!photo || !/^\/photos\/[a-f0-9-]{36}$/.test(pathname)) throw new HttpError(404, 'Photo not found.');
      const link = await blobLink(photoDirectory, pathname.slice('/photos/'.length));
      if (link) {
        response.writeHead(302, { Location: link, 'Cache-Control': 'private, max-age=600' });
        return response.end();
      }
      let bytes;
      try { bytes = await readBlob(photoDirectory, pathname.slice('/photos/'.length)); }
      catch (error) { if (error.code === 'ENOENT') throw new HttpError(404, 'Photo not found.'); throw error; }
      // A photo never changes under its address, so it is not downloaded again for a while (as with file storage).
      response.writeHead(200, { 'Content-Type': photo.contentType, 'Content-Length': bytes.length, 'Cache-Control': 'private, max-age=600' });
      return response.end(bytes);
    }
    if (method === 'GET' && pathname === '/api/workspace') return reply(response, 200, snapshot(context, inboxUser()));
    if (desktop && pathname === '/api/desktop/status' && method === 'GET') {
      return reply(response, 200, {
        version: process.env.SYLON_APP_VERSION || null,
        updates: { state: process.env.SYLON_UPDATE_STATE || 'not-configured', reason: process.env.SYLON_UPDATE_REASON || 'Automatic updates are not configured for this local build.' }
      });
    }
    // Example records, for one person on their own computer only.
    if (desktop && pathname === '/api/demo-data') {
      if (method === 'GET') return reply(response, 200, demoDataStatus(store.snapshot()));
      if (method === 'POST') {
        const data = await input(request);
        if (!['add', 'remove'].includes(data.action)) throw new HttpError(400, 'Choose to add or remove the example records.');
        let outcome;
        await scopedUpdate(state => { outcome = data.action === 'add' ? addDemoData(state) : removeDemoData(state); });
        return reply(response, 200, { ...demoDataStatus(store.snapshot()), ...(data.action === 'remove' ? outcome : {}) });
      }
      throw new HttpError(405, 'Method not allowed.');
    }
    if (method === 'GET' && pathname === '/api/assistant/usage') {
      return reply(response, 200, context.hostedAI?.status().enabled ? context.hostedAI.usage({manage:can(inboxUser(),'ai.settings')}) : context.localAI?.usage() ?? context.brain?.usage() ?? { model: null, dailyLimit: null, days: [] });
    }
    if(pathname==='/api/assistant/hosted-connection'&&context.hostedAI){
      requireManager('ai.settings');verifyScope();
      if(method==='GET')return reply(response,200,context.hostedAI.inspect());
      if(method==='POST')return reply(response,200,await context.hostedAI.configure(await input(request),{verifyScope}));
      throw new HttpError(405,'Method not allowed.');
    }
    if (pathname === '/api/assistant/connection' && context.localAI) {
      if (method === 'GET') return reply(response, 200, await context.localAI.inspect(searchParams.get('address') ?? undefined));
      if (method === 'POST') {
        const data = await input(request);
        if (!['connect', 'disconnect'].includes(data.action)) throw new HttpError(400, 'Choose a connection action.');
        const status = await context.localAI.configure(data);
        return reply(response, 200, status);
      }
    }
    if (method === 'POST' && pathname === '/api/assistant') {
      const data = await input(request);
      const question = field(data, 'question', 'Question', 500);
      if(workspaces.mode==='pilot'&&process.env.SYLON_TEAM_ONBOARDING==='1'&&!context.hostedAI?.status().enabled)return reply(response,200,{answer:'No AI is connected here. Your team owner can add an API key in Configure your AI, or use the Sylon desktop app with LM Studio on this computer. Shared records remain available in your browser.',mode:'device-required',provider:'LM Studio',sources:[]});
      if(context.hostedAI?.status().enabled){
        const previous=Array.isArray(data.previousSources)?data.previousSources.filter(id=>typeof id==='string').slice(0,10):[];
        const scopedSnapshot=()=>{
          verifyScope();
          return authorizedAssistantSnapshot(store.snapshot(),inboxUser());
        };
        return reply(response,200,await context.hostedAI.answer(question,previous,{snapshot:scopedSnapshot,verifyScope}));
      }
      if (context.localAI?.status().enabled) {
        const previous = Array.isArray(data.previousSources) ? data.previousSources.filter(id => typeof id === 'string').slice(0, 10) : [];
        return reply(response, 200, await context.localAI.answer(question, previous));
      }
      if(context.hostedAI&&workspaces.mode==='pilot')return reply(response,200,{answer:'No AI is connected. Your team owner can add an API key in Configure your AI, or connect a local model on this computer.',mode:'disconnected',sources:[]});
      if (context.brain) {
        const previousSources = Array.isArray(data.previousSources) ? data.previousSources.filter(id => typeof id === 'string').slice(0, 4) : [];
        const answer = await context.brain.answer(question, previousSources, threads => {
          try { verifyScope(); } catch { return []; }
          const actor = inboxUser();
          return threads.filter(thread => canReadThread(thread, actor));
        });
        verifyScope();
        return reply(response, 200, { ...answer, mode: 'model' });
      }
      if (accounts) {
        return reply(response, 200, { answer: 'Connect Sylon’s AI model to ask about your approved WhatsApp work chats.', mode: 'disconnected', sources: [] });
      }
      const { answer, draft } = await demoProvider.answer({ question, workspace: store.snapshot() });
      if (draft) await store.update(workspace => { recordPreparedDraft(workspace, draft); });
      return reply(response, 200, { answer, mode: desktop ? 'desktop' : 'demo', draftPrepared: Boolean(draft) });
    }

    if (method === 'POST' && pathname === '/api/listings/import') return await importRoute(importListingKind);
    // A manager moves several listings to one listing agent (F5).
    if (method === 'POST' && pathname === '/api/listings/assign') {
      const data = await input(request);
      let changed = 0;
      await scopedUpdate(next => {
        changed = reassignListings(next, data, listingTeam(inboxUser()));
        return changed ? undefined : false;
      });
      return reply(response, 200, { ...snapshot(context, inboxUser()), changed });
    }
    const route = pathname.match(/^\/api\/(listings|conversations|calendar)(?:\/([\w-]+))?$/);
    if (route && method === 'GET') {
      const [, collection, id] = route;
      const actor = inboxUser();
      const state = store.snapshot();
      if (id) {
        const row = recordView(state, collection, id, actor);
        if (!row || (collection === 'calendar' && !calendarVisible(state, byId(state.calendar).get(id), actor))) throw new HttpError(404, 'This record could not be found.');
        return reply(response, 200, { row });
      }
      if (collection === 'conversations') return reply(response, 200, conversationPage(state, searchParams));
      if (collection === 'calendar') return reply(response, 200, calendarRange(state, searchParams, actor));
      return reply(response, 200, listingPage(state, searchParams, actor));
    }
    if (route && ((method === 'POST' && !route[2]) || (method === 'PUT' && route[2]))) {
      const [, collection, existingId] = route;
      const key = request.headers['idempotency-key'];
      const match = request.headers['if-match'];
      if (key !== undefined && !/^[\w-]{16,100}$/.test(key)) throw new HttpError(400, 'Invalid idempotency key.');
      if (match !== undefined && (!existingId || !/^"[a-f0-9]{64}"$/.test(match))) throw new HttpError(400, 'Invalid record version.');
      const data = await input(request, collection === 'listings' ? MAX_LISTING_BODY_BYTES : 32_768);
      const signature = key && hash([method, pathname, match, data]);
      let savedVersion;
      let savedId;
      let newPhotoPath;
      let previousPhoto;
      try {
        await scopedUpdate(async next => {
          const now = Date.now();
          const requests = key ? (next.requests ?? []).filter(entry => now - entry.at < requestLifetime) : [];
          const replay = requests.find(entry => entry.key === key);
          if (replay) {
            if (replay.signature !== signature) throw new HttpError(409, 'This save key was already used for a different change.');
            savedVersion = replay.version;
            return false;
          }
          const records = next[collection];
          const index = existingId ? records.findIndex(row => row.id === existingId) : -1;
          if (existingId && index < 0) throw new HttpError(404, 'This record could not be found.');
          if (match && match !== '"' + versionOf(records[index]) + '"') {
            throw new HttpError(412, 'This record changed elsewhere. Review its latest version before trying again.');
          }
          if (collection === 'calendar' && index >= 0 && !calendarVisible(next, records[index], inboxUser())) throw new HttpError(404, 'Appointment not found.');
          // Appointments: their owner (or anyone, when unowned) and managers within reach; conversations: every member
          // but read-only ones. Listings are checked below with their agents.
          if (collection === 'calendar') must(inboxUser(), 'appointment.edit', index >= 0 ? holdersOf.appointment(records[index]) : { members: [inboxUser().id] }, 'You can view this appointment but not change it.');
          if (collection === 'conversations') must(inboxUser(), 'conversation.edit', undefined, 'Read-only members cannot change conversations.');
          // Listings (F5): only the listing's agents and managers edit it; agents are checked before anything is saved.
          let agents;
          if (collection === 'listings') {
            const team = listingTeam(inboxUser());
            if (index >= 0 && !canEditListing(records[index], team)) throw new HttpError(403, 'Only this listing\'s agents and managers can edit it.');
            agents = saveListingAgents(data, records[index], team);
          }
          const record = recordFor(collection, data, next, existingId ?? randomUUID());
          if (agents) Object.assign(record, agents);
          savedId = record.id;
          if (records[index]?.demoDataset) Object.assign(record, { demo: records[index].demo === true, demoDataset: records[index].demoDataset });
          if (collection === 'calendar') {
            Object.assign(record, calendarWorkRefs(next, data, records[index], inboxUser()));
            // Who put the appointment in its owner's calendar (F7): booking for someone else notifies them.
            record.bookedBy = record.ownerId !== records[index]?.ownerId ? inboxUser().id : records[index]?.bookedBy ?? '';
            const completed = record.status === 'Completed' && records[index]?.status !== 'Completed';
            if (record.status !== 'Completed') {
              record.completedAt = '';
              record.completedOwnerId = '';
            }
            if (completed) {
              record.completedAt = record.updatedAt;
              record.completedOwnerId = record.ownerId || inboxUser().id;
              if (record.contactId || record.leadId) {
                addWorkflowEvent(next, { trigger: 'appointment-completed', contactId: record.contactId, leadId: record.leadId,
                  ownerId: record.ownerId, at: record.updatedAt });
              }
            }
            if (record.kind === 'Viewing' && completed) {
              recordActivity(next, { type: 'viewing_completed', source: 'calendar', recordId: record.id,
                contact: next.contacts.find(row => row.id === record.contactId)?.name, actor: 'agent', actorId: inboxUser().id });
            }
          }
          if (collection === 'conversations') {
            linkConversation(next, record, records[index], data.contactId, contactUser());
            // A newly logged call or conversation note counts towards its member's daily work (F4).
            if (index < 0) recordActivity(next, { type: 'conversation_logged', source: 'conversations', recordId: record.id, contact: record.contact,
              channel: record.channel, actor: 'agent', actorId: inboxUser().id });
          }
          if (collection === 'listings' && data.photo !== undefined) {
            previousPhoto = record.photo;
            record.photo = null;
            if (data.photo !== null) {
              const photoBytes = decodePhoto(data.photo);
              const filename = randomUUID();
              newPhotoPath = filename;
              await writeBlob(photoDirectory, filename, photoBytes, data.photo.contentType);
              record.photo = { url: '/photos/' + filename, contentType: data.photo.contentType, sizeBytes: photoBytes.length };
            }
          }
          if (index >= 0) records.splice(index, 1);
          if (collection === 'conversations' || index < 0) records.unshift(record);
          else records.splice(index, 0, record);
          savedVersion = hash(record);
          if (key) next.requests = [...requests, { key, signature, version: savedVersion, at: now }].slice(-requestLimit);
        });
      } catch (error) {
        if (newPhotoPath) await removeBlob(photoDirectory,newPhotoPath).catch(() => {});
        throw error;
      }
      // Never remove the old image until both the new file and record are saved.
      if (previousPhoto && /^\/photos\/[a-f0-9-]{36}$/.test(previousPhoto.url)) {
        await removeBlob(photoDirectory, previousPhoto.url.slice('/photos/'.length)).catch(() => {});
      }
      return reply(response, existingId ? 200 : 201, { ...snapshot(context, inboxUser()), savedVersion,
        record: savedId ? recordView(store.snapshot(), collection, savedId, inboxUser()) : null });
    }
    if (method === 'GET' && !pathname.startsWith('/api/') && request.headers.accept?.includes('text/html')) {
      const page = await readFile(new URL('../public/not-found.html', import.meta.url));
      response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return response.end(page);
    }
    throw new HttpError(404, 'That page could not be found.');
  } catch (error) {
    if (!(error instanceof HttpError)) {
      console.error('Sylon request failed.', error.code ?? error.name);
      errorReports.capture(error, { source: 'server', tags: { route: (request.method ?? '') + ' ' + String(request.url ?? '').split('?')[0] } });
    }
    reply(response, error.status ?? 500, { error: error.status ? error.message : 'Something went wrong. Try again.', ...(error.unavailable ? { database: 'unavailable' } : {}) });
  }finally{inflight--;}
});

const settleTeam = async (id, context) => {
  checkedTeams.set(id, Date.now());
  changedTeams.delete(id);
  await context.store.update(next => settleWorkflows(next, workspaces.accounts?.routingRoster(id) ?? { members: [], teams: [] }));
};
// A team that has just been opened is brought up to date before anyone reads it.
settleOpened = async (id, context) => {
  try {
    await leads.settleAll([[id, context]]);
    await settleTeam(id, context);
  } catch (error) { if (!error.unavailable) console.error('Workflow check failed.', error.code ?? error.name); }
};
let settling;
let lastReminderScan = 0;
function settleAll() {
  if (settling) return;
  settling = (async () => {
    const due = workspaces.leadContexts().filter(([id]) => !notifier || changedTeams.has(id) || Date.now() - (checkedTeams.get(id) ?? 0) >= quietCheckMilliseconds);
    await leads.settleAll(due);
    await onboarding?.eraseClosed();
    const results = await Promise.allSettled(due.map(async ([id, context]) => settleTeam(id, await context)));
    for (const entry of results) if (entry.status === 'rejected' && !entry.reason.unavailable) console.error('Workflow check failed.', entry.reason.code ?? entry.reason.name);
    // Reminders (leads near their deadline, appointments in 30 minutes, tasks due today) about every 20 seconds.
    if (notifier && Date.now() - lastReminderScan >= 20_000) { lastReminderScan = Date.now(); await notifier.scan(); }
  })().finally(() => { settling = undefined; });
  return settling;
}
const checkWorkspace = () => settleAll()?.catch(() => console.error('Workspace check failed.'));
let timer = setInterval(checkWorkspace, 5_000).unref();
// First reads must include overdue workflow decisions, including stop-on-reply.
await checkWorkspace();
if (desktop && process.parentPort) {
  process.parentPort.on('message', ({ data }) => {
    if(data==='shutdown-for-switch'){
      draining=true;clearInterval(timer);
      void waitForBackgroundWork({work:detachedWork,active:()=>inflight>0||Boolean(settling),timeout:7500}).then(()=>{
        server.close(async()=>{await closeStorage();process.exit(0);});
      },()=>{draining=false;timer=setInterval(checkWorkspace,5000).unref();process.parentPort.postMessage({switchRefused:true});});
      return;
    }
    if (data !== 'shutdown') return;
    shutdown();
  });
}
server.listen(port, address, () => {
  const localPort = server.address().port;
  if (desktop && process.parentPort) process.parentPort.postMessage({ port: localPort });
  else console.log('Sylon Systems · http://' + address + ':' + localPort);
  // Teams open after the server is already answering. Opening them first left everyone waiting for every team,
  // including any whose database did not answer. A request for a team not open yet opens it straight away.
  if (onboarding?.enabled) {
    const resuming = workspaces.resumeTeams(() => draining).catch(error => console.error('Teams could not be resumed.', error.code ?? error.name));
    detachedWork.add(resuming);
    void resuming.finally(() => detachedWork.delete(resuming));
  }
});
// Nightly encrypted backups when the SYLON_BACKUP_* settings are present (backups.mjs). A wrong setting is
// reported but does not stop the workspace from serving.
let backups=null;
if(database){
  try{backups=scheduleBackups();}
  catch(error){console.error('Backups are not running: '+error.message);errorReports.capture(error,{source:'backup'});}
}
let shuttingDown=false;
function shutdown(){
  if(shuttingDown)return;shuttingDown=true;draining=true;
  backups?.stop();
  clearInterval(timer);
  notifier?.closeAll();
  server.close();
  void waitForBackgroundWork({work:detachedWork,active:()=>inflight>0||Boolean(settling),timeout:7000})
    .then(async()=>{await closeStorage();process.exit(0);},()=>process.exit(1));
  setTimeout(() => process.exit(1),8000).unref();
}
for (const signal of ['SIGTERM','SIGINT']) process.once(signal,shutdown);
