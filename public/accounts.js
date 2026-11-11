const byId = id => document.getElementById(id);
const changeKey = 'sylon-session-changed';

function clearWorkspaceCache() {
  try {
    for (const key of ['sylon-workspace-v2', 'sylon-workspace-v3']) sessionStorage.removeItem(key);
  } catch {}
}

function hideWorkspace() {
  for (const id of ['main', 'workspace-sidebar', 'workspace-skip']) byId(id).hidden = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
}

export function restartSession({ notifyTabs = false } = {}) {
  hideWorkspace();
  clearWorkspaceCache();
  if (notifyTabs) {
    try { localStorage.setItem(changeKey, crypto.randomUUID()); } catch {}
  }
  location.reload();
}

export async function setupAccountScreen(api) {
  const form = byId('account-form');
  const error = byId('account-error');
  const note = byId('account-note');
  const title = byId('account-title');
  const token = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (token) history.replaceState(null, '', location.pathname + location.search);

  let session;
  try {
    session = await api('session');
  } catch {
    note.textContent = 'Could not check your session. Refresh the page to try again.';
    return null;
  }
  if (session.mode === 'pilot') {
    clearWorkspaceCache();
    window.addEventListener('storage', event => {
      if (event.key === changeKey) restartSession();
    });
  }

  if (session.mode === 'pilot' && (!session.account || token)) {
    title.textContent = token ? 'Accept your invite' : 'Sign in to Sylon';
    note.textContent = token ? 'Enter your name and choose a password with at least 12 characters.' : 'Use the email address on your pilot invite.';
    byId('account-email-field').hidden = Boolean(token);
    byId('account-name-field').hidden = !token;
    form.elements.email.disabled = Boolean(token);
    form.elements.name.disabled = !token;
    form.elements.password.autocomplete = token ? 'new-password' : 'current-password';
    byId('account-submit').textContent = token ? 'Accept invite' : 'Sign in';
    form.hidden = false;
    title.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (token) data.token = token;
      error.hidden = true;
      for (const control of form.elements) control.disabled = true;
      try {
        await api(token ? 'session/accept-invite' : 'session/sign-in', { method: 'POST', data });
        restartSession({ notifyTabs: true });
      } catch (problem) {
        error.textContent = problem.message;
        error.hidden = false;
        for (const control of form.elements) control.disabled = false;
        form.elements.email.disabled = Boolean(token);
        form.elements.name.disabled = !token;
      }
    });
    return null;
  }

  byId('account-gate').hidden = true;
  for (const id of ['main', 'workspace-sidebar', 'workspace-skip']) byId(id).hidden = false;
  if (session.account) {
    const summary = byId('account-summary');
    const email = document.createElement('small');
    email.textContent = session.account.email;
    summary.replaceChildren(session.account.name, email);
    byId('workspace-mode').textContent = 'Pilot workspace';
    const signOut = byId('account-sign-out');
    signOut.hidden = false;
    signOut.addEventListener('click', async () => {
      signOut.disabled = true;
      try {
        await api('session/sign-out', { method: 'POST', data: {} });
        restartSession({ notifyTabs: true });
      } catch {
        signOut.disabled = false;
        byId('load-error').textContent = 'Could not sign out. Try again.';
        byId('load-error').hidden = false;
      }
    });
  }
  return session;
}
