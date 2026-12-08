const byId = id => document.getElementById(id);
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const button = (text, primary = false) => make('button', text, 'sylon-btn button ' + (primary ? 'primary' : 'secondary'));
const accountKey = 'sylon-has-account';
function rememberedAccount() { try { return localStorage.getItem(accountKey) === 'yes'; } catch { return false; } }
function rememberAccount() { try { localStorage.setItem(accountKey, 'yes'); } catch { /* storage unavailable */ } }
const key = () => globalThis.SylonUI?.newKey?.() ?? crypto.randomUUID();

function loadStyle() {
  if (document.getElementById('onboarding-style')) return;
  const link = document.createElement('link'); link.id = 'onboarding-style'; link.rel = 'stylesheet'; link.href = '/onboarding.css'; document.head.append(link);
}
function field(label, name, type = 'text', options = {}) {
  const holder = make('label', label, 'field');
  const input = document.createElement('input'); input.type = type; input.name = name;
  for (const [name, value] of Object.entries(options)) input[name] = value;
  holder.append(input); return holder;
}
function actions(...items) { const row = make('div', undefined, 'onboarding-actions'); row.append(...items); return row; }
function external(text, href) { const link = make('a', text); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; return link; }

async function googleSignIn(api, inviteToken, onComplete, feedback, control) {
  const done = SylonUI.beginButton(control); if (!done) return;
  try {
    if (window.sylonDesktop) {
      if (!window.sylonDesktop.signInGoogle) throw new Error('This desktop build needs an update before using Google sign-in.');
      const cancel = button('Cancel Google sign-in'); cancel.type = 'button';
      cancel.addEventListener('click', () => window.sylonDesktop.cancelGoogle?.());
      control.after(cancel);
      try {
        const result = await window.sylonDesktop.signInGoogle({ inviteToken });
        if (result?.error) throw new Error(result.error);
        if (!result?.signedIn) throw new Error('Google sign-in did not finish. Try again.');
      }
      finally { cancel.remove(); }
      await done('Signed in.'); onComplete();
    } else {
      const result = await api('auth/google/start', { method: 'POST', data: { inviteToken } });
      if (new URL(result.url).origin !== 'https://accounts.google.com') throw new Error('Google sign-in returned an unexpected address.');
      location.assign(result.url);
    }
  } catch (error) { done(); feedback(error.message); }
}

function downloads(container, values) {
  const row = make('div', undefined, 'onboarding-links onboarding-invite-downloads');
  if (values?.mac) row.append(external('Download for Mac', values.mac));
  if (values?.windows) row.append(external('Download for Windows', values.windows));
  if (row.childNodes.length) container.append(row);
}

