import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { can, holdersOf, writes } from './permissions.mjs';

export const enquiryTypes = ['Buyer', 'Seller', 'Tenant', 'Landlord', 'Other'];
export const leadKinds = ['enquiry', 'property_saved', 'property_viewed'];
const modes = ['queue', 'agent', 'rotation', 'pool'];
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Johannesburg', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function leadText(value, field, max, required = false) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((required && !clean) || clean.length > max || (value != null && typeof value !== 'string')) {
    throw new HttpError(400, 'Enter a valid ' + field + ' of up to ' + max + ' characters.');
  }
  return clean;
}

export function integer(value, field, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new HttpError(400, 'Choose a ' + field + ' between ' + min + ' and ' + max + '.');
  }
  return value;
}

export function distribution(data, roster, allowPool = true) {
  const mode = data?.mode ?? 'queue';
  if (!modes.includes(mode) || (!allowPool && mode === 'pool')) throw new HttpError(400, 'Choose a valid assignment method.');
  if (mode === 'agent') {
    if (!roster.members.some(row => row.id === data.agentId)) throw new HttpError(400, 'Choose an active agent.');
    return { mode, agentId: data.agentId };
  }
  if (mode === 'rotation' || mode === 'pool') {
    if (!roster.teams.some(row => row.id === data.teamId)) throw new HttpError(400, 'Choose an active team.');
    return mode === 'rotation' ? { mode, teamId: data.teamId } : {
      mode, teamId: data.teamId, minutes: integer(data.minutes ?? 10, 'claim window in minutes', 1, 1440),
      fallback: distribution(data.fallback, roster, false)
    };
  }
  return { mode };
}

export function routingRule(data, roster) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Enter a valid routing rule.');
  const type = data.type ?? '';
  const kind = data.kind ?? '';
  if ((type && !enquiryTypes.includes(type)) || (kind && !leadKinds.includes(kind))) {
    throw new HttpError(400, 'Choose an available enquiry and event type.');
  }
  const amount = (value, label) => value == null ? null : integer(value, label, 0, 1_000_000_000_000);
  const minPrice = amount(data.minPrice, 'minimum price');
  const maxPrice = amount(data.maxPrice, 'maximum price');
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) throw new HttpError(400, 'Minimum price must be below maximum price.');
  return {
    id: typeof data.id === 'string' && /^[\w-]{1,60}$/.test(data.id) ? data.id : randomUUID(),
    label: leadText(data.label, 'rule name', 80, true), enabled: data.enabled !== false, type, kind,
    territory: leadText(data.territory, 'territory', 120),
    tag: leadText(data.tag, 'tag', 35), minPrice, maxPrice,
    distribution: distribution(data.distribution, roster)
  };
}

export function setAvailability(workspace, data, roster) {
  if (!roster.members.some(member => member.id === data.agentId)) throw new HttpError(400, 'Choose an active agent.');
  const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  const days = data.days;
  if (days === undefined && data.start === undefined && data.end === undefined) {
    workspace.leadAvailability[data.agentId] = { enabled: data.enabled !== false };
    return;
  }
  if (!Array.isArray(days) || days.length > 7 || days.some(day => !weekdays.includes(day)) ||
      !validTime(data.start) || !validTime(data.end) || data.start >= data.end) {
    throw new HttpError(400, 'Choose available days and a work window that starts and ends on the same day.');
  }
  workspace.leadAvailability[data.agentId] = { enabled: data.enabled !== false, days: [...new Set(days)], start: data.start, end: data.end };
}

function isAvailable(workspace, id, now) {
  const availability = workspace.leadAvailability[id];
  if (!availability) return true;
  if (!availability.enabled) return false;
  if (!availability.days) return true;
  const { weekday, hour, minute } = Object.fromEntries(clock.formatToParts(now).map(({ type, value }) => [type, value]));
  const time = hour + ':' + minute;
  return availability.days.includes(weekday) && availability.start <= time && time < availability.end;
}

function teamMembers(roster, teamId) {
  const ids = roster.teams.find(row => row.id === teamId)?.memberIds ?? [];
  return roster.members.filter(row => ids.includes(row.id)).map(row => row.id);
}

