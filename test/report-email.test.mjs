import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/store.mjs';
import { report, reportCsv } from '../src/work-insights.mjs';
import { actorFor } from '../src/permissions.mjs';

test('two-way enquiry cohorts include recorded email replies after human contact and retain access and source filters', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sylon-report-email-'));
  try {
    const store = await openStore(directory, { demo: false });
    const receivedAt = '2026-11-11T09:00:00+02:00';
    const firstResponseAt = '2026-11-11T09:10:00+02:00';
    const emailReply = '2026-11-12T10:00:00+02:00';
    await store.update(state => {
      const lead = (id, extra = {}) => ({ id, name: id, kind: 'enquiry', ownerId: 'agent', source: 'Forwarded email',
        receivedAt, firstResponseAt, firstResponseOwnerId: 'original-agent', lastEmailReplyAt: emailReply, ...extra });
      state.leads.push(lead('email'), lead('mixed'), lead('before', { lastEmailReplyAt: receivedAt }),
        lead('equal', { lastEmailReplyAt: firstResponseAt }), lead('invalid', { lastEmailReplyAt: 'invalid' }),
        lead('no-human', { firstResponseAt: '' }), lead('hidden', { ownerId: 'other' }),
        lead('deleted', { deletedAt: emailReply }), lead('other-source', { source: 'Agency website' }));
      state.whatsappThreads.push({ id: 'mixed-thread', inbox: { leadId: 'mixed' }, messages: [
        { direction: 'incoming', at: '2026-11-11T09:15:00+02:00' }
      ] });
    });
    const state = store.snapshot();
    const actor = actorFor({ id: 'agent', role: 'agent', agency: true, members: [{ id: 'agent', role: 'agent' }] });
    const query = new URLSearchParams({ from: '2026-11-11', to: '2026-11-11', source: 'Forwarded email' });
    const result = report(state, actor, query, '2026-11-12');
    assert.equal(result.totals.twoWay, 2, 'email replies follow the same enquiry-cohort semantics as WhatsApp');
    assert.equal(result.leads.find(row => row.id === 'email').reply, emailReply);
    assert.equal(result.leads.find(row => row.id === 'email').responseOwnerId, 'original-agent');
    assert.equal(result.leads.find(row => row.id === 'mixed').reply, '2026-11-11T09:15:00+02:00', 'earliest valid reply is exported');
    assert.ok(!result.leads.some(row => ['hidden', 'deleted', 'other-source'].includes(row.id)));
    for (const id of ['before', 'equal', 'invalid', 'no-human']) assert.equal(result.leads.find(row => row.id === id).reply, '');
    assert.ok(reportCsv(result).includes('"' + emailReply + '"'));
    assert.equal(report(state, actor, new URLSearchParams({ from: '2026-11-12', to: '2026-11-12' }), '2026-11-12').totals.twoWay, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