export async function setupOnboardingScreen({ api, session, inviteToken, verifyToken, resetToken, onComplete }) {
  if (session.mode !== 'pilot') return false;
  if (session.account) rememberAccount();
  const send = api;
  const workspaceId = session.account?.workspaceId;
  api = (path, options = {}) => send(path, { ...options, ...(workspaceId ? { workspaceId } : {}) });
  const config = await api('auth/config').catch(() => null);
  if (!config?.enabled) return false;
  loadStyle();
  const gate = byId('account-gate'), card = gate.querySelector('.account-card'), title = byId('account-title'), note = byId('account-note');
  if (!session.account || session.onboarding?.required || inviteToken || verifyToken || resetToken) gate.setAttribute('role', 'main');
  const original = byId('account-form'), setup = byId('setup-form');
  const feedback = message => { const target = byId('account-error'); target.textContent = message || ''; target.hidden = !message; };
  let invitation;
  let inviteError;
  if (inviteToken) {
    try { invitation = await api('auth/invite-info', { method: 'POST', data: { token: inviteToken } }); }
    catch (error) { inviteError = error.message; }
  }
  if (session.account && !session.onboarding?.required && !inviteToken && !verifyToken && !resetToken) return false;
  original.hidden = true; setup.hidden = true;
  const host = make('section', undefined, 'onboarding'); host.id = 'onboarding'; card.append(host);
  title.textContent = resetToken ? 'Choose a new password.' : verifyToken ? 'Choose your password.' : session.account ? 'Set up your team.' : 'Create your Sylon account.';
  title.focus();
  if (inviteToken && !invitation) {
    title.textContent = 'Invitation unavailable.'; note.textContent = 'Ask your team owner for a new invitation.'; feedback(inviteError);
    const back = button(session.account ? 'Return to workspace' : 'Continue to sign in'); back.type = 'button'; back.addEventListener('click', onComplete); host.append(back);
    return true;
  }
  if (invitation) {
    host.append(make('p', 'Join ' + invitation.name + ' using ' + invitation.email + '. Your team’s shared database is ready. Local AI is optional on each desktop.'));
    if (session.account) {
      title.textContent = 'Join your team.';
      note.textContent = session.account.email === invitation.email ? 'Accept using your verified Sylon account.' : 'You are signed in with a different email. Sign out to use ' + invitation.email + '.';
      const join = button(session.account.email === invitation.email ? 'Join team' : 'Sign out', true); join.type = 'button'; host.append(join);
      join.addEventListener('click', async () => {
        const done = SylonUI.beginButton(join); if (!done) return;
        try {
          if (session.account.email === invitation.email) await api('session/join-agency', { method: 'POST', data: { token: inviteToken } });
          else {
            await api('session/sign-out', { method: 'POST' });
            location.hash = new URLSearchParams({ invite: inviteToken });
          }
          await done('Ready.'); onComplete();
        } catch (error) { done(); feedback(error.message); }
      });
      downloads(host, config.downloads); return true;
    }
  }
  if (!session.account || verifyToken || resetToken) {
    const linkToken = verifyToken || resetToken;
    // Returning users land on Sign in; people who have never finished an account here land on Create.
    let mode = linkToken ? 'password' : rememberedAccount() ? 'sign-in' : 'create';
    const renderAuth = () => {
      feedback(); host.replaceChildren();
      const creating = mode === 'create';
      // An invite link was emailed to this address, so opening it proves the inbox: new members just pick a name and password.
      const joining = creating && Boolean(invitation?.emailProof);
      if (invitation && !joining) host.append(make('p', creating ? 'Join ' + invitation.name + ' using ' + invitation.email + '.' :
        'Sign in as ' + invitation.email + ' to join ' + invitation.name + '. New to Sylon? Choose Create an account.'));
      const form = document.createElement('form');
      if (linkToken) {
        title.textContent = resetToken ? 'Choose a new password.' : 'Choose your password.';
        note.textContent = resetToken ? 'Your email link proves it’s you. Your other devices will be signed out.' : 'Your email link verifies your address. Choose a unique password to continue.';
        form.append(field(resetToken ? 'New password' : 'Password', 'password', 'password', { required: true, minLength: 12, maxLength: 256, autocomplete: 'new-password' }),
          field('Repeat password', 'repeat', 'password', { required: true, minLength: 12, maxLength: 256, autocomplete: 'new-password' }));
      } else if (joining) {
        title.textContent = 'Join ' + invitation.name + '.';
        note.textContent = 'Your invite link confirms ' + invitation.email + '. Choose your name and a password.';
        form.append(field('Your name', 'name', 'text', { required: true, maxLength: 100, autocomplete: 'name' }),
          field('Email', 'email', 'email', { maxLength: 254, autocomplete: 'username', value: invitation.email, readOnly: true }),
          field('Password', 'password', 'password', { required: true, minLength: 12, maxLength: 256, autocomplete: 'new-password' }),
          field('Repeat password', 'repeat', 'password', { required: true, minLength: 12, maxLength: 256, autocomplete: 'new-password' }));
      } else if (creating) {
        title.textContent = 'Create your Sylon account.';
        note.textContent = config.registration ? 'We’ll send a verification link. You’ll choose your password after verifying your email.' : 'Account email is not connected on this server yet. Ask its owner to finish the sender setup.';
        form.append(field('Your name', 'name', 'text', { required: true, maxLength: 100, autocomplete: 'name' }),
          field('Email', 'email', 'email', { required: true, maxLength: 254, autocomplete: 'email', value: invitation?.email ?? '', readOnly: Boolean(invitation) }));
      } else if (mode === 'forgot') {
        title.textContent = 'Reset your password.';
        note.textContent = config.registration ? 'Enter your account email and we’ll send a link to choose a new password.' : 'Account email is not connected on this server yet. Ask your team owner for help.';
        form.append(field('Email', 'email', 'email', { required: true, maxLength: 254, autocomplete: 'username', value: invitation?.email ?? '', readOnly: Boolean(invitation) }));
      } else {
        title.textContent = 'Sign in to Sylon.'; note.textContent = 'Use your verified email and password.';
        form.append(field('Email', 'email', 'email', { required: true, maxLength: 254, autocomplete: 'username', value: invitation?.email ?? '', readOnly: Boolean(invitation) }),
          field('Password', 'password', 'password', { required: true, minLength: 12, maxLength: 256, autocomplete: 'current-password' }));
      }
      if (linkToken || joining) {
        const password = form.elements.password, repeat = form.elements.repeat;
        const criteria = make('ul', undefined, 'password-criteria'); criteria.id = 'password-criteria';
        const rules = [
          ['At least 12 characters', () => password.value.length >= 12],
          ['No more than 256 characters', () => password.value.length > 0 && password.value.length <= 256],
          ['Passwords match', () => password.value.length > 0 && password.value === repeat.value]
        ];
        const rows = rules.map(([label]) => { const row = make('li'); row.append(make('span', '○', 'password-check'), make('span', label)); criteria.append(row); return row; });
        password.setAttribute('aria-describedby', criteria.id); repeat.setAttribute('aria-describedby', criteria.id);
        const update = () => rules.forEach(([, check], index) => { const met = check(); rows[index].dataset.met = String(met); rows[index].firstChild.textContent = met ? '✓' : '○'; rows[index].firstChild.setAttribute('aria-label', met ? 'Met:' : 'Not met:'); });
        password.addEventListener('input', update); repeat.addEventListener('input', update); update();
        form.append(criteria, make('p', 'For a stronger password, try a unique passphrase or a mix of capital letters, lowercase letters and numbers. These are suggestions, not extra requirements.', 'form-note'));
      }
      const submit = button(linkToken ? (resetToken ? 'Save new password' : 'Verify and continue') : joining ? 'Join team' : creating ? 'Send verification email' : mode === 'forgot' ? 'Send reset link' : 'Sign in', true); submit.type = 'submit';
      submit.disabled = !linkToken && !joining && (creating || mode === 'forgot') && !config.registration;
      form.append(submit); host.append(form);
      const intended = key();
      const resend = button('Resend verification email'); resend.type = 'button'; resend.hidden = true;
      if (creating && !joining) {
        form.append(resend);
        resend.addEventListener('click', async () => {
          if (!form.reportValidity()) return;
          const done = SylonUI.beginButton(resend); if (!done) return;
          try {
            const result = await api('auth/register', { method: 'POST', data: { ...Object.fromEntries(new FormData(form)), requestId: intended, resend: true, inviteToken } });
            await done('Verification email sent.'); note.textContent = result.message; form.hidden = true; feedback();
          } catch (error) { done(); feedback(error.message); }
        });
      }
      form.addEventListener('submit', async event => {
        event.preventDefault(); feedback();
        const data = Object.fromEntries(new FormData(form));
        if ((linkToken || joining) && data.password !== data.repeat) { feedback('The passwords do not match.'); return; }
        const done = SylonUI.beginButton(submit); if (!done) return;
        try {
          if (resetToken) { await api('auth/password-reset/finish', { method: 'POST', data: { token: resetToken, password: data.password } }); form.reset(); rememberAccount(); await done('Password changed.'); onComplete(); }
          else if (verifyToken) { await api('auth/verify-email', { method: 'POST', data: { token: verifyToken, password: data.password } }); form.reset(); rememberAccount(); await done('Email verified.'); onComplete(); }
          else if (joining) {
            await api('session/accept-invite', { method: 'POST', data: { token: inviteToken, name: data.name, password: data.password } });
            form.reset(); rememberAccount(); await done('Welcome to ' + invitation.name + '.'); onComplete();
          }
          else if (creating) {
            const result = await api('auth/register', { method: 'POST', data: { ...data, requestId: intended, inviteToken } });
            await done('Verification email sent.'); note.textContent = result.message; form.hidden = true;
          } else if (mode === 'forgot') {
            const result = await api('auth/password-reset', { method: 'POST', data: { email: data.email, requestId: intended } });
            await done('Reset link sent.'); note.textContent = result.message; form.hidden = true;
          } else { await api('session/sign-in', { method: 'POST', data: { ...data, token: inviteToken } }); form.reset(); rememberAccount(); await done('Signed in.'); onComplete(); }
        } catch (error) { done(); feedback(error.message); if (creating) resend.hidden = false; }
      });
      if (!linkToken) {
        const go = (label, next) => { const toggle = button(label); toggle.type = 'button'; toggle.addEventListener('click', () => { mode = next; renderAuth(); }); host.append(toggle); };
        if (mode === 'sign-in') go('Forgot your password?', 'forgot');
        if (mode === 'forgot') go('Back to sign in', 'sign-in');
        else go(creating ? 'Already have an account? Sign in' : 'Create an account', creating ? 'sign-in' : 'create');
        if (config.google) {
          const google = button('Continue with Google'); google.type = 'button'; host.append(google);
          google.addEventListener('click', () => googleSignIn(api, inviteToken, onComplete, feedback, google));
        }
      }
      downloads(host, config.downloads);
    };
    renderAuth(); return true;
  }
  let state;
  let chosen;
  let finishedTeam = false;
  const renderWizard = () => {
    host.replaceChildren(); feedback();
    const steps = make('ol', undefined, 'onboarding-steps');
    for (const [id, label] of [['account', '1 Account'], ['database', '2 Database'], ['ai', '3 Local AI (optional)'], ['team', '4 Team']]) {
      const item = make('li', label); if (id === (finishedTeam ? 'team' : chosen ?? state.step)) item.setAttribute('aria-current', 'step'); steps.append(item);
    }
    host.append(steps);
    const step = finishedTeam ? 'team' : chosen ?? state.step;
    note.textContent = 'Your setup is saved to your account. You can return later to finish.';
    const form = document.createElement('form');
    const back = button('Back'); back.type = 'button';
    const busy = async (event, operation, message) => {
      event.preventDefault(); feedback();
      const submit = form.querySelector('[type="submit"]'), done = SylonUI.beginButton(submit); if (!done) return;
      const controls = [...form.elements]; controls.forEach(control => { if (control !== submit) control.disabled = true; });
      try { state = await operation(); form.reset(); await done(message); chosen = null; renderWizard(); }
      catch (error) { done(); controls.forEach(control => { control.disabled = false; }); feedback(error.message); }
    };
    if (step === 'database') {
      host.append(make('h2', 'Connect your team’s database.'));
      const instructions = make('ol');
      for (const text of ['Create a free Supabase account and a new project. Keep the database password you choose.', 'In your project, select the green Connect button in the top bar.', 'In the connection window, change Method from Direct connection to Session pooler. Keep the connection format set to URI.', 'Scroll to Connection string and copy the full URI starting with postgresql://. Session pooler uses port 5432; Direct connection also uses 5432, so check the Method name.', 'Paste that URI below without editing it. Enter your database password in the separate field; Sylon replaces the placeholder safely.']) instructions.append(make('li', text));
      host.append(instructions, external('Open Supabase', 'https://supabase.com/dashboard'),
        make('p', 'Only the team owner does this. Sylon creates private tables, tests a real connection and keeps the credentials on its server.', 'form-note'));
      if (state.database.connected) host.append(make('p', 'Database verified.', 'onboarding-verified'));
      if (state.database.connected) {
        const next = button('Continue to Sylon AI'); next.type = 'button';
        next.addEventListener('click', () => { chosen = 'ai'; renderWizard(); }); host.append(next);
      }
      form.append(field('Supabase session connection string', 'connectionString', 'password', { required: true, maxLength: 2048, autocomplete: 'off', spellcheck: false }), field('Database password', 'databasePassword', 'password', { maxLength: 1024, autocomplete: 'off' }), make('p', 'Use the project’s database password, not your Supabase account password. Leave this blank only if your URI already contains the real password.', 'form-note'));
      const connectionStatus = make('p', '', 'form-note'); connectionStatus.setAttribute('role', 'status');
      const submit = button('Connect and verify', true); submit.type = 'submit'; form.append(submit, connectionStatus);
      form.addEventListener('submit', event => {
        const data = Object.fromEntries(new FormData(form));
        connectionStatus.textContent = 'Connecting securely and checking your database…';
        void busy(event, () => api('onboarding/database', { method: 'POST', data }).catch(error => { connectionStatus.textContent = 'Not connected yet. Follow the message above and try again.'; throw error; }), 'Database verified.');
      });
    } else if (step === 'ai') {
      host.append(make('h2', 'Use AI on your own computer.'),make('p','Sylon uses a model you choose in LM Studio. Each team member connects their own desktop. No paid API key is needed.'),external('LM Studio setup instructions','https://lmstudio.ai/docs/developer/rest/quickstart'));
      const instructions=make('ol');
      for(const text of ['Install and open LM Studio on your Mac or Windows computer.','Choose a model suitable for your computer, then start the server in LM Studio’s Developer tab.','Open Sylon → Profile → Preferences → Sylon AI and connect your downloaded model.'])instructions.append(make('li',text));
      host.append(instructions,make('p',window.sylonLocalAI?'You can connect after opening your workspace. This computer keeps its own model settings.':'Your browser keeps shared records available. AI runs in the Sylon desktop app; a phone-to-desktop relay is not included.','form-note'));
      const next=button('Continue to team',true);next.type='button';next.addEventListener('click',()=>{chosen='team';renderWizard();});host.append(next);
      back.addEventListener('click',()=>{chosen='database';renderWizard();});host.append(back);
    } else {
      host.append(make('h2', finishedTeam ? 'Invite your team.' : 'Name your team.'));
      if (!finishedTeam) {
        form.append(field('Team name', 'name', 'text', { required: true, maxLength: 100, autocomplete: 'organization', value: state.name === 'Your team' ? '' : state.name }));
        const optional=button('Set up local AI (optional)');optional.type='button';optional.addEventListener('click',()=>{chosen='ai';renderWizard();});form.append(optional);
        const submit = button('Create team', true); submit.type = 'submit';
        back.addEventListener('click', () => { chosen = 'ai'; renderWizard(); }); form.append(actions(back, submit));
        form.addEventListener('submit', event => {
          const data = Object.fromEntries(new FormData(form));
          void busy(event, async () => { const next = await api('onboarding/team', { method: 'POST', data }); finishedTeam = true; return next; }, 'Team created.');
        });
      } else {
        host.append(make('p', 'Members use your shared database. Each desktop can connect its own local model, with no paid key or required AI setup.'));
        renderInvitationForm(host, api, state.role, feedback);
        const enter = button('Open workspace', true); enter.type = 'button'; enter.addEventListener('click', onComplete); host.append(enter);
      }
    }
    if (!finishedTeam) host.append(form);
  };
  try { state = await api('onboarding'); renderWizard(); }
  catch (error) {
    feedback(error.message); note.textContent = 'Your account is saved. Retry setup when the connection is available.';
    const retry = button('Retry setup'); retry.type = 'button'; host.append(retry);
    retry.addEventListener('click', onComplete);
  }
  return true;
}

