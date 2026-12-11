const byId = id => document.getElementById(id);
const node = (tag, name, text) => {
  const element = document.createElement(tag);
  if (name) element.className = name;
  if (text) element.textContent = text;
  return element;
};

export function setupAlertCentre({ api, changed, live }) {
  const trigger = byId('header-alerts');
  const panel = byId('alerts-popover');
  const list = byId('alerts-rows');
  const summary = byId('alerts-summary');
  const error = byId('alerts-error');
  const errorBox = byId('alerts-error-box');
  const retry = byId('alerts-retry');
  const clear = byId('alerts-clear');
  const refreshButton = byId('alerts-refresh');
  const toasts = byId('alerts-toasts');
  let rows = [];
  let total = 0;
  let loaded = false;
  let pending = false;
  let request = 0;
  let loading;
  let active = false;
  let lastRendered;
  let mutationError = false;
  let failedWrite;
  const isOpen = () => panel.matches(':popover-open');

  function position() {
    if (!isOpen()) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) { close(false); return; }
    const top = Math.max(12, rect.bottom + 8);
    panel.style.setProperty('--alerts-top', top + 'px');
    const onLeft = rect.left < innerWidth / 2;
    panel.style.setProperty('--alerts-left', onLeft ? Math.max(12, rect.left) + 'px' : 'auto');
    panel.style.setProperty('--alerts-right', onLeft ? 'auto' : Math.max(12, innerWidth - rect.right) + 'px');
    panel.style.setProperty('--alerts-height', Math.max(100, innerHeight - top - 12) + 'px');
  }
  function feedback(message = '', preserve = false) {
    error.textContent = message; errorBox.hidden = !message; mutationError = preserve;
    retry.hidden = !failedWrite;
  }
  function count() {
    const badge = byId('alerts-count');
    badge.hidden = total === 0;
    badge.textContent = total > 99 ? '99+' : String(total);
    trigger.setAttribute('aria-label', total ? 'Alerts, ' + total + ' unread' : 'Alerts');
    clear.disabled = pending || Boolean(failedWrite) || !total;
    refreshButton.disabled = pending;
    summary.textContent = !loaded ? 'Checking your work…' : !total ? 'You’re caught up.' :
      total + (total === 1 ? ' alert' : ' alerts') + (total > rows.length ? ' · Showing the first ' + rows.length : '');
  }
  function render(data) {
    rows = data.rows ?? [];
    total = data.total ?? rows.length;
    loaded = true;
    count();
    const signature = JSON.stringify(rows);
    if (signature === lastRendered) return;
    lastRendered = signature;
    const focused = document.activeElement;
    const hadFocus = list.contains(focused);
    const focusedId = focused?.closest('[data-alert-id]')?.dataset.alertId;
    const action = focused?.dataset.alertAction;
    list.replaceChildren(...rows.map(item => {
      const row = node('li', 'alert-row');
      row.dataset.alertId = item.id;
      row.dataset.priority = item.priority;
      const heading = node('div', 'alert-row-heading');
      const text = node('div', 'alert-row-copy');
      text.append(node('span', 'alert-kind', item.label), node('strong', '', item.detail));
      const dismiss = node('button', 'sylon-btn button alert-dismiss', '×');
      dismiss.type = 'button';
      dismiss.dataset.alertAction = 'dismiss';
      dismiss.setAttribute('aria-label', 'Dismiss ' + item.label + ' for ' + item.detail);
      dismiss.addEventListener('click', () => mutate('dismiss', { id: item.id }, dismiss));
      heading.append(text, dismiss);
      const actions = node('div', 'alert-row-actions');
      const open = node('a', 'sylon-btn button secondary', 'Open record');
      open.href = '#' + item.page + '/' + encodeURIComponent(item.recordId);
      open.dataset.alertAction = 'open';
      open.addEventListener('click', () => close(false));
      actions.append(open);
      if (item.canSnooze) {
        const snooze = node('button', 'sylon-btn button secondary alert-snooze', 'Remind tomorrow');
        snooze.type = 'button';
        snooze.dataset.alertAction = 'snooze';
        snooze.addEventListener('click', () => mutate('snooze', { id: item.id, version: item.version }, snooze));
        actions.append(snooze);
      }
      row.append(heading, actions);
      return row;
    }));
    if (hadFocus && !focused.isConnected) {
      const replacement = [...list.children].find(row => row.dataset.alertId === focusedId)?.querySelector('[data-alert-action="' + action + '"]') ??
        list.querySelector('[data-alert-action="open"]') ?? byId('alerts-title');
      replacement.focus({ preventScroll: true });
    }
    setBusy();
  }
  function setBusy() {
    list.querySelectorAll('button').forEach(button => { button.disabled = pending || Boolean(failedWrite); });
    retry.disabled = pending;
    count();
  }
  function moveToasts(open) {
    if (open) {
      document.querySelectorAll('body > .sylon-toasts [data-alert-toast]').forEach(toast => toasts.append(toast));
    } else if (toasts.children.length) {
      let host = document.querySelector('body > .sylon-toasts');
      if (!host) {
        host = node('div', 'sylon-toasts');
        host.setAttribute('role', 'status');
        host.setAttribute('aria-live', 'polite');
        document.body.append(host);
      }
      host.append(...toasts.children);
    }
  }
  function notify(message, token) {
    const host = isOpen() ? toasts : undefined;
    SylonUI.toast(message, { host, ...(token ? { action: { label: 'Undo', onClick: () => mutate('undo', { token }) } } : {}) });
    const parent = host ?? document.querySelector('body > .sylon-toasts');
    if (parent?.lastElementChild) parent.lastElementChild.dataset.alertToast = '';
  }
  async function refresh({ clearError = false } = {}) {
    if (!active || pending) return;
    if (loading) return loading;
    const epoch = request;
    loading = (async () => {
      try {
        const data = await api('work-alerts');
        if (epoch !== request || pending) return;
        render(data);
        if (!mutationError || (clearError && !failedWrite)) feedback();
        return true;
      } catch (failure) {
        if (epoch === request && !pending && !mutationError) feedback(failure.message);
        return false;
      }
      finally { loading = undefined; }
    })();
    return loading;
  }
  async function mutate(action, data, button, repeated) {
    if (!active || pending || (failedWrite && !repeated)) return;
    const done = button && SylonUI.beginButton(button);
    if (button && !done) return;
    const previous = { rows, total };
    const payload = repeated ?? { ...data, action, requestId: SylonUI.newKey(), issuedAt: new Date().toISOString() };
    let saved = false;
    pending = true;
    request++;
    feedback();
    if (action === 'clear') render({ rows: [], total: 0 });
    if (action === 'dismiss' || action === 'snooze') render({ rows: rows.filter(row => row.id !== data.id), total: Math.max(0, total - 1) });
    setBusy();
    try {
      const result = await api('work-alerts', { method: 'POST', data: payload });
      saved = true;
      failedWrite = undefined;
      feedback();
      render(result);
      done?.(action === 'snooze' ? 'Reminder moved to tomorrow.' : 'Alerts updated.');
      const message = action === 'clear' ? 'Cleared ' + result.changed + (result.changed === 1 ? ' alert.' : ' alerts.') :
        action === 'snooze' ? 'Task reminder moved to tomorrow.' : action === 'undo' ?
          result.changed ? 'Alert action undone.' : 'The work changed; there is nothing to restore.' : 'Alert dismissed.';
      notify(message, result.undoToken);
      if (action === 'snooze' || action === 'undo') await changed();
    } catch (failure) {
      if (!saved) {
        done?.();
        if (!failure.status || failure.status >= 500) failedWrite = { action, data, payload };
        else failedWrite = undefined;
        render(previous);
        feedback(failure.message, true);
        notify(failedWrite ? 'Could not update alerts. Retry is available.' : failure.message);
      } else feedback('The alert was updated. Refresh the workspace to see its latest state.', true);
    } finally {
      pending = false;
      setBusy();
      // Discard any poll started before the write, then request current data.
      await loading;
      void refresh();
    }
  }
  function open() {
    if (!active || document.querySelector('dialog:modal')) return;
    if (!isOpen()) panel.showPopover();
    position();
    moveToasts(true);
    byId('alerts-title').focus({ preventScroll: true });
    void refresh();
  }
  function close(restore = true) {
    if (isOpen()) panel.hidePopover();
    if (restore) trigger.focus({ preventScroll: true });
  }
  panel.addEventListener('toggle', () => {
    const open = isOpen();
    trigger.setAttribute('aria-expanded', String(open));
    moveToasts(open);
    if (open) {
      position();
      byId('alerts-title').focus({ preventScroll: true });
      void refresh();
    }
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
  });
  document.addEventListener('focusin', event => {
    if (isOpen() && !panel.contains(event.target) && event.target !== trigger) close(false);
  });
  document.addEventListener('click', event => {
    if (event.target.closest('a[href="#alerts"]')) { event.preventDefault(); open(); }
  });
  clear.addEventListener('click', () => mutate('clear', {}, clear));
  retry.addEventListener('click', () => {
    if (failedWrite) void mutate(failedWrite.action, failedWrite.data, retry, failedWrite.payload);
  });
  refreshButton.addEventListener('click', async () => {
    const done = SylonUI.beginButton(refreshButton);
    if (!done) return;
    const succeeded = await refresh({ clearError: true });
    done(succeeded ? 'Alerts refreshed.' : undefined);
  });
  window.addEventListener('resize', position);
  window.addEventListener('scroll', position, { passive: true });
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  return {
    open,
    refresh,
    setSession() {
      active = true;
      void refresh();
      setInterval(() => { if (!document.hidden && (live?.pollDue('alerts') ?? true)) void refresh(); }, 15000);
      live?.onChange(topics => { if (topics.has('alerts') && !document.hidden) void refresh(); });
    }
  };
}
