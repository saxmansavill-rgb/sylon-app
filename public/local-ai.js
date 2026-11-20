export function setupLocalAI({ api, onStatus, openPreferences }) {
  const byId = id => document.getElementById(id);
  const section = byId('local-ai-settings');
  const address = byId('local-ai-address');
  const model = byId('local-ai-model');
  const connect = byId('local-ai-connect');
  const refresh = byId('local-ai-refresh');
  const disconnect = byId('local-ai-disconnect');
  const shortcut = byId('assistant-connection');
  const error = byId('local-ai-error');
  const controls = [address, model, connect, refresh, disconnect];
  let desktop = false;
  let pending = false;

  function render(status) {
    byId('local-ai-status').textContent = status.connected ? 'Connected · ' + status.model :
      status.enabled ? 'Local AI needs attention. Check LM Studio and test the connection.' :
      'Local AI is off. Saved records and reply templates are available.';
    shortcut.textContent = status.enabled ? 'AI connection' : 'Connect local AI';
    disconnect.hidden = !status.enabled;
    connect.querySelector('.sylon-btn__label').textContent = status.enabled ? 'Test connection' : 'Connect and test';
    connect.disabled = pending || !model.value;
  }

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  async function run(button, operation, success) {
    if (!desktop || pending) return;
    const done = SylonUI.beginButton(button);
    if (!done) return;
    pending = true;
    controls.forEach(control => { control.disabled = true; });
    showError();
    byId('local-ai-status').textContent = button === connect ? 'Testing the model. Loading a model for the first time can take a minute…' : 'Checking the connection…';
    try {
      await operation();
      done(success);
    } catch (failure) {
      showError(failure.message);
      byId('local-ai-status').textContent = 'Connection check failed. Your saved workspace is available.';
      done();
    } finally {
      pending = false;
      controls.forEach(control => { control.disabled = false; });
      connect.disabled = !model.value;
    }
  }

  async function load() {
    const status = await api('assistant/connection?address=' + encodeURIComponent(address.value.trim()));
    const selected = model.value;
    const available = status.models ?? [];
    const preferred = available.find(row => row.id === status.model) ?? available.find(row => row.id === selected) ??
      available.find(row => row.id === 'google/gemma-4-12b') ?? available.find(row => row.loaded) ?? available[0];
    model.replaceChildren(...available.map(row => {
      const option = document.createElement('option');
      option.value = row.id;
      option.textContent = row.name;
      return option;
    }));
    if (!available.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No local models found';
      model.append(option);
    }
    model.value = preferred?.id ?? '';
    render(status);
    showError(status.discoveryError || status.error);
    onStatus(status);
  }

  refresh.addEventListener('click', () => run(refresh, load, 'Local models refreshed.'));
  connect.addEventListener('click', () => {
    const data = { action: 'connect', baseUrl: address.value.trim(), model: model.value };
    void run(connect, async () => {
      const status = await api('assistant/connection', { method: 'POST', data });
      render(status);
      onStatus(status);
    }, 'Sylon AI connected.');
  });
  disconnect.addEventListener('click', () => run(disconnect, async () => {
    const status = await api('assistant/connection', { method: 'POST', data: { action: 'disconnect' } });
    render(status);
    onStatus(status);
  }, 'Local AI disconnected.'));
  model.addEventListener('change', () => { connect.disabled = pending || !model.value; });
  shortcut.addEventListener('click', () => {
    openPreferences();
    section.scrollIntoView({ block: 'nearest' });
    byId('local-ai-title').focus({ preventScroll: true });
  });
  byId('appearance-dialog').addEventListener('toggle', event => {
    if (desktop && event.newState === 'open' && !pending) void run(refresh, load, 'Local models refreshed.');
  });

  return {
    setSession(session) {
      desktop = session.mode === 'desktop';
      section.hidden = !desktop;
      shortcut.hidden = !desktop;
      if (desktop) void run(refresh, async () => {
        const status = await api('assistant/connection');
        address.value = status.baseUrl;
        await load();
      }, 'Local model connection checked.');
    },
    update(status) {
      if (desktop && status && !pending) render(status);
    }
  };
}
