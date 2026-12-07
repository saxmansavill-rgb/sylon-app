// "Configure your AI": one place to choose no AI, a local model (LM Studio) or your own API key.
// Only one is active at a time, and the choice can be changed whenever you like.
export function setupAIConfig({ api, getWorkspace, refresh }) {
  const byId = id => document.getElementById(id);
  const dialog = byId('ai-dialog');
  const current = byId('ai-current');
  const error = byId('ai-error');
  const choices = [...dialog.querySelectorAll('input[name="ai-choice"]')];
  const panels = { none: byId('ai-panel-none'), local: byId('ai-panel-local'), key: byId('ai-panel-key') };
  const key = byId('ai-key');
  const budget = byId('ai-key-budget');
  let hosted = null;
  let manager = false;
  let deviceAI = false;

  const choice = () => choices.find(input => input.checked)?.value;
  const showError = (message = '') => { error.textContent = message; error.hidden = !message; };
  function show(value) {
    for (const [name, panel] of Object.entries(panels)) panel.hidden = name !== value;
    for (const input of choices) input.checked = input.value === value;
  }
  function active() {
    const status = getWorkspace()?.brainStatus ?? {};
    if (hosted?.enabled || (status.hosted && status.enabled)) return 'key';
    if (status.local && status.enabled) return 'local';
    return 'none';
  }
  function describe() {
    const status = getWorkspace()?.brainStatus ?? {};
    const mode = active();
    const text = mode === 'key' ? 'Using your API key · ' + (hosted?.model ?? status.model ?? 'OpenAI') + (hosted && !hosted.connected ? ' · needs attention' : '') :
      mode === 'local' ? 'Using a local model · ' + (status.model ?? 'LM Studio') + (status.connected ? '' : ' · needs attention') :
      'No AI. Sylon uses saved records and reply templates.';
    current.textContent = text;
    const preference = byId('ai-preference-status');
    if (preference) preference.textContent = text;
    return mode;
  }
  async function load() {
    hosted = manager ? await api('assistant/hosted-connection').catch(() => null) : null;
    return describe();
  }
  async function quietly(path, data) { try { await api(path, { method: 'POST', data }); } catch { /* already off */ } }
  async function run(button, task, success) {
    const done = SylonUI.beginButton(button);
    if (!done) return;
    showError();
    try { await task(); await refresh(); await load(); done(success); }
    catch (failure) { done(); showError(failure.message); }
  }

  byId('ai-use-none').addEventListener('click', event => run(event.currentTarget, async () => {
    if (manager && hosted?.enabled) await api('assistant/hosted-connection', { method: 'POST', data: { action: 'disconnect' } });
    const status = getWorkspace()?.brainStatus ?? {};
    if (deviceAI && status.local && status.enabled) await quietly('assistant/connection', { action: 'disconnect' });
  }, 'AI turned off.'));

  byId('ai-key-connect').addEventListener('click', event => {
    const value = key.value.trim();
    if (!value && !hosted?.hasKey) { showError('Enter your OpenAI API key.'); key.focus(); return; }
    void run(event.currentTarget, async () => {
      await api('assistant/hosted-connection', { method: 'POST', data: { action: 'connect', ...(value ? { apiKey: value } : {}),
        monthlyBudgetUsd: Number(budget.value || 5), dailyLimit: hosted?.dailyLimit ?? 50 } });
      key.value = '';
      if (deviceAI) await quietly('assistant/connection', { action: 'disconnect' });
    }, 'API key connected.');
  });

  for (const input of choices) input.addEventListener('change', () => { showError(); show(input.value); });
  byId('ai-close').addEventListener('click', () => dialog.close());
  byId('ai-preference-open')?.addEventListener('click', () => { byId('appearance-dialog')?.close(); open(); });

  async function open() {
    showError();
    key.value = '';
    dialog.showModal();
    byId('ai-title').focus();
    show(await load());
    if (hosted?.monthlyBudgetUsd) budget.value = hosted.monthlyBudgetUsd;
  }

  return {
    open,
    setSession(session) {
      manager = session.mode === 'desktop' || (session.mode === 'pilot' && ['owner', 'admin'].includes(session.workspace?.role));
      deviceAI = session.mode === 'desktop' || Boolean(window.sylonLocalAI && session.mode === 'pilot');
      const [, local, apiKey] = choices;
      local.disabled = !deviceAI;
      apiKey.disabled = !manager;
      byId('ai-local-note').textContent = deviceAI ? 'Free and private. Runs on this computer with LM Studio.' : 'Needs the Sylon desktop app on a Mac or Windows computer.';
      byId('ai-key-note').textContent = manager ? (session.mode === 'pilot' ? 'Your team’s OpenAI key. Allowed facts are sent to OpenAI to answer.' : 'Your own OpenAI key. Allowed facts are sent to OpenAI to answer.') :
        'Your team owner can add an API key for everyone.';
      void load().catch(() => {});
    },
    // A local model was just connected on this device: switch the API key off so only one AI answers.
    async localChanged(status) {
      if (status?.local && status.enabled && manager && hosted?.enabled) {
        await quietly('assistant/hosted-connection', { action: 'disconnect' });
        await refresh();
      }
      describe();
    }
  };
}
