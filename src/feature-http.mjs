// Features' own routes (/api/features/<name>/...), the Reminders list and contact flags.
import { HttpError } from './listing-details.mjs';
import { csvRows } from './history.mjs';
import { localDay } from './overview.mjs';
import { canSeeRecord, contactFlags, dismissReminder, featureNamed, findRecord, hasReminders, remindersFor } from './feature-registry.mjs';
import { writes } from './permissions.mjs';

export function createFeatureHttp({ input, reply }) {
  return async function featureHttp(request, response, pathname, query, { store, documentDirectory, getActor, scopedUpdate, verifyScope }) {
    if (pathname === '/api/reminders') {
      if (request.method === 'GET') {
        const today = localDay();
        reply(response, 200, { enabled: hasReminders(), today, rows: remindersFor(store.snapshot(), getActor(), today).map(({ leadDays, ...row }) => row) });
        return true;
      }
      // Dismissing only hides a row from this person's own list, so read-only members may do it too.
      if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      const data = await input(request);
      await scopedUpdate(state => {
        if (!dismissReminder(state, getActor(), data)) throw new HttpError(400, 'Choose a reminder and 1 to 365 days.');
      });
      reply(response, 200, { saved: true });
      return true;
    }
    if (pathname === '/api/contact-flags') {
      if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      const state = store.snapshot();
      const actor = getActor();
      const ids = (query.get('ids') ?? '').split(',').filter(Boolean).slice(0, 100);
      reply(response, 200, { flags: Object.fromEntries(ids.filter(id => canSeeRecord(actor, findRecord(state, actor, 'contact', id)))
        .map(id => [id, contactFlags(state, id)])) });
      return true;
    }
    const route = pathname.match(/^\/api\/features\/([a-z-]+)(\/.*)?$/);
    if (!route) return false;
    const feature = featureNamed(route[1]);
    if (!feature?.http) throw new HttpError(404, 'That page could not be found.');
    // Read-only members change nothing (F6), whatever a feature's own checks say.
    if (request.method !== 'GET' && !writes(getActor())) throw new HttpError(403, 'Read-only members cannot make changes.');
    await feature.http({
      method: request.method,
      parts: (route[2] ?? '').split('/').filter(Boolean),
      query,
      actor: getActor(),
      request,
      response,
      documentDirectory,
      snapshot: () => { verifyScope(); return store.snapshot(); },
      update: change => scopedUpdate(state => change(state, getActor())),
      input: limit => input(request, limit),
      reply: (data, status = 200) => reply(response, status, data),
      csv(filename, rows) {
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + filename.replace(/[^\w.-]/g, '-') + '"' });
        response.end(csvRows(rows));
      }
    });
    if (!response.writableEnded) throw new HttpError(404, 'That page could not be found.');
    return true;
  };
}
