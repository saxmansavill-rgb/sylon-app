import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { actorFor, can, holdersOf, scopeOf } from './permissions.mjs';
import { localDay } from './overview.mjs';
import { featureEvents, featureNotificationTypes, logReminders, reminderDigests } from './feature-registry.mjs';

// Desktop notifications (F3). A saved change (store.observe) or the reminder scan finds events, notify() keeps one
// row per event in the workspace's `notifications` list (so a restart never repeats one) and sends it to the
// member's open event streams (GET /api/events). The Sylon desktop app keeps one stream open from its main
// process and shows each event as a native notification, also while its window is closed.

export const notificationTypes = [
  { id: 'leadAssigned', label: 'A lead is assigned to me or offered to my team' },
  { id: 'leadDeadline', label: 'A lead of mine is close to its response deadline' },
  { id: 'leadEscalated', label: 'A lead passes its response deadline' },
  { id: 'whatsappHandoff', label: 'A WhatsApp conversation needs me' },
  { id: 'appointmentBooked', label: 'Someone books an appointment for me' },
  { id: 'appointmentSoon', label: 'An appointment starts in 30 minutes' },
  { id: 'taskDue', label: 'A task is due today' },
  { id: 'agencyRole', label: 'An agency is handed to me' },
  { id: 'reminders', label: 'Dates and reminders' }
];
const typeIds = () => [...notificationTypes, ...featureNotificationTypes()].map(row => row.id);
// South Africa has one offset all year, as calendar.mjs assumes for appointments.
const timeZone = 'Africa/Johannesburg';
const offset = '+02:00';
const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const defaultQuiet = Object.freeze({ enabled: true, start: '21:00', end: '07:00' });
const keepFor = 48 * 3_600_000;
const keepRows = 500; // newest rows kept whole; older ones keep only what stops a repeat
const replayFor = 15 * 60_000;
const appointmentLead = 30 * 60_000;
const taskHour = '08:00';
const heartbeat = 25_000;
const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const clip = (value, max) => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? text.slice(0, max - 1) + '…' : text; };
const timeOf = date => clock.format(date);
const at = (day, time) => new Date(day + 'T' + time + ':00' + offset);

export function notificationSettings(state, memberId) {
  const saved = state.notificationSettings?.[memberId] ?? {};
  const events = Object.fromEntries(typeIds().map(id => [id, saved.events?.[id] !== false]));
  return { events, quiet: { ...defaultQuiet, ...(saved.quiet ?? {}) }, timeZone };
}

export function saveNotificationSettings(state, memberId, data) {
  if (!memberId) throw new HttpError(403, 'Sign in to choose your notifications.');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Choose your notification settings.');
  const current = notificationSettings(state, memberId);
  const events = { ...current.events };
  if (data.events !== undefined) {
    if (!data.events || typeof data.events !== 'object' || Array.isArray(data.events)) throw new HttpError(400, 'Choose which events notify you.');
    for (const [id, value] of Object.entries(data.events)) {
      if (!typeIds().includes(id) || typeof value !== 'boolean') throw new HttpError(400, 'Choose which events notify you.');
      events[id] = value;
    }
  }
  const quiet = { ...current.quiet };
  if (data.quiet !== undefined) {
    const { enabled, start, end } = data.quiet ?? {};
    if (typeof enabled !== 'boolean' || !validTime(start) || !validTime(end) || start === end) {
      throw new HttpError(400, 'Choose quiet hours with a different start and end time.');
    }
    Object.assign(quiet, { enabled, start, end });
  }
  state.notificationSettings = { ...state.notificationSettings, [memberId]: { events, quiet } };
  return notificationSettings(state, memberId);
}

// Whether quiet hours are on at `now`, and when that next changes (null when quiet hours are off).
export function quietState(settings, now = new Date()) {
  const { enabled, start, end } = settings.quiet;
  if (!enabled) return { quiet: false, until: null };
  const time = timeOf(now);
  const quiet = start < end ? time >= start && time < end : time >= start || time < end;
  const boundary = quiet ? end : start;
  let next = at(localDay(now), boundary);
  if (next <= now) next = new Date(next.valueOf() + 86_400_000);
  return { quiet, until: next.toISOString() };
}

