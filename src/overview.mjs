import { randomUUID } from 'node:crypto';

export function localDay(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function overviewData(workspace, today = localDay()) {
  const followUps = workspace.conversations
    .filter(row => validDate(row.followUp))
    .map(row => ({
      conversationId: row.id,
      contact: row.contact,
      nextAction: row.nextAction || 'Follow up with this contact',
      dueDate: row.followUp,
      priority: row.followUp < today ? 'overdue' : row.followUp === today ? 'today' : 'later'
    }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.conversationId.localeCompare(b.conversationId));
  return { today, followUps, activity: (workspace.activity ?? []).slice(-50).reverse() };
}

export function recordPreparedDraft(workspace, { source, recordId, contact, demo = false }) {
  const event = { id: randomUUID(), type: 'draft_prepared', source, recordId, contact, demo, createdAt: new Date().toISOString() };
  (workspace.activity ??= []).push(event);
  return event;
}
