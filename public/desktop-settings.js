export function setupDesktopSettings({ api, changed }) {
  const byId = id => document.getElementById(id);
  const button = byId('demo-data-add');
  const status = byId('demo-data-status');
  const error = byId('demo-data-error');
  let desktop = false;
  let pending = false;
  let loaded = false;
  let request = 0;

  function render(data) {
    loaded = data.loaded === true;
    const labels = { listings: 'listings', contacts: 'contacts', leads: 'enquiries', conversations: 'inbox conversations', tasks: 'tasks', calendar: 'appointments', deals: 'deals' };
    const counts = Object.entries(labels).filter(([key]) => Number.isInteger(data.counts?.[key])).map(([key, label]) => data.counts[key] + ' ' + label);
    status.textContent = data.removed ? 'Demo records removed. The ones you changed or used were kept.'
      : loaded ? 'Demo records added' + (counts.length ? ': ' + counts.join(', ') + '.' : '.') : 'No demo dataset has been added to this workspace.';
    button.disabled = loaded || pending;
    button.querySelector('.sylon-btn__label').textContent = loaded ? 'Demo records added' : 'Add demo records';
  }

  async function load() {
    if (!desktop || pending) return;
    const epoch = ++request;
    try {
      const [demo, app] = await Promise.all([api('demo-data'), api('desktop/status')]);
      if (epoch !== request || pending) return;
      render(demo);
      byId('desktop-version').textContent = app.version ? 'Sylon Systems ' + app.version : 'Local Sylon Systems build';
      byId('desktop-update-state').textContent = app.updates.reason;
      error.hidden = true;
    } catch (failure) {
      if (epoch !== request || pending) return;
      error.textContent = failure.message;
      error.hidden = false;
    }
  }

  button.addEventListener('click', async () => {
    if (!desktop || pending || loaded) return;
    const done = SylonUI.beginButton(button);
    if (!done) return;
    pending = true;
    request++;
    let saved = false;
    error.hidden = true;
    status.textContent = 'Adding the fictional agency records…';
    try {
      const result = await api('demo-data', { method: 'POST', data: { action: 'add' } });
      render(result);
      saved = true;
      done('Demo records added.');
      await changed();
    } catch (failure) {
      if (!saved) { done(); status.textContent = 'Could not finish adding demo records. Try again.'; }
      else status.textContent = 'Demo records were added. Refresh the workspace to see them.';
      error.textContent = failure.message;
      error.hidden = false;
    } finally { pending = false; button.disabled = loaded; }
  });
  byId('appearance-dialog').addEventListener('toggle', event => {
    if (event.newState === 'open') void load();
  });

  return { setSession(session) {
    desktop = session.mode === 'desktop';
    byId('desktop-preferences').hidden = !desktop;
    if (desktop) void load();
  } };
}
