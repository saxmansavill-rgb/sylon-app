// Inbox → Channels: where clients reach you. WhatsApp Business connects with the team's own Meta details.
export function setupChannels({ api, getWorkspace, getSession, refresh }) {
  const byId = id => document.getElementById(id);
  const dialog = byId('channels-dialog');
  const setup = byId('whatsapp-setup-dialog');
  const form = byId('whatsapp-credentials');
  const webhook = byId('whatsapp-webhook');
  const error = byId('whatsapp-setup-error');
  let summary = null;

  const team = () => getSession()?.mode === 'pilot';
  const manager = () => ['owner', 'admin'].includes(getSession()?.workspace?.role);
  const showError = message => { error.textContent = message || ''; error.hidden = !message; };
  const emailDialog = byId('email-setup-dialog');
  const emailError = byId('email-setup-error');
  const showEmailError = message => { emailError.textContent = message || ''; emailError.hidden = !message; };

  function describe() {
    const status = getWorkspace()?.whatsappStatus;
    const state = byId('channel-whatsapp-state');
    const button = byId('channel-whatsapp');
    if (!team()) {
      state.textContent = 'Needs a team workspace, so Meta can reach Sylon online.';
      button.disabled = true;
      return;
    }
    button.disabled = !manager() && !status?.connected;
    state.textContent = status?.connected ? (status.lastReceivedAt ? 'Connected and receiving messages.' : 'Connected. Waiting for a test message.')
      : summary?.whatsapp?.saved ? 'Details saved. Finish the webhook step in Meta.'
      : manager() ? 'Not connected.' : 'Not connected. Ask your team owner to set it up.';
    button.textContent = status?.connected || summary?.whatsapp?.saved ? 'Manage' : 'Set up';
  }
  function describeEmail() {
    const state = byId('channel-email-state');
    const button = byId('channel-email');
    const email = summary?.email;
    button.textContent = email?.saved ? 'Manage' : 'Set up';
    if (!team()) { state.textContent = 'Needs a team workspace, so email can reach Sylon online.'; button.disabled = true; return; }
    if (!manager()) { state.textContent = 'Ask your team owner to set up email forwarding.'; button.disabled = true; return; }
    button.disabled = false;
    state.textContent = !email ? 'Gmail, Outlook and portal enquiries.'
      : !email.available ? 'Not switched on for this server yet.'
      : !email.saved ? 'Forward Gmail, Outlook or portal enquiries to Sylon.'
      : email.lastReceivedAt ? 'Receiving · ' + email.received + (email.received === 1 ? ' email' : ' emails') + ' so far.'
      : 'Address ready. Waiting for the first forwarded email.';
  }
  function renderEmail() {
    const email = summary?.email;
    const ready = Boolean(email?.available);
    byId('email-setup-intro').textContent = ready
      ? 'Forward enquiry emails from Gmail, Outlook or the property portals to your team’s private Sylon address. Each one becomes an enquiry, routed like any other lead.'
      : 'Email forwarding isn’t switched on for this server yet. Its owner needs to add the inbound email settings.';
    byId('email-create').hidden = !ready || Boolean(email.saved);
    byId('email-address-panel').hidden = !ready || !email.saved;
    if (!email?.saved) return;
    byId('email-address').value = email.address;
    byId('email-received').textContent = email.lastReceivedAt
      ? email.received + (email.received === 1 ? ' email' : ' emails') + ' received · last ' + new Date(email.lastReceivedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : 'No emails yet. Forward one to test it.';
    const note = byId('email-confirmation');
    const confirmation = email.confirmation;
    note.hidden = !confirmation;
    note.replaceChildren();
    if (confirmation) {
      note.append('Gmail confirmation' + (confirmation.account ? ' for ' + confirmation.account : '') + (confirmation.code ? ': code ' + confirmation.code + '. ' : '. '));
      if (confirmation.link) {
        const anchor = document.createElement('a');
        Object.assign(anchor, { href: confirmation.link, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open confirmation link' });
        note.append(anchor);
      }
    }
  }
  async function emailAction(button, action, message) {
    const done = SylonUI.beginButton(button);
    if (!done) return;
    showEmailError();
    try {
      summary = await api('channels/email', { method: 'POST', data: { action } });
      done(message);
      renderEmail();
      describeEmail();
    } catch (failure) { done(); showEmailError(failure.message); }
  }
  function renderCredentials() {
    const saved = summary?.whatsapp?.saved;
    const editable = team() && manager();
    form.hidden = !editable || Boolean(saved && !form.dataset.editing);
    webhook.hidden = !editable || !saved || Boolean(form.dataset.editing);
    if (saved) {
      byId('whatsapp-number').textContent = 'Number: ' + [summary.whatsapp.displayNumber, summary.whatsapp.verifiedName].filter(Boolean).join(' · ');
      byId('whatsapp-webhook-url').value = summary.whatsapp.webhookUrl;
      byId('whatsapp-verify-token').value = summary.whatsapp.verifyToken;
    }
  }
  async function load() {
    summary = team() && manager() ? await api('channels').catch(() => null) : null;
    describe();
    describeEmail();
    renderCredentials();
    renderEmail();
  }

  byId('inbox-channels').addEventListener('click', async () => { dialog.showModal(); byId('channels-title').focus(); await load(); });
  byId('channels-close').addEventListener('click', () => dialog.close());
  byId('channel-whatsapp').addEventListener('click', () => { dialog.close(); byId('whatsapp-setup').click(); });
  byId('channel-email').addEventListener('click', () => { dialog.close(); showEmailError(); renderEmail(); emailDialog.showModal(); byId('email-setup-title').focus(); void load(); });
  byId('email-setup-close').addEventListener('click', () => emailDialog.close());
  byId('email-create-button').addEventListener('click', event => emailAction(event.currentTarget, 'create', 'Address created.'));
  byId('email-rotate').addEventListener('click', event => {
    if (confirm('Make a new address? The old one stops working, so update your forwarding rules.')) void emailAction(event.currentTarget, 'rotate', 'New address ready.');
  });
  byId('email-remove').addEventListener('click', event => {
    if (confirm('Turn off email forwarding? Emails sent to this address will be ignored.')) void emailAction(event.currentTarget, 'disconnect', 'Email forwarding off.');
  });
  byId('email-address').addEventListener('focus', event => event.target.select());
  byId('email-address-copy').addEventListener('click', async event => {
    const done = SylonUI.beginButton(event.currentTarget);
    if (!done) return;
    try { await navigator.clipboard.writeText(byId('email-address').value); done('Copied'); }
    catch { byId('email-address').select(); done(); }
  });
  setup.addEventListener('toggle', event => { if (event.newState === 'open') { delete form.dataset.editing; void load(); } });
  byId('whatsapp-credentials-edit').addEventListener('click', () => { form.dataset.editing = 'yes'; renderCredentials(); });
  for (const id of ['whatsapp-webhook-url', 'whatsapp-verify-token']) byId(id).addEventListener('focus', event => event.target.select());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const done = SylonUI.beginButton(button);
    if (!done) return;
    showError();
    try {
      summary = await api('channels/whatsapp', { method: 'POST', data: Object.fromEntries(new FormData(form)) });
      form.reset();
      delete form.dataset.editing;
      await refresh();
      done('Saved. Meta accepted these details.');
      renderCredentials();
      describe();
    } catch (failure) { done(); showError(failure.message); }
  });
  byId('whatsapp-credentials-remove').addEventListener('click', async event => {
    const done = SylonUI.beginButton(event.currentTarget);
    if (!done) return;
    showError();
    try {
      summary = await api('channels/whatsapp', { method: 'POST', data: { action: 'disconnect' } });
      await refresh();
      done('Number removed.');
      renderCredentials();
      describe();
    } catch (failure) { done(); showError(failure.message); }
  });
  return { refresh() { describe(); describeEmail(); } };
}
