import { HttpError } from './listing-details.mjs';
import { localDay } from './overview.mjs';
import { canSeeLead } from './lead-routing.mjs';
import { canReadThread } from './inbox.mjs';
import { calendarVisible, canReadWork, requireManager } from './work.mjs';
import { controlWorkflow, manualRun, previewWorkflow, reviewWorkflowDraft, saveWorkflow, settleWorkflows, workflowRuns } from './workflows.mjs';

function alerts(state, actor) {
  const today = localDay();
  const own = id => id === actor.id || (!id && actor.manage);
  const summaries = [
    ...state.tasks.filter(row => !row.completedAt && row.due && row.due <= today && own(row.ownerId)).map(row => ({
      id: 'task:' + row.id + ':' + row.due, page: 'tasks', recordId: row.id, label: 'Task due', detail: row.title
    })),
    ...state.leads.filter(row => row.status === 'open' && own(row.ownerId) && canSeeLead(row, actor)).map(row => ({
      id: 'lead:' + row.id + ':' + (row.escalatedAt || row.ownerId), page: 'leads', recordId: row.id,
      label: row.escalatedAt ? 'Response overdue' : 'Open enquiry', detail: row.name || 'Enquiry'
    })),
    ...state.whatsappThreads.filter(row => row.handoff?.status === 'waiting' && canReadThread(row, actor)).map(row => ({
      id: 'inbox:' + row.id + ':' + row.handoff.messageId, page: 'inbox', recordId: row.id,
      label: 'Conversation needs review', detail: row.contact
    })),
    ...workflowRuns(state, actor, new URLSearchParams()).filter(row => row.status === 'failed' ||
      row.history.some(item => item.status === 'draft' && !item.review)).map(row => ({
      id: 'workflow:' + row.id + ':' + row.history.length, page: 'workflows', recordId: row.id,
      label: row.status === 'failed' ? 'Workflow needs attention' : 'Draft to review', detail: row.name
    }))
  ];
  const dismissed = new Set(state.workflowAlerts[actor.id] ?? []);
  return summaries.filter(row => !dismissed.has(row.id)).slice(0, 80);
}

function contactRecap(state, id, actor) {
  const contact = state.contacts.find(row => row.id === id && !row.archivedAt);
  if (!contact) throw new HttpError(404, 'Contact not found.');
  const visible = state.leads.filter(row => row.contactId === id && canSeeLead(row, actor));
  const threadIds = new Set(visible.map(row => row.whatsappThreadId));
  const threads = state.whatsappThreads.filter(row => row.brainAccess === 'approved' && canReadThread(row, actor) &&
    (row.inbox?.contactId === id || threadIds.has(row.id)));
  const records = [
    ...visible.map(row => ({ page: 'leads', id: row.id, label: row.source + ' · ' + (row.status === 'worked' ? 'Worked' : 'Open enquiry'), at: row.receivedAt })),
    ...threads.map(row => ({ page: 'inbox', id: row.id, label: 'WhatsApp · ' + (row.inbox?.closedAt ? 'Handled' : 'Open conversation'), at: row.messages.at(-1)?.at })),
    ...state.tasks.filter(row => row.contactId === id && canReadWork(row, actor) && !row.completedAt)
      .map(row => ({ page: 'tasks', id: row.id, label: 'Follow-up · ' + row.title, at: row.due })),
    ...state.calendar.filter(row => row.contactId === id && calendarVisible(state, row, actor))
      .map(row => ({ page: 'agenda', id: row.id, label: row.kind + ' · ' + row.status, at: row.date }))
  ].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, 12);
  const upcoming = state.tasks.filter(row => row.contactId === id && !row.completedAt && row.due && canReadWork(row, actor))
    .sort((a, b) => a.due.localeCompare(b.due))[0];
  const suggestion = upcoming ? { page: 'tasks', id: upcoming.id, label: 'Follow-up · ' + upcoming.title, at: upcoming.due } :
    records.find(row => row.page === 'leads' && row.label.endsWith('Open enquiry')) ?? null;
  return { contact: contact.name, records, suggestion };
}

export function createWorkflowHttp({ input, reply }) {
  return async function workflowHttp(request, response, pathname, query, { store, getActor, scopedUpdate, verifyScope }) {
    if (!['/api/workflows', '/api/workflow-runs', '/api/work-alerts', '/api/contact-recap'].includes(pathname)) return false;
    const initial = getActor();
    if (request.method === 'GET') {
      const state = store.snapshot();
      if (pathname === '/api/workflows') {
        requireManager(initial);
        reply(response, 200, { rows: state.workflows, members: initial.members });
      } else if (pathname === '/api/workflow-runs') reply(response, 200, { rows: workflowRuns(state, initial, query) });
      else if (pathname === '/api/contact-recap') reply(response, 200, contactRecap(state, query.get('contact'), initial));
      else reply(response, 200, { rows: alerts(state, initial) });
      return true;
    }
    if (request.method !== 'POST' || pathname === '/api/contact-recap') throw new HttpError(405, 'Method not allowed.');
    const data = await input(request);
    verifyScope();
    const draftReview = pathname === '/api/workflow-runs' && ['review-draft', 'dismiss-draft'].includes(data.action);
    if (pathname !== '/api/work-alerts' && !draftReview) requireManager(initial);
    if (pathname === '/api/workflows' && data.action === 'preview') {
      reply(response, 200, previewWorkflow(store.snapshot(), data, getActor()));
      return true;
    }
    const now = new Date();
    let result = { saved: true };
    await scopedUpdate(state => {
      const actor = getActor();
      if (pathname === '/api/work-alerts') {
        const row = alerts(state, actor).find(row => row.id === data.id);
        if (!row) return false;
        state.workflowAlerts[actor.id] = [...(state.workflowAlerts[actor.id] ?? []), row.id].slice(-400);
      } else if (pathname === '/api/workflow-runs') {
        if (draftReview) reviewWorkflowDraft(state, data, actor, now);
        else {
          if (data.action === 'start') result = { id: manualRun(state, data, actor, now).id };
          else controlWorkflow(state, data.id, data.action, now);
          settleWorkflows(state, actor, now);
        }
      } else if (data.action === 'pause' || data.action === 'resume') {
        const rule = state.workflows.find(row => row.id === data.id && row.published);
        if (!rule) throw new HttpError(404, 'Workflow not found.');
        rule.paused = data.action === 'pause';
        rule.revision++;
      } else if (data.action === 'save' || data.action === 'publish') {
        result = { id: saveWorkflow(state, data, actor, now).id };
      } else throw new HttpError(400, 'Choose a workflow action.');
    });
    reply(response, 200, result);
    return true;
  };
}
