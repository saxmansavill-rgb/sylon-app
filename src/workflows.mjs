import { randomUUID } from 'node:crypto';
import { HttpError } from './listing-details.mjs';
import { localDay } from './overview.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { canReadThread } from './inbox.mjs';
import { contactStages } from './contacts.mjs';
import { canReadWork, canSendToContact, clean, saveTask } from './work.mjs';
import { contactFlags, draftBlock } from './feature-registry.mjs';
import { actorFor, can, fullAccess, holdersOf, scopeOf, writes } from './permissions.mjs';

export const triggers = ['manual', 'lead-arrived', 'property-activity', 'contact-updated', 'appointment-completed', 'daily'];
export const stepKinds = ['task', 'note', 'assign', 'draft'];
const openStates = ['pending', 'paused', 'failed'];
const retainedRuns = 2000;
const retryWindow = 7 * 86400000;
const maxRules = 30;
const maxDelay = 60 * 24 * 30;

export function initWorkflows(state) {
  state.workflows ??= [];
  state.workflowRuns ??= [];
  state.workflowAlerts ??= {};
  state.workflowEvents ??= [];
  state.documentAudit ??= [];
}

export function addWorkflowEvent(state, event) {
  if (!state.workflows?.some(rule => rule.published?.config.trigger === event.trigger)) return;
  state.workflowEvents.push({ ...event, id: randomUUID() });
}

function bounded(value, max, label) {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new HttpError(400, 'Choose a valid ' + label + '.');
  return value;
}

export function ruleConfig(data) {
  if (!data || typeof data !== 'object' || !triggers.includes(data.trigger)) throw new HttpError(400, 'Choose a workflow trigger.');
  const conditions = {
    source: clean(data.conditions?.source, 'source', 100), tag: clean(data.conditions?.tag, 'tag', 35),
    stage: clean(data.conditions?.stage, 'stage', 40)
  };
  if (conditions.stage && !contactStages.includes(conditions.stage)) throw new HttpError(400, 'Choose a contact stage.');
  if (!Array.isArray(data.steps) || !data.steps.length || data.steps.length > 8) throw new HttpError(400, 'Add 1 to 8 steps.');
  const steps = data.steps.map(step => {
    if (!stepKinds.includes(step?.kind)) throw new HttpError(400, 'Choose an available step.');
    return {
      kind: step.kind, delay: bounded(step.delay ?? 0, maxDelay, 'delay in minutes'),
      text: step.kind === 'assign' ? '' : clean(step.text, 'step text', step.kind === 'task' ? 120 : 1200, true),
      target: step.kind === 'assign' ? clean(step.target, 'an agent', 80, true) : '',
      channel: step.kind === 'draft' ? (step.channel === 'Email' ? 'Email' : 'WhatsApp') : ''
    };
  });
  return { name: clean(data.name, 'a workflow name', 80, true), trigger: data.trigger, conditions, steps, stopOnReply: data.stopOnReply !== false };
}

function targetFor(state, refs) {
  const lead = refs.leadId ? state.leads.find(row => row.id === refs.leadId) : null;
  if (refs.leadId && (!lead || lead.deletedAt)) return null;
  const contact = state.contacts.find(row => row.id === (lead?.contactId || refs.contactId) && !row.archivedAt);
  if (!contact) return null;
  const thread = state.whatsappThreads.find(row => !row.excluded &&
    (lead ? row.id === lead.whatsappThreadId || row.inbox?.leadId === lead.id : row.inbox?.contactId === contact.id));
  return { lead, contact, thread, listing: state.listings.find(row => row.id === (lead?.listingId || thread?.listingId)) };
}

function matchCondition(config, target) {
  if (!target) return 'Contact details need review';
  const { contact, lead } = target;
  const { source, tag, stage } = config.conditions;
  if (source && (lead?.source || contact.source || '').toLowerCase() !== source.toLowerCase()) return 'Source does not match';
  if (tag && !contact.tags.some(value => value.toLowerCase() === tag.toLowerCase())) return 'Tag does not match';
  if (stage && contact.stage !== stage) return 'Contact stage does not match';
  return '';
}

