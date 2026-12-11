// Preferences → Notifications (F3): which events notify this member, quiet hours, and a test notification.
// The Sylon desktop app on Windows and Mac shows them natively, also while its window is closed to the tray.
export function setupNotificationSettings({ api }) {
  const byId = id => document.getElementById(id);
  const section = byId('notification-settings');
  const status = byId('notification-status');
  const list = byId('notification-events');
  const quiet = byId('notification-quiet');
  const start = byId('notification-quiet-start');
  const end = byId('notification-quiet-end');
  const save = byId('notification-save');
  const test = byId('notification-test');
  const error = byId('notification-error');
  const desktop = Boolean(window.sylonDesktop?.notifications);
  let enabled = false;
  let request = 0;

  function describe(data) {
    const apps = !data.desktopApps ? 'No desktop app is connected for you yet.' : data.desktopApps === 1 ? '1 desktop app is connected for you.' : data.desktopApps + ' desktop apps are connected for you.';
    status.textContent = (desktop
      ? 'This desktop app shows notifications, also while its window is closed to the tray. '
      : 'Notifications appear in the Sylon desktop app on Windows and Mac, also while it is closed to the tray. ') + apps;
  }

  function render(data) {
    list.replaceChildren(...data.types.map(type => {
      const label = document.createElement('label');
      label.className = 'lead-checkbox';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = type.id;
      input.checked = data.events[type.id] !== false;
      label.append(input, ' ' + type.label);
      return label;
    }));
    quiet.checked = data.quiet.enabled;
    start.value = data.quiet.start;
    end.value = data.quiet.end;
    syncQuiet();
    describe(data);
  }

  function syncQuiet() { start.disabled = end.disabled = !quiet.checked; }
  function fail(failure) { error.textContent = failure.message; error.hidden = false; }

  async function load() {
    if (!enabled) return;
    const epoch = ++request;
    try {
      const data = await api('notifications/settings');
      if (epoch !== request) return;
      render(data);
      error.hidden = true;
    } catch (failure) { if (epoch === request) fail(failure); }
  }

  quiet.addEventListener('change', syncQuiet);
  save.addEventListener('click', async () => {
    const done = SylonUI.beginButton(save);
    if (!done) return;
    error.hidden = true;
    request++;
    try {
      const events = Object.fromEntries([...list.querySelectorAll('input[type=checkbox]')].map(input => [input.name, input.checked]));
      const data = await api('notifications/settings', { method: 'POST', data: { events, quiet: { enabled: quiet.checked, start: start.value, end: end.value } } });
      render(data);
      await window.sylonDesktop?.alertsChanged?.().catch(() => {});
      done('Notification settings saved.');
    } catch (failure) { done(); fail(failure); }
  });
  test.addEventListener('click', async () => {
    const done = SylonUI.beginButton(test);
    if (!done) return;
    error.hidden = true;
    try {
      const result = await api('notifications/test', { method: 'POST', data: {} });
      describe(result);
      done(result.desktopApps ? 'Test sent. It shows when Sylon is in the background.' : 'Test saved, but no desktop app is connected for you.');
    } catch (failure) { done(); fail(failure); }
  });
  byId('appearance-dialog').addEventListener('toggle', event => { if (event.newState === 'open') void load(); });

  return { setSession(session) {
    enabled = session?.mode === 'pilot';
    section.hidden = !enabled;
  } };
}
