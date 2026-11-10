import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function dateIn(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function demoWorkspace() {
  const now = new Date().toISOString();
  return {
    listings: [
      { id: 'demo-1', title: '18 Kloof Street', area: 'Gardens, Cape Town', price: 3450000, status: 'Active' },
      { id: 'demo-2', title: '6 Acacia Lane', area: 'Parkhurst, Johannesburg', price: 2890000, status: 'Under offer' },
      { id: 'demo-3', title: '42 Ocean View Drive', area: 'Sea Point, Cape Town', price: 5950000, status: 'Draft' }
    ],
    tasks: [
      { id: 'demo-task-1', title: 'Review the Offer to Purchase', kind: 'OTP', listingId: 'demo-2', contact: 'Noah Dlamini', reason: 'The offer needs your review before the signing deadline.', dueDate: dateIn(-1), documentUrl: '', status: 'pending', completedAt: null },
      { id: 'demo-task-2', title: 'Review the lease before sending', kind: 'Lease', listingId: 'demo-1', contact: 'Amara Jacobs', reason: 'Check the terms and arrange signing with the tenant.', dueDate: dateIn(0), documentUrl: '', status: 'pending', completedAt: null },
      { id: 'demo-task-3', title: 'Approve the listing documents', kind: 'Approval', listingId: 'demo-3', contact: 'Mia Petersen', reason: 'Confirm the details before the property goes live.', dueDate: dateIn(2), documentUrl: '', status: 'pending', completedAt: null }
    ],
    conversations: [
      { id: 'demo-a', contact: 'Amara Jacobs', channel: 'WhatsApp', listingId: 'demo-1', notes: 'Asked for a Saturday viewing and whether the property has secure parking.', nextAction: 'Confirm viewing and check parking', followUp: dateIn(0), updatedAt: now },
      { id: 'demo-b', contact: 'Noah Dlamini', channel: 'Email', listingId: 'demo-2', notes: 'Requested an update on the offer and transfer timeline.', nextAction: 'Send an offer update', followUp: dateIn(2), updatedAt: now },
      { id: 'demo-c', contact: 'Mia Petersen', channel: 'Phone', listingId: 'demo-3', notes: 'Interested in the property once the listing is ready.', nextAction: '', followUp: '', updatedAt: now }
    ]
  };
}

export async function openStore(directory) {
  const file = join(directory, 'workspace.json');
  const temporary = join(directory, 'workspace.tmp');
  await mkdir(directory, { recursive: true });

  async function save(data) {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, file);
  }

  let state;
  try {
    state = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = demoWorkspace();
    await save(state);
  }
  state.tasks ??= [];
  let pending = Promise.resolve();

  return {
    snapshot: () => structuredClone(state),
    update(change) {
      const write = pending.then(async () => {
        const next = structuredClone(state);
        if (await change(next) === false) return structuredClone(state);
        await save(next);
        state = next;
        return structuredClone(next);
      });
      pending = write.catch(() => {});
      return write;
    }
  };
}
