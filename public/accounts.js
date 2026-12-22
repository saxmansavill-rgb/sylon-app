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
  const fragments = new URLSearchParams(location.hash.slice(1));
  const token = fragments.get('invite');
  const verifyToken = fragments.get('verify');
  const resetToken = fragments.get('reset');
  if (token || verifyToken || resetToken) history.replaceState(null, '', location.pathname + location.search);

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
    const leaving = await import('./leaving-ui.js');
    leaving.afterDeletion();
    if (session.lobby && !token && !verifyToken && !resetToken) { leaving.showLobby(api, session.lobby); return null; }
    const { setupOnboardingScreen } = await import('./onboarding.js');
    if (await setupOnboardingScreen({ api, session, inviteToken: token, verifyToken, resetToken,
      onComplete: () => restartSession({ notifyTabs: true }) })) return null;
  }

  if (session.mode === 'pilot' && (!session.account || token)) {
    if (!token && !session.account) {
      const server = await api('server').catch(() => ({}));
      if (server.setupRequired) {
        title.textContent = 'Set up your agency';
        note.textContent = 'Create the first owner account using your private setup code.';
        const setup = byId('setup-form');
        setup.hidden = false;
        setup.addEventListener('submit',async event => {
          event.preventDefault();
          const button = setup.querySelector('button');
          const done = SylonUI.beginButton(button);
          if (!done) return;
          const values = Object.fromEntries(new FormData(setup));
          const {setupCode,...data} = values;
          error.hidden = true;
          try {
            const response = await fetch('/api/setup',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+setupCode},body:JSON.stringify(data)});
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'Could not create the agency.');
            setup.reset();
            await done('Agency created.');
            restartSession({notifyTabs:true});
          } catch(problem) { done(); error.textContent=problem.message; error.hidden=false; }
        });
        title.focus();
        return null;
      }
    }
    let authMode = token ? session.account ? 'join-agency' : 'accept-invite' : 'sign-in';
    const mode = byId('invite-mode');
    const submit = byId('account-submit');
    function renderGate() {
      title.textContent = token ? 'Accept your invite' : 'Sign in to Sylon';
      const joining = authMode === 'join-agency';
      const creating = authMode === 'accept-invite';
      note.textContent = joining ? 'Join the agency using ' + session.account.email + '.' :
        creating ? 'Enter your name and choose a password with at least 12 characters.' : 'Use the email address on your invite.';
      byId('account-email-field').hidden = Boolean(creating);
      byId('account-name-field').hidden = !creating;
      form.elements.password.closest('label').hidden = Boolean(joining);
      form.elements.email.closest('label').hidden = Boolean(joining) || Boolean(creating);
      form.elements.email.disabled = Boolean(joining) || Boolean(creating);
      form.elements.name.disabled = !creating;
      form.elements.password.disabled = Boolean(joining);
      form.elements.password.autocomplete = creating ? 'new-password' : 'current-password';
      submit.textContent = token ? 'Accept invite' : 'Sign in';
      mode.hidden = !token;
      mode.textContent = joining ? 'Use a different account' : creating ? 'Use an existing account' : 'Create a new account';
    }
    renderGate();
    mode.addEventListener('click', () => {
      authMode = authMode === 'sign-in' ? 'accept-invite' : 'sign-in';
      error.hidden = true;
      renderGate();
    });
    form.hidden = false;
    title.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = byId('account-submit');
      const done = SylonUI.beginButton(submit);
      if (!done) return;
      const data = Object.fromEntries(new FormData(form));
      if (token) data.token = token;
      error.hidden = true;
      for (const control of form.elements) if (control !== submit) control.disabled = true;
      try {
        await api('session/' + authMode, { method: 'POST', data });
        await done(authMode === 'sign-in' ? 'Signed in.' : 'Invitation accepted.');
        restartSession({ notifyTabs: true });
      } catch (problem) {
        done();
        error.textContent = problem.message;
        error.hidden = false;
        for (const control of form.elements) control.disabled = false;
        renderGate();
      }
    });
    return null;
  }

  byId('account-gate').hidden = true;
  for (const id of ['main', 'workspace-sidebar', 'workspace-skip']) byId(id).hidden = false;
  if (session.mode === 'desktop') {
    document.documentElement.dataset.desktop = '';
    byId('workspace-mode').textContent = 'On this device';
    byId('workspace-mode').hidden = false;
    byId('account-summary').replaceChildren('Local workspace');
  }
  if (session.account) {
    const summary = byId('account-summary');
    summary.textContent = session.account.name;
    summary.title = session.account.email;
    byId('workspace-mode').textContent = session.workspace.name;
    byId('workspace-mode').hidden = false;
    const signOut = byId('account-sign-out');
    signOut.hidden = false;
    signOut.addEventListener('click', async () => {
      const done = SylonUI.beginButton(signOut);
      if (!done) return;
      try {
        await api('session/sign-out', { method: 'POST', data: {} });
        restartSession({ notifyTabs: true });
      } catch {
        done();
        byId('load-error').textContent = 'Could not sign out. Try again.';
        byId('load-error').hidden = false;
      }
    });
  }
  return session;
}