// The managers who hear about a record nobody (or not only its agent) is handling: those whose role reaches it at
// branch or agency scope. A personal workspace's one member is its principal.
const managers = (roster, action, holders = {}) => roster.members.filter(row => {
  const member = actorFor({ id: row.id, role: row.role, agency: true, members: roster.members, teams: roster.teams, branches: roster.branches ?? [] });
  return ['branch', 'agency'].includes(scopeOf(member, action)) && can(member, action, holders);
}).map(row => row.id);
const teamMembers = (roster, teamId) => (roster.teams.find(row => row.id === teamId)?.memberIds ?? []).filter(id => roster.members.some(row => row.id === id));
const memberName = (roster, id) => roster.members.find(row => row.id === id)?.name || 'an agent';
const isMember = (roster, id) => roster.members.some(row => row.id === id);
const leadName = lead => clip(lead.name, 60) || 'New enquiry';
const leadDetail = lead => [lead.type ? lead.type + ' enquiry' : 'Enquiry', clip(lead.source, 60)].filter(Boolean).join(' · ');
const changed = (previous, next) => {
  const before = new Map((previous ?? []).map(row => [row.id, row]));
  return (next ?? []).filter(row => before.get(row.id) !== row).map(row => [before.get(row.id), row]);
};
const openEnquiry = lead => lead.kind === 'enquiry' && lead.status === 'open' && !lead.deletedAt;

// Events from one saved change: leads assigned, offered to a pool or escalated, WhatsApp handoffs, and appointments
// someone else put in a member's calendar (F7).
export function changeEvents(previous, next, roster) {
  const events = [];
  if (previous.leads !== next.leads) {
    for (const [old, lead] of changed(previous.leads, next.leads)) {
      if (!openEnquiry(lead)) continue;
      const name = leadName(lead);
      const actorId = lead.history?.at(-1)?.actorId;
      if (lead.ownerId && lead.ownerId !== old?.ownerId && actorId !== lead.ownerId && isMember(roster, lead.ownerId)) {
        events.push({ memberId: lead.ownerId, type: 'leadAssigned', key: 'lead-assigned:' + lead.id + ':' + lead.ownerId + ':' + (lead.history?.length ?? 0),
          title: 'New lead: ' + name, body: leadDetail(lead), page: 'leads', recordId: lead.id });
      }
      if (!lead.ownerId && lead.pool && lead.pool.claimUntil !== old?.pool?.claimUntil) {
        for (const id of teamMembers(roster, lead.pool.teamId)) events.push({ memberId: id, type: 'leadAssigned',
          key: 'lead-pool:' + lead.id + ':' + lead.pool.claimUntil + ':' + id, title: 'Lead to claim: ' + name,
          body: 'Claim it within ' + lead.pool.minutes + ' minutes. ' + leadDetail(lead), page: 'leads', recordId: lead.id });
      }
      if (lead.escalatedAt && !old?.escalatedAt) {
        const holders = holdersOf.lead(lead, { members: roster.members, teams: roster.teams });
        for (const id of new Set([lead.ownerId, ...managers(roster, 'lead.assign', holders)].filter(id => id && isMember(roster, id)))) {
          events.push({ memberId: id, type: 'leadEscalated', key: 'lead-escalated:' + lead.id + ':' + lead.escalatedAt + ':' + id, urgent: true,
            title: 'Response overdue: ' + name,
            body: lead.ownerId === id ? 'The first-response target has passed.' : lead.ownerId ? 'Assigned to ' + memberName(roster, lead.ownerId) + '. The first-response target has passed.' : 'Unassigned. The first-response target has passed.',
            page: 'leads', recordId: lead.id });
        }
      }
    }
  }
  if (previous.whatsappThreads !== next.whatsappThreads) {
    for (const [old, thread] of changed(previous.whatsappThreads, next.whatsappThreads)) {
      const handoff = thread.handoff;
      if (thread.excluded || handoff?.status !== 'waiting' || handoff.manual) continue;
      if (old?.handoff?.status === 'waiting' && old.handoff.messageId === handoff.messageId) continue;
      const stored = thread.inbox ?? {};
      let ids = isMember(roster, stored.ownerId) ? [stored.ownerId] : stored.teamId ? teamMembers(roster, stored.teamId) : [];
      if (!ids.length) ids = managers(roster, 'thread.team', { open: true });
      for (const id of ids) events.push({ memberId: id, type: 'whatsappHandoff', key: 'handoff:' + thread.id + ':' + handoff.messageId + ':' + id,
        urgent: Boolean(handoff.urgent), title: (handoff.urgent ? 'Urgent WhatsApp: ' : 'WhatsApp: ') + (clip(thread.contact, 60) || 'a contact'),
        body: clip(handoff.title || handoff.reason || 'This conversation needs a reply from you.', 120), page: 'inbox', recordId: thread.id });
    }
  }
  if (previous.calendar !== next.calendar) {
    for (const [old, row] of changed(previous.calendar, next.calendar)) {
      if (row.status !== 'Scheduled' || !row.ownerId || row.ownerId === old?.ownerId || !row.bookedBy || row.bookedBy === row.ownerId) continue;
      if (!isMember(roster, row.ownerId)) continue;
      const day = /^\d{4}-\d{2}-\d{2}$/.test(row.date ?? '') ? new Date(row.date + 'T12:00:00Z').toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
      events.push({ memberId: row.ownerId, type: 'appointmentBooked', key: 'appointment-booked:' + row.id + ':' + row.ownerId + ':' + (row.updatedAt ?? ''),
        title: (row.kind === 'Viewing' ? 'Viewing booked for you: ' : 'Appointment booked for you: ') + clip(row.title, 60),
        body: [day, row.time, 'Booked by ' + memberName(roster, row.bookedBy)].filter(Boolean).join(' · '), page: 'calendar', recordId: row.id });
    }
  }
  events.push(...featureEvents(previous, next, roster));
  return events;
}