// `immediate`: this step answers an enquiry that has just come in, with no delay before it.
function stepReason(state, step, target, roster, immediate) {
  if (step.kind === 'assign' && (!target.lead || !roster.members.some(row => row.id === step.target))) return 'An active agent and an open lead are required';
  if (step.kind === 'draft') {
    const block = draftBlock(state, { contactId: target.contact.id, leadId: target.lead?.id ?? '', channel: step.channel, immediate });
    if (block) return block;
    if (target.contact.blockedChannels.includes(step.channel) || (step.channel === 'WhatsApp' && target.thread && !canSendToContact(state, target.thread))) return 'Contact has opted out on this channel';
    if (step.channel === 'WhatsApp' && (!target.thread || target.thread.paused || target.thread.inbox?.closedAt ||
      target.thread.brainAccess !== 'approved' || target.thread.handoff)) return 'An approved, active WhatsApp thread is required';
    if (step.channel === 'Email' && !target.contact.emails.length) return 'Contact has no email address';
    if (step.text.includes('{{listing}}') && !target.listing) return 'Linked listing is missing';
  }
  return '';
}

export function previewWorkflow(state, data, roster) {
  const config = ruleConfig(data.config);
  const target = targetFor(state, data);
  const skip = matchCondition(config, target);
  let elapsed = 0;
  return { condition: skip || 'Matches', steps: config.steps.map(step => {
    elapsed += step.delay;
    const reason = skip || stepReason(state, step, target, roster, config.trigger === 'lead-arrived' && !elapsed);
    return { kind: step.kind, afterMinutes: elapsed, status: reason ? 'skipped' : 'ready', reason };
  }) };
}

export function saveWorkflow(state, data, actor, now) {
  const config = ruleConfig(data.config);
  let rule = data.id ? state.workflows.find(row => row.id === data.id) : null;
  if (data.id && !rule) throw new HttpError(404, 'Workflow not found.');
  if (rule && data.revision !== rule.revision) throw new HttpError(409, 'Workflow changed. Reload it before saving.');
  if (config.steps.some(step => step.kind === 'assign' && !actor.members.some(member => member.id === step.target))) {
    throw new HttpError(400, 'Choose an active agent for each assignment step.');
  }
  if (!rule) {
    if (state.workflows.length >= maxRules) throw new HttpError(409, 'This workspace has reached its workflow limit.');
    rule = { id: randomUUID(), revision: 0, published: null, paused: false };
    state.workflows.push(rule);
  }
  rule.draft = config;
  rule.revision++;
  if (data.action === 'publish') {
    rule.published = { config, version: (rule.published?.version ?? 0) + 1, at: now.toISOString() };
    rule.paused = false;
  }
  return rule;
}

// A run is seen by those who see workflows agency-wide, and by others within reach of its owner, enquiry or contact.
function readableRun(state, run, actor) {
  if (scopeOf(actor, 'workflow.view') === 'agency') return true;
  const target = targetFor(state, run);
  if (!target) return false;
  if (target.lead && !canSeeLead(target.lead, actor)) return false;
  return can(actor, 'workflow.view', { members: [run.ownerId, target.lead?.ownerId, target.contact.ownerId] });
}

export function workflowRuns(state, actor, query, { all = false } = {}) {
  const rows = state.workflowRuns.filter(run => (!query.get('id') || run.id === query.get('id')) && (!query.get('contact') || run.contactId === query.get('contact')) &&
    (!query.get('lead') || run.leadId === query.get('lead')) && readableRun(state, run, actor));
  return (all ? rows : rows.slice(-100)).slice().reverse().map(run => {
      const { config, receipt, ...view } = run;
      const target = targetFor(state, run);
      const contact = target?.contact;
      const visible = history => history.channel !== 'WhatsApp' || state.whatsappThreads.some(thread => thread.id === history.threadId && thread.brainAccess === 'approved' && canReadThread(thread, actor));
      const history = run.history.filter(visible).map(item => ({
        ...item, taskId: item.taskId && state.tasks.some(row => row.id === item.taskId && canReadWork(row, actor)) ? item.taskId : ''
      }));
      const flags = contact ? contactFlags(state, contact.id) : [];
      return { ...view, contactName: contact?.name ?? 'Contact unavailable', history, ...(flags.length ? { contactFlags: flags } : {}),
        threadId: target?.thread && canReadThread(target.thread, actor) ? target.thread.id : '' };
    });
}

function addRun(state, rule, refs, now, receipt, ownerId) {
  if (state.workflowRuns.some(row => row.receipt === receipt)) return null;
  const config = rule.published.config;
  const target = targetFor(state, refs);
  const reason = matchCondition(config, target);
  const run = {
    id: randomUUID(), workflowId: rule.id, version: rule.published.version, name: config.name, config, receipt,
    contactId: target?.contact.id ?? refs.contactId ?? '', leadId: refs.leadId ?? '', threadId: target?.thread?.id ?? '', ownerId: ownerId || target?.lead?.ownerId || target?.contact.ownerId || '',
    startedAt: now.toISOString(), replySince: refs.at ?? target?.lead?.receivedAt ?? now.toISOString(),
    status: reason ? 'skipped' : 'pending', index: 0,
    dueAt: new Date(now.valueOf() + config.steps[0].delay * 60000).toISOString(),
    history: reason ? [{ status: 'skipped', at: now.toISOString(), reason }] : []
  };
  state.workflowRuns.push(run);
  return run;
}

