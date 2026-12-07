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
    renderCredentials();
  }

  byId('inbox-channels').addEventListener('click', async () => { dialog.showModal(); byId('channels-title').focus(); await load(); });
  byId('channels-close').addEventListener('click', () => dialog.close());
  byId('channel-whatsapp').addEventListener('click', () => { dialog.close(); byId('whatsapp-setup').click(); });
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
  return { refresh: describe };
}
