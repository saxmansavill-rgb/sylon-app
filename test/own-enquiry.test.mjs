// Who an enquiry typed in by hand belongs to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { captureLead, findSource, normalizeLeads } from '../src/leads.mjs';
import { normalizeContacts } from '../src/contacts.mjs';
import { actorFor } from '../src/permissions.mjs';

const members = [{ id: 'boss', name: 'Boss', role: 'principal' }, { id: 'thandi', name: 'Thandi', role: 'agent' }];
const as = (id, agency = true) => agency ? actorFor({ id, role: members.find(row => row.id === id).role, agency, members }) : { ...actorFor(), id: '' };
const enquiry = externalId => ({ externalId, name: 'Fictional Buyer', phone: '082 555 0101', type: 'Buyer', kind: 'enquiry', consent: true });

function capture(actor) {
  const workspace = { listings: [], conversations: [], calendar: [], whatsappThreads: [], contacts: [], tasks: [], deals: [] };
  normalizeContacts(workspace); normalizeLeads(workspace);
  captureLead(workspace, findSource(workspace, 'manual'), enquiry('own-enquiry-1'), { actor, roster: actor });
  return workspace;
}

test('an agent keeps the enquiry they log, a manager’s goes to review, and one person working alone has no owner to set', () => {
  const own = capture(as('thandi'));
  assert.equal(own.leads[0].ownerId, 'thandi');
  assert.equal(own.leads[0].routingReason, 'Logged by the agent');
  assert.equal(own.contacts[0].ownerId, 'thandi');
  assert.equal(capture(as('boss')).leads[0].ownerId, '');
  assert.equal(capture(as('local', false)).leads[0].ownerId, '');
});