export function manualRun(state, data, actor, now) {
  const rule = state.workflows.find(row => row.id === data.id && row.published && !row.paused);
  if (!rule) throw new HttpError(404, 'Choose an active published workflow.');
  if (!/^[\w-]{16,90}$/.test(data.requestId ?? '')) throw new HttpError(400, 'Choose a valid start identifier.');
  const receipt = rule.id + ':manual:' + data.requestId;
  const existing = state.workflowRuns.find(row => row.receipt === receipt);
  if (existing) {
    if (existing.leadId !== (data.leadId ?? '') || (data.contactId && existing.contactId !== data.contactId)) {
      throw new HttpError(409, 'This start identifier was already used.');
    }
    return existing;
  }
  const target = targetFor(state, data);
  if (!target) throw new HttpError(400, 'Choose a lead with a contact or an active contact.');
  const run = addRun(state, rule, { ...data, at: now.toISOString() }, now, receipt, actor.id);
  return run;
}

export function reviewWorkflowDraft(state, data, actor, now) {
  if (!writes(actor)) throw new HttpError(403, 'Read-only members cannot review drafts.');
  const run = state.workflowRuns.find(row => row.id === data.id);
  if (!run || !readableRun(state, run, actor)) throw new HttpError(404, 'Workflow run not found.');
  const item = run.history.find(row => row.id === data.draftId && row.status === 'draft');
  if (!item) throw new HttpError(404, 'Draft not found.');
  if (item.review) throw new HttpError(409, 'This draft was already reviewed.');
  const target = targetFor(state, run);
  if (!target) throw new HttpError(409, 'The contact is no longer available.');
  const thread = item.threadId && state.whatsappThreads.find(row => row.id === item.threadId);
  if (item.channel === 'WhatsApp' && (!thread || thread.brainAccess !== 'approved' || !canReadThread(thread, actor))) {
    throw new HttpError(404, 'Draft not found.');
  }
  if (data.action === 'review-draft') {
    if (target.contact.blockedChannels.includes(item.channel) || (thread && !canSendToContact(state, thread))) {
      throw new HttpError(409, 'The contact has opted out on this channel.');
    }
    item.text = clean(data.text, 'draft text', 1800, true);
  } else delete item.text;
  item.review = data.action === 'review-draft' ? 'saved' : 'dismissed';
  item.reviewedAt = now.toISOString();
  item.reviewedBy = actor.id;
}

export function controlWorkflow(state, id, action, now) {
  const run = state.workflowRuns.find(row => row.id === id);
  if (!run) throw new HttpError(404, 'Workflow run not found.');
  if (action === 'stop' && openStates.includes(run.status)) run.status = 'stopped';
  else if (action === 'pause' && run.status === 'pending') run.status = 'paused';
  else if ((action === 'resume' && run.status === 'paused') || (action === 'retry' && run.status === 'failed')) run.status = 'pending';
  else throw new HttpError(409, 'This action is unavailable for the current run.');
  run.history.push({ status: run.status, reason: 'Changed by a manager', at: now.toISOString() });
}

function nextStep(run, now) {
  run.index++;
  const next = run.config.steps[run.index];
  if (next) run.dueAt = new Date(now.valueOf() + next.delay * 60000).toISOString();
  else run.status = 'completed';
}

