// Dates from every feature in one list: overdue and coming up, filtered by reach on the server.
import { button, element, formatDay, dayDistance } from './record-sections.js';

const pages = { contact: 'people', listing: 'listings', deal: 'deals', appointment: 'calendar' };
const hideFor = [['', 'Hide for…'], ['1', '1 day'], ['7', '1 week'], ['30', '30 days']];

export function setupReminders({ api, openMember }) {
  const list = document.getElementById('reminder-list');
  const summary = document.getElementById('reminder-summary');
  const overview = document.getElementById('overview-reminders');
  const nav = document.getElementById('reminders-nav');
  let request = 0;

  async function hide(key, days) {
    await api('reminders', { method: 'POST', data: { key, days } });
    await load();
  }

  function item(row) {
    const entry = element('li', 'reminder-row');
    const personal = row.recordType === 'member' || row.recordType === 'agency';
    const page = row.page || pages[row.recordType];
    const link = element(page ? 'a' : 'button', 'record');
    if (page) link.href = '#' + page + '/' + encodeURIComponent(row.recordId);
    else {
      link.type = 'button';
      link.addEventListener('click', () => openMember(personal && row.recordType === 'member' ? { id: row.recordId, name: row.recordName } : undefined));
    }
    const main = element('span', 'record-main');
    main.append(element('span', 'record-title', row.title), element('span', 'record-detail', [row.recordName, formatDay(row.due)].join(' · ')));
    const status = element('span', 'record-status', row.days < 0 ? 'Overdue' : 'Due ' + dayDistance(row.due));
    link.append(main, status);
    const snooze = element('select', 'reminder-hide');
    snooze.setAttribute('aria-label', 'Hide ' + row.title);
    snooze.append(...hideFor.map(([value, text]) => new Option(text, value)));
    snooze.addEventListener('change', async () => {
      const days = Number(snooze.value);
      snooze.disabled = true;
      try {
        await hide(row.key, days);
        SylonUI.toast('Reminder hidden.', { action: { label: 'Undo', onClick: () => hide(row.key, 0).catch(problem => SylonUI.toast(problem.message)) } });
      } catch (problem) { summary.textContent = problem.message; summary.hidden = false; snooze.disabled = false; snooze.value = ''; }
    });
    entry.append(link, snooze);
    return entry;
  }

  async function load() {
    const current = ++request;
    summary.hidden = false;
    summary.textContent = 'Loading reminders…';
    try {
      const data = await api('reminders');
      if (current !== request) return;
      list.replaceChildren(...data.rows.map(item));
      summary.textContent = 'Nothing is coming up.';
      summary.hidden = Boolean(data.rows.length);
      count(data.enabled ? data.rows.length : undefined);
    } catch (problem) {
      if (current === request) summary.textContent = problem.message;
    }
  }

  // Undefined means no feature has dates: nothing about reminders shows.
  function count(total) {
    nav.hidden = total === undefined;
    overview.hidden = !total;
    overview.querySelector('a').textContent = total === 1 ? '1 date needs your attention' : total + ' dates need your attention';
  }

  return { load, count, navigate(page) { if (page === 'reminders') void load(); } };
}
