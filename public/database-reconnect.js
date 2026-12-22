import { restartSession } from './accounts.js';
import { loadStyle } from './onboarding.js';

const byId = id => document.getElementById(id);
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const button = (text, primary = false) => {
  const element = make('button', text, 'sylon-btn button ' + (primary ? 'primary' : 'secondary'));
  element.type = 'button';
  return element;
};
let showing = false;

// Replaces the workspace when the agency's database cannot be used. The owner gets one field for a new password.
export async function showDatabaseUnavailable(api, session) {
  if (showing) return;
  showing = true;
  let health;
  try { health = await api('onboarding/database'); } catch { showing = false; return; }
  if (!health.unavailable) { showing = false; return; }
  loadStyle();
  for (const id of ['main', 'workspace-sidebar', 'workspace-skip']) byId(id).hidden = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const gate = byId('account-gate'), card = gate.querySelector('.account-card'), title = byId('account-title'), alert = byId('account-error');
  gate.hidden = false; gate.setAttribute('role', 'main');
  byId('account-form').hidden = true; byId('setup-form').hidden = true;
  const feedback = message => { alert.textContent = message; alert.hidden = !message; };
  feedback('');
  title.textContent = 'Database unavailable.';
  byId('account-note').textContent = health.canFix ? 'Sylon cannot reach your agency’s database. Your records are still in it.'
    : 'Your agency’s database is unavailable. The agency owner needs to reconnect it.';
  const host = make('section', undefined, 'onboarding'); card.append(host);
  if (health.canFix) {
    host.append(make('p', health.error, 'database-problem'),
      make('p', 'A free Supabase project pauses after a quiet week. If yours is paused, choose Resume project in Supabase, wait a few minutes, then Try again here.'),
      make('p', 'If you reset the database password in Supabase, enter the new one here.'));
    const form = document.createElement('form');
    const label = make('label', 'New database password', 'field'), input = document.createElement('input');
    input.type = 'password'; input.name = 'databasePassword'; input.required = true; input.maxLength = 1024; input.autocomplete = 'off';
    label.append(input);
    const save = button('Save new password', true); save.type = 'submit';
    form.append(label, save); host.append(form);
    form.addEventListener('submit', async event => {
      event.preventDefault(); feedback('');
      const done = SylonUI.beginButton(save); if (!done) return;
      try {
        await api('onboarding/database', { method: 'POST', data: { databasePassword: input.value } });
        form.reset(); await done('Reconnected.'); restartSession({ notifyTabs: true });
      } catch (error) { done(); feedback(error.message); }
    });
  }
  if (health.canFix) {
    const close = button('Close this agency instead');
    close.addEventListener('click', () => import('./leaving-ui.js').then(ui => ui.openCloseAgency(api, session, { unavailable: true }))
      .catch(error => feedback(error.message)));
    host.append(close);
  }
  const again = button('Try again');
  again.addEventListener('click', () => restartSession());
  host.append(again);
  for (const other of (session.workspaces ?? []).filter(row => row.id !== session.account.workspaceId)) {
    const open = button('Open ' + other.name);
    open.addEventListener('click', () => api('session/workspace', { method: 'POST', data: { id: other.id } })
      .then(() => restartSession({ notifyTabs: true }), error => feedback(error.message)));
    host.append(open);
  }
  const signOut = button('Sign out');
  signOut.addEventListener('click', () => api('session/sign-out', { method: 'POST', data: {} })
    .then(() => restartSession({ notifyTabs: true }), error => feedback(error.message)));
  host.append(signOut);
  title.focus();
}