function runStep(state, run, target, roster, now) {
  const step = run.config.steps[run.index];
  const at = now.toISOString();
  // Started by hand, or with any wait so far, it is no longer the answer to a new enquiry.
  const immediate = run.config.trigger === 'lead-arrived' && !run.receipt.includes(':manual:') &&
    run.config.steps.slice(0, run.index + 1).every(row => !row.delay);
  const reason = stepReason(state, step, target, roster, immediate);
  // A published workflow acts for the agency, as the person who owns the run.
  const actor = fullAccess(actorFor({ ...roster, agency: true, id: run.ownerId || 'workflow' }));
  if (reason) run.history.push({ kind: step.kind, status: 'skipped', reason, at });
  else if (step.kind === 'task') {
    const active = roster.members.some(row => row.id === run.ownerId) ? run.ownerId : (roster.members.find(row => ['principal', 'owner'].includes(row.role))?.id ?? '');
    const task = saveTask(state, { title: step.text, contactId: target.contact.id, leadId: target.lead?.id,
      due: localDay(now), kind: 'Follow-up', ownerId: active }, actor, null, now);
    run.history.push({ kind: step.kind, status: 'done', taskId: task.id, at });
  } else if (step.kind === 'assign') {
    if (target.lead.status !== 'open') run.history.push({ kind: step.kind, status: 'skipped', reason: 'Enquiry is already worked', at });
    else {
      const { lead } = target;
      lead.ownerId = step.target;
      lead.pool = null;
      delete lead.returnPool;
      lead.routingReason = 'Assigned by workflow · ' + run.name;
      lead.history.push({ action: 'reassigned', reason: lead.routingReason, actorId: null, at });
      run.ownerId = step.target;
      run.history.push({ kind: step.kind, status: 'done', at });
    }
  } else if (step.kind === 'note') {
    run.history.push({ kind: step.kind, status: 'done', text: step.text, at });
  } else {
    const values = { contact: target.contact.name, listing: target.listing?.title, agent: roster.members.find(row => row.id === run.ownerId)?.name || 'Sylon team' };
    const text = step.text.replace(/\{\{(contact|listing|agent)\}\}/g, (_, key) => values[key]);
    run.history.push({ id: randomUUID(), kind: step.kind, status: 'draft', channel: step.channel, threadId: step.channel === 'WhatsApp' ? target.thread.id : '', text, at });
  }
  nextStep(run, now);
}

export function settleWorkflows(state, roster, now = new Date()) {
  let changed = false;
  const events = state.workflowEvents.splice(0);
  if (events.length) changed = true;
  for (const rule of state.workflows) {
    if (!rule.published || rule.paused) continue;
    const { config, at, version } = rule.published;
    if (config.trigger === 'daily') {
      const day = localDay(now);
      for (const contact of state.contacts) {
        if (contact.archivedAt || matchCondition(config, { contact })) continue;
        if (addRun(state, rule, { contactId: contact.id }, now, rule.id + ':day:' + day + ':' + contact.id, contact.ownerId)) changed = true;
      }
    } else {
      for (const event of events) {
        if (event.trigger !== config.trigger || event.at < at) continue;
        if (addRun(state, rule, event, now, rule.id + ':event:' + version + ':' + event.id, event.ownerId)) changed = true;
      }
    }
  }
  for (const run of state.workflowRuns) {
    const rule = state.workflows.find(row => row.id === run.workflowId);
    if (run.status !== 'pending' || rule?.paused) continue;
    const target = targetFor(state, run);
    const sourceThread = run.threadId && state.whatsappThreads.find(row => row.id === run.threadId && !row.excluded);
    const replySince = run.replySince ?? run.startedAt;
    const emailReply = run.config.stopOnReply && (target?.lead?.lastEmailReplyAt ?? '') >= replySince;
    if (!emailReply && run.dueAt > now.toISOString()) continue;
    const reason = !target || (run.threadId && !sourceThread) ? 'Contact or enquiry is unavailable' :
      target.lead?.status === 'worked' ? 'Enquiry is already worked' :
        run.config.stopOnReply && (emailReply ||
          (sourceThread || target.thread)?.messages.some(row => row.direction === 'incoming' && row.at > replySince))
          ? 'The contact replied' : '';
    if (reason) {
      run.status = 'stopped';
      if (emailReply) {
        for (const item of run.history) {
          if (item.status === 'draft' && item.channel === 'Email' && !item.review) item.review = 'superseded';
        }
      }
      run.history.push({ status: 'stopped', reason, at: now.toISOString() });
    } else {
      try { runStep(state, run, target, roster, now); }
      catch (error) {
        if (!(error instanceof HttpError)) throw error;
        run.status = 'failed';
        run.history.push({ status: 'failed', reason: error.message, at: now.toISOString() });
      }
    }
    changed = true;
  }
  if (state.workflowRuns.length > retainedRuns) {
    let remove = state.workflowRuns.length - retainedRuns;
    state.workflowRuns = state.workflowRuns.filter(run => {
      if (remove <= 0 || openStates.includes(run.status) ||
        run.history.some(item => item.status === 'draft' && !item.review) ||
        Date.parse(run.history.at(-1)?.at ?? run.startedAt) > now.valueOf() - retryWindow) return true;
      remove--;
      changed = true;
      return false;
    });
  }
  return changed;
}