// Events that come due with time: leads near their deadline, appointments in 30 minutes, tasks due today.
export function dueEvents(state, roster, now = new Date()) {
  const events = [];
  const time = now.valueOf();
  for (const lead of state.leads ?? []) {
    if (!openEnquiry(lead) || !lead.ownerId || lead.escalatedAt || lead.firstResponseAt || !isMember(roster, lead.ownerId)) continue;
    const due = Date.parse(lead.responseDueAt);
    const window = due - Date.parse(lead.receivedAt);
    if (!Number.isFinite(due) || !(window > 0)) continue;
    const left = due - time;
    if (left > 0 && left <= Math.min(10 * 60_000, window / 2)) events.push({ memberId: lead.ownerId, type: 'leadDeadline',
      key: 'lead-deadline:' + lead.id + ':' + lead.responseDueAt, title: 'Reply soon: ' + leadName(lead),
      body: 'The first response is due at ' + timeOf(new Date(due)) + '. ' + leadDetail(lead), page: 'leads', recordId: lead.id });
  }
  const owners = row => row.ownerId ? (isMember(roster, row.ownerId) ? [row.ownerId] : []) : managers(roster, 'task.edit');
  for (const row of state.calendar ?? []) {
    if (row.status !== 'Scheduled' || !row.date || !row.time) continue;
    const start = at(row.date, row.time).valueOf();
    if (!(start - time > 0 && start - time <= appointmentLead)) continue;
    for (const id of owners(row)) events.push({ memberId: id, type: 'appointmentSoon', key: 'appointment:' + row.id + ':' + row.date + 'T' + row.time + ':' + id,
      title: (row.kind || 'Appointment') + ' at ' + row.time + ': ' + clip(row.title, 60), body: 'Starts in ' + Math.max(1, Math.round((start - time) / 60_000)) + ' minutes.',
      page: 'calendar', recordId: row.id });
  }
  const today = localDay(now);
  if (timeOf(now) >= taskHour) for (const row of state.tasks ?? []) {
    if (row.completedAt || row.deletedAt || row.due !== today) continue;
    for (const id of owners(row)) events.push({ memberId: id, type: 'taskDue', key: 'task-due:' + row.id + ':' + row.due + ':' + id,
      urgent: row.priority === 'Urgent', title: 'Task due today: ' + clip(row.title, 60), body: row.priority === 'Urgent' ? 'Urgent task.' : 'Due today.',
      page: 'tasks', recordId: row.id });
  }
  return events;
}