export function matchingRule(source, lead) {
  return source.rules.find(row => row.enabled &&
    (!row.kind || row.kind === lead.kind) &&
    (!row.type || row.type === lead.type) &&
    (!row.territory || lead.territory.toLowerCase().includes(row.territory.toLowerCase())) &&
    (!row.tag || lead.tags.some(tag => tag.toLowerCase() === row.tag.toLowerCase())) &&
    (row.minPrice === null || (lead.price !== null && lead.price >= row.minPrice)) &&
    (row.maxPrice === null || (lead.price !== null && lead.price <= row.maxPrice)));
}

function offer(workspace, target, roster, now, cursorKey, advance) {
  const active = id => roster.members.some(row => row.id === id) && isAvailable(workspace, id, now);
  if (target.mode === 'agent' && active(target.agentId)) return { ownerId: target.agentId };
  if (target.mode === 'rotation') {
    const members = teamMembers(roster, target.teamId);
    const previous = members.indexOf(workspace.leadRotation[cursorKey]);
    const ordered = [...members.slice(previous + 1), ...members.slice(0, previous + 1)];
    const ownerId = ordered.find(active);
    if (ownerId) {
      if (advance) workspace.leadRotation[cursorKey] = ownerId;
      return { ownerId };
    }
  }
  if (target.mode === 'pool' && teamMembers(roster, target.teamId).some(active)) {
    return { pool: {
      teamId: target.teamId, claimUntil: new Date(now.valueOf() + target.minutes * 60_000).toISOString(),
      minutes: target.minutes, fallback: target.fallback
    } };
  }
  return {};
}

export function chooseRoute(workspace, source, lead, roster, now = new Date(), advance = false) {
  if (lead.reviewReason) return { reason: 'Needs review before assignment' };
  const rule = matchingRule(source, lead);
  if (rule) {
    const match = offer(workspace, rule.distribution, roster, now, source.id + ':' + rule.id, advance);
    if (match.ownerId || match.pool || rule.distribution.mode === 'queue') return { ...match, reason: 'Rule · ' + rule.label };
  }
  const result = offer(workspace, source.fallback, roster, now, source.id + ':fallback', advance);
  const fallbackReason = rule ? rule.label + ' had no available agent · ' : '';
  return { ...result, reason: fallbackReason + (result.ownerId || result.pool ? 'Source fallback' : 'Manager review queue') };
}

export function timeline(lead, action, reason, actorId, now) {
  lead.history.push({ action, reason, actorId: actorId || null, at: now.toISOString() });
}

export function applyRoute(lead, route, action, now, actorId) {
  lead.ownerId = route.ownerId ?? '';
  lead.pool = route.pool ?? null;
  lead.routingReason = route.reason;
  timeline(lead, action, route.reason, actorId, now);
}

export function reconcileRouting(workspace, roster, now = new Date()) {
  let changed = false;
  for (const lead of workspace.leads) {
    if (lead.deletedAt || lead.status === 'worked') continue;
    if (lead.pool && (Date.parse(lead.pool.claimUntil) <= now || !teamMembers(roster, lead.pool.teamId).length)) {
      const result = offer(workspace, lead.pool.fallback, roster, now, lead.sourceId + ':expired:' + lead.pool.teamId, true);
      applyRoute(lead, { ...result, reason: result.ownerId ? 'Claim window ended · fallback agent' : 'Claim window ended · manager review queue' }, 'fallback', now);
      changed = true;
    } else if (lead.ownerId && !roster.members.some(row => row.id === lead.ownerId)) {
      applyRoute(lead, { reason: 'Agent left the workspace · manager review queue' }, 'reassigned', now);
      changed = true;
    }
    if (!lead.escalatedAt && !lead.firstResponseAt && Date.parse(lead.responseDueAt) <= now) {
      lead.escalatedAt = now.toISOString();
      timeline(lead, 'overdue', 'First-response target passed', null, now);
      changed = true;
    }
  }
  return changed;
}

// An enquiry is held by its agent, whoever logged it and, while it waits in a pool, that pool's team.
export function canAccessLead(lead, actor) {
  return can(actor, 'lead.view', holdersOf.lead(lead, actor));
}

export function canSeeLead(lead, actor) {
  return !lead.deletedAt && canAccessLead(lead, actor);
}

