export function setupHostedAI({ api, onStatus = () => {}, openPreferences }) {
  const form = document.getElementById('appearance-form');
  if (!form) return { setSession() {}, update() {} };
  const section = document.createElement('section');
  section.id = 'hosted-ai-settings';
  section.className = 'local-ai-settings';
  section.hidden = true;
  section.setAttribute('aria-labelledby', 'hosted-ai-title');
  section.innerHTML = `
    <div><h3 id="hosted-ai-title" tabindex="-1">Cloud AI</h3><p class="form-note">Use Sylon without downloading a model. Selected facts you can access are sent to OpenAI. Excluded and unapproved chats stay out.</p></div>
    <p id="hosted-ai-status" class="form-note" role="status">Checking the connection…</p>
    <p class="form-note">Model: GPT-6 Luna · Low-cost answers and drafts. Your API key stays on the Sylon server.</p>
    <label class="field" id="hosted-ai-key-label">OpenAI API key<input id="hosted-ai-key" type="password" autocomplete="off" spellcheck="false" maxlength="512" placeholder="Enter an API key" aria-describedby="hosted-ai-key-hint"></label>
    <p id="hosted-ai-key-hint" class="form-note"></p>
    <div class="fields">
      <label class="field">Monthly AI limit (US$)<input id="hosted-ai-budget" type="number" min="0.05" max="10" step="0.01" value="5" inputmode="decimal"></label>
      <label class="field">Daily request limit<input id="hosted-ai-daily" type="number" min="1" max="100" step="1" value="50" inputmode="numeric"></label>
    </div>
    <p id="hosted-ai-usage" class="form-note"></p>
    <p class="form-note">These app limits use conservative cost estimates, including connection tests. They are separate from your OpenAI billing limit.</p>
    <div class="local-ai-actions">
      <button id="hosted-ai-connect" class="sylon-btn button secondary" type="button"><span class="sylon-btn__label">Connect and test</span></button>
      <button id="hosted-ai-limits" class="sylon-btn button secondary" type="button"><span class="sylon-btn__label">Save limits</span></button>
      <button id="hosted-ai-disconnect" class="sylon-btn button secondary" type="button" hidden><span class="sylon-btn__label">Disconnect</span></button>
    </div>
    <p id="hosted-ai-error" class="notice error" role="alert" hidden></p>
    <p class="form-note">Connecting sends a small test prompt without workspace records. Questions and drafts use allowed saved facts only. Review answers and send drafts yourself.</p>`;
  const local = document.getElementById('local-ai-settings');
  if (local) local.after(section);
  else form.querySelector('.editor-actions')?.before(section);
  const shortcut = document.createElement('button');
  shortcut.type = 'button';
  shortcut.className = 'sylon-btn button secondary';
  shortcut.textContent = 'Cloud AI settings';
  shortcut.hidden = true;
  document.getElementById('assistant-title')?.closest('.page-heading')?.append(shortcut);
  const byId = id => document.getElementById('hosted-ai-' + id);
  const key = byId('key');
  const budget = byId('budget');
  const daily = byId('daily');
  const connect = byId('connect');
  const saveLimits = byId('limits');
  const disconnect = byId('disconnect');
  const error = byId('error');
  const controls = [key, budget, daily, connect, saveLimits, disconnect];
  let manager = false;
  let pending = false;
  let state;
  let sessionGeneration = 0;

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }
  function updateButtons() {
    controls.forEach(control => { control.disabled = pending || !state; });
    key.disabled = pending || !state || state.canSaveKey === false;
    connect.disabled = pending || !state || (!state.hasKey && !key.value.trim()) ||
      (!state.canSaveKey && !state.hasKey);
    saveLimits.disabled = pending || !state;
  }
  function render(value, replaceLimits = false) {
    state = { ...state, ...value };
    byId('status').textContent = state.connected ? 'Connected · GPT-6 Luna' :
      state.enabled ? 'Cloud AI needs attention. Test the connection or check its usage limit.' : 'Cloud AI is off.';
    connect.querySelector('.sylon-btn__label').textContent = state.enabled ? 'Test connection' : 'Connect and test';
    disconnect.hidden = !state.enabled;
    if (replaceLimits) {
      budget.value = String(state.monthlyBudgetUsd ?? 5);
      daily.value = String(state.dailyLimit ?? 50);
    }
    byId('key-hint').textContent = !state.canSaveKey ? state.keyOnServer ?
      'The API key is managed on the server. Connect and test uses that key.' :
      'The server needs its private AI storage key before an API key can be saved.' : state.hasKey ?
      'A key is already configured. Leave this blank to keep it, or enter a replacement.' :
      'Create a funded OpenAI API key, then enter it here. A ChatGPT subscription does not include API usage.';
    if (state.usage) byId('usage').textContent =
      'Estimated this month: $' + Number(state.usage.estimatedCostUsd ?? 0).toFixed(3) +
      ' of $' + Number(state.monthlyBudgetUsd ?? 5).toFixed(2) + '.';
    updateButtons();
  }
  async function load() {
    const epoch = sessionGeneration;
    const value = await api('assistant/hosted-connection');
    if (manager && epoch === sessionGeneration) render(value, true);
  }
  async function run(button, data, message) {
    if (!manager || pending) return;
    if (data.action !== 'disconnect' && (!budget.reportValidity() || !daily.reportValidity())) return;
    const done = SylonUI.beginButton(button);
    if (!done) return;
    const epoch = sessionGeneration;
    pending = true;
    showError();
    updateButtons();
    byId('status').textContent = data.action === 'connect' ? 'Testing the AI connection…' : 'Saving AI settings…';
    try {
      const value = await api('assistant/hosted-connection', { method: 'POST', data });
      if (!manager || epoch !== sessionGeneration) return done();
      key.value = '';
      render(value, true);
      onStatus({ provider: value.provider, model: value.model, hosted: true, local: false,
        enabled: value.enabled, connected: value.connected, busy: value.busy, error: value.error });
      done(message);
    } catch (failure) {
      if (manager && epoch === sessionGeneration) {
        showError(failure.message);
        byId('status').textContent = 'Cloud AI settings could not be saved. Your records remain available.';
      }
      done();
    } finally {
      // Do not retain a replacement credential after a failed or interrupted save.
      key.value = '';
      pending = false;
      updateButtons();
    }
  }
  const chosenLimits = () => ({ monthlyBudgetUsd: Number(budget.value), dailyLimit: Number(daily.value) });
  connect.addEventListener('click', () => run(connect, { action: 'connect', apiKey: key.value.trim(), ...chosenLimits() }, 'Cloud AI connected.'));
  saveLimits.addEventListener('click', () => run(saveLimits, { action: 'limits', ...chosenLimits() }, 'AI limits saved.'));
  disconnect.addEventListener('click', () => run(disconnect, { action: 'disconnect' }, 'Cloud AI disconnected.'));
  key.addEventListener('input', updateButtons);
  shortcut.addEventListener('click', () => {
    openPreferences();
    section.scrollIntoView({ block: 'nearest' });
    byId('title').focus({ preventScroll: true });
  });
  document.getElementById('appearance-dialog')?.addEventListener('toggle', event => {
    if (event.newState === 'closed') key.value = '';
    if (event.newState === 'open' && manager && !pending) void load().catch(failure => showError(failure.message));
  });
  return {
    setSession(session) {
      sessionGeneration++;
      manager = session.mode === 'desktop' || session.mode === 'pilot' && Boolean(session.account) &&
        ['owner', 'admin'].includes(session.workspace?.role);
      section.hidden = shortcut.hidden = !manager;
      key.value = '';
      state = undefined;
      updateButtons();
      if (manager) void load().catch(failure => showError(failure.message));
    },
    update(value) {
      if (manager && value?.hosted && !pending) render(value);
    }
  };
}