const topicsFor = { leads: ['leads', 'alerts'], whatsappThreads: ['inbox', 'alerts'], tasks: ['tasks', 'alerts'], calendar: ['calendar'],
  workflowRuns: ['alerts'], workflowAlerts: ['alerts'], deals: ['deals'], contacts: ['contacts'] };

function eventText(name, data, id) {
  return (id ? 'id: ' + id + '\n' : '') + 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
}
const publicRow = ({ key, memberId, quiet, ...row }) => row;

export function createNotifier({ roster: rosterFor, now = () => new Date(), onError = () => {} } = {}) {
  const stores = new Map();
  const streams = new Map();
  const pendingTopics = new Map();
  const listOf = workspaceId => streams.get(workspaceId) ?? new Set();
  const write = (stream, text) => { if (!stream.response.writableEnded) stream.response.write(text); };

  function broadcast(workspaceId, topics) {
    if (!topics.length || !listOf(workspaceId).size) return;
    const pending = pendingTopics.get(workspaceId);
    if (pending) { topics.forEach(topic => pending.add(topic)); return; }
    pendingTopics.set(workspaceId, new Set(topics));
    setTimeout(() => {
      const send = [...pendingTopics.get(workspaceId)];
      pendingTopics.delete(workspaceId);
      for (const stream of listOf(workspaceId)) write(stream, eventText('change', { topics: send }));
    }, 250).unref?.();
  }

  async function notify(workspaceId, events) {
    const store = stores.get(workspaceId);
    if (!store || !events.length) return [];
    const time = now();
    let fresh = [];
    await store.update(state => {
      const current = state.notifications ?? [];
      const rows = current.filter(row => time - Date.parse(row.at) < keepFor);
      const keys = new Set(rows.map(row => row.key));
      fresh = [];
      for (const event of events) {
        if (keys.has(event.key)) continue;
        const settings = notificationSettings(state, event.memberId);
        const test = event.type === 'test';
        if (!test && !settings.events[event.type]) continue;
        keys.add(event.key);
        const quiet = !test && quietState(settings, time).quiet;
        const row = { id: randomUUID(), key: event.key, memberId: event.memberId, type: event.type, title: clip(event.title, 120), body: clip(event.body, 200),
          page: event.page, recordId: event.recordId ?? '', urgent: Boolean(event.urgent), at: time.toISOString(), ...(quiet ? { quiet: true } : {}) };
        rows.push(row);
        if (!quiet) fresh.push(row);
      }
      if (rows.length === current.length && rows.every((row, index) => row === current[index])) return false;
      // Dropping a row younger than keepFor would send its event again on the next scan, so old rows only shrink.
      const whole = rows.length - keepRows;
      state.notifications = rows.map((row, index) => index >= whole || row.trimmed ? row
        : { id: row.id, key: row.key, memberId: row.memberId, type: row.type, at: row.at, quiet: true, trimmed: true });
    });
    for (const row of fresh) for (const stream of listOf(workspaceId)) {
      if (stream.memberId === row.memberId) write(stream, eventText('notification', publicRow(row), row.id));
    }
    return fresh.map(publicRow);
  }

  function attach(workspaceId, store) {
    if (stores.get(workspaceId) === store) return;
    stores.set(workspaceId, store);
    store.observe((previous, next) => {
      if (stores.get(workspaceId) !== store) return;
      broadcast(workspaceId, [...new Set(Object.keys(topicsFor).filter(key => previous[key] !== next[key]).flatMap(key => topicsFor[key]))]);
      if (previous.notificationSettings !== next.notificationSettings) {
        for (const stream of listOf(workspaceId)) {
          if (previous.notificationSettings?.[stream.memberId] !== next.notificationSettings?.[stream.memberId]) {
            write(stream, eventText('settings', quietState(notificationSettings(next, stream.memberId), now())));
          }
        }
      }
      const events = changeEvents(previous, next, rosterFor(workspaceId));
      if (events.length) notify(workspaceId, events).catch(error => onError(error));
    });
  }

  // One "Dates and reminders" digest per person per day, from 08:00. Someone in quiet hours hears after they end.
  async function remind(workspaceId, store) {
    const time = now();
    if (timeOf(time) < taskHour) return;
    const state = store.snapshot(), today = localDay(time);
    const sent = new Set((state.notifications ?? []).map(row => row.key));
    const digests = reminderDigests(state, rosterFor(workspaceId), today, managers)
      .filter(row => !sent.has(row.key) && !quietState(notificationSettings(state, row.memberId), time).quiet);
    if (!digests.length) return;
    await notify(workspaceId, digests.map(({ memberId, key, fresh }) => ({ memberId, key, type: 'reminders', title: 'Dates and reminders',
      body: (fresh.length === 1 ? '1 date needs' : fresh.length + ' dates need') + ' your attention. ' + clip(fresh[0].title, 100), page: 'reminders' })));
    await store.update(next => { logReminders(next, digests, today); });
  }

  // Reminders that come due with time. Called from the server's workspace check.
  async function scan() {
    for (const [workspaceId, store] of stores) {
      try {
        const events = dueEvents(store.snapshot(), rosterFor(workspaceId), now());
        if (events.length) await notify(workspaceId, events);
        await remind(workspaceId, store);
      } catch (error) { if (!error.unavailable) onError(error); }
    }
  }

  function open({ workspaceId, memberId, response, lastEventId, client = 'app', valid = () => true }) {
    const store = stores.get(workspaceId);
    if (!store) throw new HttpError(503, 'Notifications are starting. Try again shortly.');
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const stream = { memberId, response, client };
    if (!streams.has(workspaceId)) streams.set(workspaceId, new Set());
    streams.get(workspaceId).add(stream);
    const state = store.snapshot();
    response.write('retry: 5000\n\n');
    write(stream, eventText('hello', quietState(notificationSettings(state, memberId), now())));
    const rows = state.notifications ?? [];
    const seen = typeof lastEventId === 'string' ? rows.findIndex(row => row.id === lastEventId) : -1;
    if (seen >= 0) {
      const oldest = now() - replayFor;
      for (const row of rows.slice(seen + 1)) {
        if (row.memberId === memberId && !row.quiet && Date.parse(row.at) >= oldest) write(stream, eventText('notification', publicRow(row), row.id));
      }
    }
    const timer = setInterval(() => {
      if (!valid()) return response.end();
      write(stream, ': ping\n\n');
    }, heartbeat);
    timer.unref?.();
    const close = () => { clearInterval(timer); listOf(workspaceId).delete(stream); };
    response.on('close', close);
    response.on('error', close);
    return stream;
  }

  function closeAll() {
    for (const set of streams.values()) for (const stream of set) stream.response.end();
    streams.clear();
  }

  // A member's role changed: their open pages ask again who they are, and their streams start afresh.
  function tell(workspaceId, memberIds) {
    for (const stream of listOf(workspaceId)) {
      if (!memberIds.includes(stream.memberId)) continue;
      write(stream, eventText('change', { topics: ['session'] }));
      stream.response.end();
    }
  }

  // A closed agency: end its open streams and stop watching its records.
  function detach(workspaceId) {
    stores.delete(workspaceId);
    for (const stream of listOf(workspaceId)) stream.response.end();
    streams.delete(workspaceId);
  }

  const desktopApps = (workspaceId, memberId) => [...listOf(workspaceId)].filter(row => row.memberId === memberId && row.client === 'desktop').length;
  return { attach, detach, tell, notify, scan, open, closeAll, desktopApps, streamCount: () => [...streams.values()].reduce((sum, set) => sum + set.size, 0) };
}