// Deleting: the assigned agent, or whoever logged an unassigned enquiry outside a pool; managers within reach.
export function canRemoveLead(lead, actor) {
  const holder = lead.ownerId || (!lead.pool ? lead.createdBy : '');
  return can(actor, 'lead.delete', { members: [holder] });
}

export function changeLeadDeletion(lead, data, actor, now) {
  if (!canAccessLead(lead, actor)) throw new HttpError(404, 'Enquiry not found.');
  if (!canRemoveLead(lead, actor)) throw new HttpError(403, 'Only the assigned agent or an agency manager can delete this lead.');
  if (data.action === 'delete' && !lead.deletedAt) {
    lead.deletedAt = now.toISOString();
    timeline(lead, 'deleted', 'Lead moved to Deleted', actor.id, now);
  } else if (data.action === 'restore') {
    if (!lead.deletedAt || data.deletedAt !== lead.deletedAt) throw new HttpError(409, 'This lead changed. Reopen it and try again.');
    delete lead.deletedAt;
    timeline(lead, 'restored', 'Lead restored', actor.id, now);
  }
}

export function takeLeadAction(workspace, lead, data, actor, now) {
  if (lead.deletedAt) throw new HttpError(404, 'Enquiry not found.');
  if (!canSeeLead(lead, actor)) {
    if (data.action === 'claim' && lead.ownerId && lead.returnPool && teamMembers(actor, lead.returnPool.teamId).includes(actor.id)) {
      throw new HttpError(409, 'Another agent has already claimed this enquiry.');
    }
    throw new HttpError(404, 'Enquiry not found.');
  }
  if (!writes(actor)) throw new HttpError(403, 'Read-only members cannot change enquiries.');
  if (lead.status === 'worked') throw new HttpError(409, 'This enquiry has already been worked.');
  if (data.action === 'claim') {
    if (!lead.pool || lead.ownerId) throw new HttpError(409, 'This enquiry is no longer available to claim.');
    if (!teamMembers(actor, lead.pool.teamId).includes(actor.id) || !isAvailable(workspace, actor.id, now)) {
      throw new HttpError(403, 'Only available agents in this lead pool can claim the enquiry.');
    }
    lead.returnPool = { ...lead.pool };
    applyRoute(lead, { ownerId: actor.id, reason: 'Claimed from the team lead pool' }, 'claimed', now, actor.id);
  } else if (data.action === 'release') {
    if (lead.ownerId !== actor.id && !can(actor, 'lead.assign', { members: [lead.ownerId] })) throw new HttpError(403, 'Only the assigned agent can release this enquiry.');
    if (!lead.ownerId) throw new HttpError(409, 'This enquiry is already unassigned.');
    const previous = lead.returnPool;
    const pool = previous && teamMembers(actor, previous.teamId).length
      ? { ...previous, claimUntil: new Date(now.valueOf() + previous.minutes * 60_000).toISOString() } : null;
    applyRoute(lead, { pool, reason: pool ? 'Released to the team lead pool' : 'Released to the manager review queue' }, 'released', now, actor.id);
  } else if (data.action === 'assign') {
    const ownerId = data.ownerId ?? '';
    // Managers and team leaders hand enquiries round the people in their reach.
    if (!can(actor, 'lead.assign', holdersOf.lead(lead, actor)) || (ownerId && !can(actor, 'lead.assign', { members: [ownerId] }))) {
      throw new HttpError(403, 'Agency management access required.');
    }
    if (ownerId && !actor.members.some(row => row.id === ownerId)) throw new HttpError(400, 'Choose an active agent.');
    delete lead.returnPool;
    applyRoute(lead, { ownerId, reason: ownerId ? 'Assigned by a manager' : 'Moved to the manager review queue' }, 'reassigned', now, actor.id);
  } else if (data.action === 'worked') {
    if (!can(actor, 'lead.edit', { members: [lead.ownerId] })) throw new HttpError(403, 'Only the assigned agent can mark this enquiry worked.');
    lead.status = 'worked';
    // A contact logged before this was the first answer.
    if (!lead.firstResponseAt) {
      lead.firstResponseAt = now.toISOString();
      lead.firstResponseOwnerId = lead.ownerId || actor.id;
    }
    lead.pool = null;
    timeline(lead, 'worked', 'Marked worked by an agent', actor.id, now);
  } else throw new HttpError(400, 'Choose an enquiry action.');
}
