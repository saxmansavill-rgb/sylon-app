// Handing an agency to another member, in Agency settings (docs/team-onboarding.md), and keeping an open page true to
// a changed role. The server checks everything here again.
import { restartSession } from './accounts.js';
import { confirmation, windowFor } from './leaving-ui.js';
import { button, element } from './record-sections.js';

// This page is making the change itself, so it does not also report it as news.
let handingOver = false;
const seenKey = 'sylon-hand-over-seen';
const saidKey = 'sylon-role-changed';
const note = text => element('p', 'form-note', text);
const day = value => new Date(value).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' });
const store = (storage, key, value) => { try { window[storage].setItem(key, value); } catch {} };
const recall = (storage, key) => { try { return window[storage].getItem(key); } catch { return null; } };

export async function openHandOver(api) {
  const facts = await api('agency/hand-over');
  const view = windowFor('Hand over ' + facts.name + '?');
  if (!facts.members.length) {
    view.body.append(note('There is no one to hand it to yet. Invite them to the agency first, and hand over once they have joined.'),
      element('div', 'editor-actions'));
    view.body.lastElementChild.append(button('Done', () => view.dialog.close(), true));
    view.dialog.showModal();
    view.title.focus();
    return;
  }
  const chooser = element('label', 'field', 'New principal');
  const to = element('select');
  to.append(new Option('Choose a member', ''));
  const labels = new Map(SylonUI.roles);
  for (const member of facts.members) to.append(new Option(member.name + ' (' + (labels.get(member.role) ?? member.role) + ', ' + member.email + ')', member.id));
  chooser.append(to);

  const list = element('ul', 'leaving-list');
  const unlisted = facts.unlistedListings;
  for (const text of [
    'The person you choose becomes the principal. They can change the team setup, reconnect the database, make admins and close the agency.',
    'You become an admin. You keep your records, team and branch, and you can no longer do those things.',
    unlisted === 0 ? '' : (unlisted === null ? 'Listings' : unlisted + (unlisted === 1 ? ' listing' : ' listings')) +
      ' with no listing agent will show the new principal. To keep one, choose yourself as its listing agent first.',
    facts.adminInvitations ? (facts.adminInvitations === 1 ? 'The admin invitation you sent that is still open stops working.'
      : 'The ' + facts.adminInvitations + ' admin invitations you sent that are still open stop working.') + ' The new principal can invite them again.' : '',
    'Your Supabase account is separate. Sylon cannot share or transfer it, so do that in Supabase. Sylon never shows the database password.',
    'Only the new principal can hand the agency back to you.'
  ]) if (text) list.append(element('li', '', text));

  const typed = element('input');
  typed.autocomplete = 'off';
  typed.spellcheck = false;
  typed.maxLength = 100;
  const name = element('label', 'field', 'Type the agency name to confirm: ' + facts.name);
  name.append(typed);
  confirmation(api, view, facts, { label: 'Hand over agency', extra: [chooser, list, name], async send(password) {
    if (!to.value) { to.focus(); throw new Error('Choose the new principal.'); }
    handingOver = true;
    try { await api('agency/hand-over', { method: 'POST', data: { to: to.value, name: typed.value, password } }); }
    catch (error) { handingOver = false; throw error; }
    store('sessionStorage', saidKey, facts.members.find(row => row.id === to.value).name + ' is now the principal. You are an admin.');
    restartSession({ notifyTabs: true });
  } });
}

// Asks again who is signed in. A changed role reloads the page, unless that would lose something being typed.
function watchRole(api, session, live) {
  let checking = false;
  async function check() {
    if (checking || handingOver || document.hidden) return;
    checking = true;
    try {
      const now = await api('session');
      if (handingOver) return;
      if (now.workspace?.id !== session.workspace.id || now.workspace.role === session.workspace.role) return;
      const apply = () => {
        store('sessionStorage', saidKey, 'Your role in ' + now.workspace.name + ' is now ' + now.roleLabel.toLowerCase() + '.');
        restartSession();
      };
      if (document.querySelector('dialog[open]') || document.activeElement?.matches('input, textarea, select')) {
        SylonUI.toast('Your role has changed. Reload when you are ready.', { life: 20_000, action: { label: 'Reload', onClick: apply } });
      } else apply();
    } catch {} // Signed out or offline: the next request says so.
    finally { checking = false; }
  }
  live.onChange(topics => { if (topics.has('session')) check(); });
  window.addEventListener('focus', check);
}

export function setupHandOver(api, session, live) {
  if (session.mode !== 'pilot' || session.workspace?.kind !== 'agency') return;
  watchRole(api, session, live);
  const news = session.handOver;
  const said = recall('sessionStorage', saidKey);
  try { sessionStorage.removeItem(saidKey); } catch {}
  if (news && recall('localStorage', seenKey) !== news.at) {
    store('localStorage', seenKey, news.at);
    SylonUI.toast(news.by + ' handed ' + session.workspace.name + ' to you. You are now the principal.', { life: 10_000 });
  } else if (said) SylonUI.toast(said, { life: 10_000 });

  if (!SylonUI.can(session, 'agency.setup')) return;
  const panel = element('section', 'panel crm-panel');
  panel.setAttribute('aria-labelledby', 'hand-over-title');
  const title = element('h2', '', 'Hand over the agency');
  title.id = 'hand-over-title';
  const actions = element('div', 'crm-actions');
  const problem = element('p', 'notice error');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  actions.append(button('Hand over', () => {
    problem.hidden = true;
    openHandOver(api).catch(error => { problem.textContent = error.message; problem.hidden = false; });
  }));
  const body = element('div', 'crm-form');
  body.append(note('Make another member the principal. You stay on as an admin.'), actions, problem);
  panel.append(title, body);
  if (news) {
    body.append(note(news.by + ' handed the agency to you on ' + day(news.at) +
      '. If the Supabase account is theirs, ask them to share or transfer it in Supabase.'));
  }
  document.getElementById('agency-members-title').closest('section').after(panel);
  // As with closing the agency: shown only where the service offers it.
  panel.hidden = true;
  api('account/leaving').then(() => { panel.hidden = false; }, () => {});
}
