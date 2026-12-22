// Taking records away and leaving: download records, close an agency, delete an account and the page for someone who
// is in no team (docs/leaving.md). The server checks every one of these again.
import { button, element } from './record-sections.js';
import { restartSession } from './accounts.js';
import { loadStyle } from './onboarding.js';

const closedKey = 'sylon-closed';
const deletedKey = 'sylon-deleted';
const byId = id => document.getElementById(id);
const note = (text, className = 'form-note') => element('p', className, text);
const row = (className, ...children) => { const node = element('div', className); node.append(...children); return node; };
const quiet = (text, action) => { const node = button(text, action); node.classList.add('leaving-danger'); return node; };
const remember = (key, value) => { try { sessionStorage.setItem(key, value); } catch {} };
function recall(key) {
  try { const value = sessionStorage.getItem(key); sessionStorage.removeItem(key); return value; } catch { return null; }
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The buttons that take a copy of the records, for whoever may.
function downloads(api, session, status) {
  const offer = (label, path, filename, permission) => {
    if (!SylonUI.can(session, permission)) return null;
    const control = button(label, async () => {
      const done = SylonUI.beginButton(control);
      if (!done) return;
      status.textContent = '';
      try {
        save(await api(path, { download: true }), filename());
        status.textContent = 'Saved to your downloads.';
      } catch (error) { status.textContent = error.message; }
      finally { done(); }
    });
    return control;
  };
  return [offer('Download records', 'export', () => 'sylon-records-' + new Date().toISOString().slice(0, 10) + '.json', 'workspace.export'),
    offer('Download contacts (CSV)', 'people.csv', () => 'sylon-contacts.csv', 'contact.export')].filter(Boolean);
}

export function windowFor(heading) {
  for (const open of document.querySelectorAll('dialog[open]')) open.close();
  const dialog = element('dialog', 'leaving-dialog');
  dialog.setAttribute('aria-labelledby', 'leaving-title');
  const title = element('h2', '', heading);
  title.id = 'leaving-title';
  title.tabIndex = -1;
  const close = button('×', () => dialog.close());
  close.className = 'sylon-btn button close';
  close.setAttribute('aria-label', 'Close');
  const body = element('form', 'crm-form');
  body.noValidate = true;
  dialog.append(row('editor-header', title, close), body);
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  return { dialog, body, title };
}

// Asks for proof that it is still the account holder: the password, or for Google accounts a recent sign-in.
// `send(password)` runs once the form is submitted; a refusal is shown and nothing has changed.
export function confirmation(api, view, facts, { label, extra = [], send }) {
  const problem = note('', 'notice error');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  let password;
  const proof = [];
  if (facts.passwordRequired) {
    const wrap = element('label', 'field', 'Your password');
    password = element('input');
    password.type = 'password';
    password.autocomplete = 'current-password';
    password.maxLength = 256;
    wrap.append(password);
    proof.push(wrap);
  } else {
    proof.push(note('You sign in with Google, so there is no password to type. This works for 10 minutes after you sign in. If it has been longer, sign out, sign in with Google again, then come back here.'));
    if (!facts.signInRecent) proof.push(row('crm-actions', button('Sign out', () => api('session/sign-out', { method: 'POST', data: {} })
      .then(() => restartSession({ notifyTabs: true }), error => { problem.textContent = error.message; problem.hidden = false; }))));
  }
  const confirm = quiet(label);
  confirm.type = 'submit';
  view.body.append(...extra, ...proof, problem, row('editor-actions', button('Cancel', () => view.dialog.close()), confirm));
  view.body.addEventListener('submit', async event => {
    event.preventDefault();
    const done = SylonUI.beginButton(confirm);
    if (!done) return;
    problem.hidden = true;
    try { await send(password?.value ?? ''); }
    catch (error) {
      done();
      problem.textContent = error.message;
      problem.hidden = false;
    }
  });
  view.dialog.showModal();
  view.title.focus();
}

export async function openCloseAgency(api, session, { unavailable = false } = {}) {
  const facts = await api('account/leaving');
  if (!facts.current) return;
  const name = facts.current.name;
  const view = windowFor('Close ' + name + '?');
  const list = element('ul', 'leaving-list');
  for (const text of [
    'Everyone in the agency loses access at once, including you. Invitations stop working.',
    'Sylon forgets the database connection and the WhatsApp and email details saved for this agency. Forwarded email and website enquiries are no longer received.',
    'Your records stay in your own Supabase project until you delete that project. Sylon deletes nothing in it. An AI key saved for the agency stays there too, encrypted, so cancel it at OpenAI if you no longer need it.',
    'Copies in Sylon’s encrypted backups are deleted as they expire, normally after 30 days.',
    'This cannot be undone.'
  ]) list.append(element('li', '', text));
  const status = note('');
  status.setAttribute('role', 'status');
  const first = unavailable ? [note('Your records cannot be downloaded while the database is unavailable. They stay in your Supabase project.')]
    : [note('Download your records first.'), row('crm-actions', ...downloads(api, session, status)), status];
  const wrap = element('label', 'field', 'Type the agency name to confirm: ' + name);
  const typed = element('input');
  typed.autocomplete = 'off';
  typed.spellcheck = false;
  typed.maxLength = 100;
  wrap.append(typed);
  confirmation(api, view, facts, { label: 'Close agency', extra: [list, ...first, wrap], async send(password) {
    await api('agency/close', { method: 'POST', data: { name: typed.value, password } });
    remember(closedKey, name);
    restartSession({ notifyTabs: true });
  } });
}

export async function openDeleteAccount(api) {
  const facts = await api('account/leaving');
  const view = windowFor('Delete your account?');
  if (facts.owned.length) {
    view.body.append(note('You are the only owner of ' + facts.owned.join(' and ') +
      '. Switch to it and open Agency settings. Hand the agency over to another member, or close it. Then delete your account.', ''),
    row('editor-actions', button('Done', () => view.dialog.close(), true)));
    view.dialog.showModal();
    view.title.focus();
    return;
  }
  const list = element('ul', 'leaving-list');
  for (const text of [
    'Your name, email address and sign-in details are removed, and you are signed out everywhere.',
    'You leave every agency you belong to. Records you worked on stay with the agency and show a former member. Commission records keep your name.',
    'Copies in Sylon’s encrypted backups are deleted as they expire, normally after 30 days.',
    'You can sign up again later with the same email, as a new person. Nothing from this account comes back.'
  ]) list.append(element('li', '', text));
  confirmation(api, view, facts, { label: 'Delete my account', extra: [list], async send(password) {
    await api('account/delete', { method: 'POST', data: { password } });
    remember(deletedKey, '1');
    restartSession({ notifyTabs: true });
  } });
}

// Said once, on the screen that follows a deletion.
export function afterDeletion() {
  if (recall(deletedKey)) SylonUI.toast('Your account is deleted.');
}

// Preferences: take a copy of the records and, on the hosted service, delete the account. Agency settings: the owner
// closes the agency, at the bottom.
export function setupLeaving(api, session) {
  const section = element('div', 'desktop-preference-content');
  const status = note('');
  status.setAttribute('role', 'status');
  const copies = downloads(api, session, status);
  if (copies.length) {
    section.append(element('h3', '', 'Your records'),
      note('Take a copy at any time. ' + (SylonUI.can(session, 'workspace.export')
        ? 'The records file has listings, contacts, enquiries, chats, tasks, calendar and deals, but not the photos and documents themselves. ' : '') +
        'The contacts file opens in Excel.'),
      row('crm-actions', ...copies), status);
  }
  const account = element('div', 'desktop-preference-content');
  account.hidden = true;
  account.append(element('h3', '', 'Your account'), row('crm-actions', quiet('Delete my account', () => openDeleteAccount(api).catch(error => { status.textContent = error.message; }))));
  section.append(account);
  byId('appearance-form').querySelector(':scope > .editor-actions').before(section);
  if (session.mode !== 'pilot') return;

  const close = element('section', 'panel crm-panel leaving-close');
  close.hidden = true;
  const heading = element('h2', '', 'Close this agency');
  close.append(heading, note('Ends everyone’s access. Your records stay in your own Supabase project.'),
    row('crm-actions', quiet('Close this agency', () => openCloseAgency(api, session))));
  byId('agency-sections').after(close);
  api('account/leaving').then(facts => {
    account.hidden = false;
    close.hidden = !facts.current;
  }, () => {});
}

// Signed in, but in no team (after closing one). Replaces the sign-in screen.
export function showLobby(api, lobby) {
  loadStyle();
  const gate = byId('account-gate'), card = gate.querySelector('.account-card'), title = byId('account-title'), alert = byId('account-error');
  gate.setAttribute('role', 'main');
  const closed = recall(closedKey);
  title.textContent = closed ? closed + ' is closed.' : 'You are not in a team.';
  byId('account-note').textContent = closed ? 'Nobody can open it in Sylon any more. Your records are still in your Supabase project.'
    : 'Set up a new team, or ask a team owner to invite ' + lobby.email + '.';
  const host = element('section', 'onboarding');
  const fail = error => { alert.textContent = error.message; alert.hidden = false; };
  const move = data => api('account/team', { method: 'POST', data }).then(() => restartSession({ notifyTabs: true }), fail);
  for (const team of lobby.workspaces) host.append(button('Open ' + team.name, () => move({ id: team.id })));
  host.append(button('Set up a new team', () => move({}), !lobby.workspaces.length),
    note('To join another team, open the invitation link in your email.'),
    button('Sign out', () => api('session/sign-out', { method: 'POST', data: {} }).then(() => restartSession({ notifyTabs: true }), fail)),
    quiet('Delete my account', () => openDeleteAccount(api).catch(fail)));
  card.append(host);
  title.focus();
}