export function renderInvitationForm(host, api, role, feedback = () => {}) {
  const form = document.createElement('form'); form.className = 'onboarding';
  form.append(field('Member email', 'email', 'email', { required: true, maxLength: 254, autocomplete: 'off' }));
  const label = make('label', 'Role', 'field'), select = document.createElement('select'); select.name = 'role';
  for (const value of role === 'owner' ? ['agent', 'admin'] : ['agent']) { const option = make('option', value === 'agent' ? 'Agent' : 'Admin'); option.value = value; select.append(option); }
  label.append(select); form.append(label);
  const send = button('Send invitation'); send.type = 'submit'; form.append(send);
  const result = make('p', '', 'form-note'); result.setAttribute('role', 'status');
  const list = make('ul', undefined, 'onboarding-list'); host.append(form, result, list);
  let intended = key();
  const showLink = async id => {
    const value = await api('team-invitations/copy', { method: 'POST', data: { id } });
    const input = document.createElement('input'); input.readOnly = true; input.value = value.url; input.setAttribute('aria-label', 'Private team invitation link'); result.replaceChildren(make('span', 'Share this link privately with the invited member.'), input); input.focus(); input.select();
  };
  const load = async () => {
    const value = await api('team-invitations'); list.replaceChildren();
    if (!value.mail.configured) { result.textContent = 'Invitation email is not connected yet. You can create and copy a private invite link.'; send.textContent = 'Create invitation'; }
    for (const invite of value.invitations) {
      const item = make('li'); item.append(make('span', invite.email + ' · ' + invite.role + ' · ' + invite.delivery));
      if (!['revoked', 'expired', 'no longer active'].includes(invite.delivery)) {
        const copy = button('Show invite link'); copy.type = 'button'; copy.addEventListener('click', () => showLink(invite.id).catch(error => feedback(error.message)));
        const revoke = button('Revoke'); revoke.type = 'button'; revoke.addEventListener('click', async () => {
          try { await api('team-invitations/revoke', { method: 'POST', data: { id: invite.id } }); await load(); } catch (error) { feedback(error.message); }
        });
        const resend = button('Resend email'); resend.type = 'button'; resend.disabled = !value.mail.configured;
        resend.addEventListener('click', async () => {
          const done = SylonUI.beginButton(resend); if (!done) return;
          try { await api('team-invitations/resend', { method: 'POST', data: { id: invite.id } }); await done('Invitation sent.'); await load(); } catch (error) { done(); feedback(error.message); }
        });
        item.append(actions(copy, resend, revoke));
      }
      list.append(item);
    }
  };
  form.addEventListener('submit', async event => {
    event.preventDefault(); const done = SylonUI.beginButton(send); if (!done) return;
    try {
      const value = await api('team-invitations', { method: 'POST', data: { ...Object.fromEntries(new FormData(form)), requestId: intended } });
      form.reset(); intended = key(); await done(value.delivery === 'sent' ? 'Invitation sent.' : 'Invitation created.');
      await load(); if (value.delivery === 'not-configured') await showLink(value.id);
    } catch (error) { done(); feedback(error.message); await load().catch(() => {}); }
  });
  void load().catch(error => feedback(error.message));
}
