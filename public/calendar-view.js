import { node } from './crm.js';

const byId = id => document.getElementById(id);
const formatter = options => new Intl.DateTimeFormat('en-ZA', { timeZone: 'UTC', ...options });
const monthFormat = formatter({ month: 'long', year: 'numeric' });
const dayFormat = formatter({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const weekDayFormat = formatter({ weekday: 'short', day: 'numeric' });
const rangeStart = formatter({ day: 'numeric', month: 'short' });
const rangeEnd = formatter({ day: 'numeric', month: 'short', year: 'numeric' });
const weekDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const firstDate = '2000-01-01';
const lastDate = '2099-12-31';

const dateObject = key => new Date(key + 'T12:00:00Z');
const dateKey = date => date.toISOString().slice(0, 10);
const makeDate = (year, month, day) => new Date(Date.UTC(year, month, day, 12));
function offsetDays(date, days) {
  return makeDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
}
function monday(date) {
  return offsetDays(date, -((date.getUTCDay() + 6) % 7));
}
function shiftMonth(date, by) {
  const start = makeDate(date.getUTCFullYear(), date.getUTCMonth() + by, 1);
  const end = makeDate(start.getUTCFullYear(), start.getUTCMonth() + 1, 0);
  return makeDate(start.getUTCFullYear(), start.getUTCMonth(), Math.min(date.getUTCDate(), end.getUTCDate()));
}

export function setupCalendar({ openAppointment }) {
  const view = byId('calendar-content');
  const header = byId('calendar-period');
  const newAppointment = byId('agenda-add');
  const controls = [...document.querySelectorAll('[data-calendar-mode]')];
  let mode = 'month';
  let selected;
  let today;
  let events = new Map();

  function eventControl(event, compact = false) {
    const label = event.title;
    const detail = [event.time || 'All day', event.status !== 'Scheduled' ? event.status : '', event.kind].filter(Boolean).join(' · ');
    const control = event.href ? node('a') : node('button');
    if (event.href) control.href = event.href;
    else {
      control.type = 'button';
      control.addEventListener('click', () => {
        selected = event.date;
        openAppointment(event);
      });
    }
    control.className = 'calendar-event';
    control.dataset.status = event.status;
    control.dataset.calendarFocus = event.id;
    if (compact) control.setAttribute('aria-label', label + ', ' + detail);
    const shortDetail = [event.time || 'All day', event.status !== 'Scheduled' ? event.status : ''].filter(Boolean).join(' · ');
    control.append(node('span', label, 'calendar-event-title'), node('span', compact ? shortDetail : detail, 'calendar-event-note'));
    return control;
  }

  function eventList(key) {
    const entries = events.get(key) ?? [];
    if (!entries.length) return node('p', 'Nothing scheduled.', 'empty calendar-empty');
    const list = node('ul', '', 'calendar-events');
    for (const event of entries) {
      const item = node('li');
      item.append(eventControl(event));
      list.append(item);
    }
    return list;
  }

  function schedule(date, week = false) {
    const key = dateKey(date);
    const section = node('section', '', week ? 'calendar-week-day' : 'calendar-day');
    const heading = node('h3', (week ? weekDayFormat : dayFormat).format(date));
    heading.id = 'calendar-date-' + key;
    if (key === today) heading.setAttribute('aria-current', 'date');
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading, eventList(key));
    return section;
  }

  function month(date) {
    const first = makeDate(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const last = makeDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 0);
    const start = monday(first);
    const end = offsetDays(monday(last), 6);
    const section = node('div', '', 'calendar-month');
    const names = node('div', '', 'calendar-weekdays');
    for (const day of weekDays) {
      const label = node('span', day.slice(0, 3));
      label.title = day;
      names.append(label);
    }
    section.append(names);
    const grid = node('div', '', 'calendar-month-grid');
    for (let current = start; current <= end; current = offsetDays(current, 1)) {
      const key = dateKey(current);
      const entries = events.get(key) ?? [];
      const cell = node('div', '', 'calendar-month-day');
      cell.toggleAttribute('data-outside-month', current.getUTCMonth() !== date.getUTCMonth());
      const control = node('button', String(current.getUTCDate()), 'calendar-date');
      control.type = 'button';
      control.disabled = key < firstDate || key > lastDate;
      control.dataset.calendarFocus = key;
      control.setAttribute('aria-pressed', String(selected === key));
      control.setAttribute('aria-label', dayFormat.format(current) + ', ' + entries.length + (entries.length === 1 ? ' event' : ' events'));
      if (key === today) control.setAttribute('aria-current', 'date');
      control.addEventListener('click', () => {
        selected = key;
        render();
      });
      cell.append(control);
      if (entries.length) cell.append(node('span', String(entries.length), 'calendar-event-count'));
      for (const event of entries.slice(0, 2)) cell.append(eventControl(event, true));
      if (entries.length > 2) cell.append(node('span', '+' + (entries.length - 2) + ' more', 'calendar-extra'));
      grid.append(cell);
    }
    section.append(grid, schedule(date));
    return section;
  }

  function render() {
    if (!selected || byId('agenda-title').closest('[data-view]').hidden) return;
    const focus = view.contains(document.activeElement) && document.activeElement.dataset.calendarFocus;
    const date = dateObject(selected);
    const start = monday(date);
    let content;
    if (mode === 'day') {
      header.textContent = dayFormat.format(date);
      content = eventList(selected);
    } else if (mode === 'week') {
      const end = offsetDays(start, 6);
      header.textContent = rangeStart.format(start) + ' – ' + rangeEnd.format(end);
      content = node('div', '', 'calendar-week-grid');
      for (let day = 0; day < 7; day++) content.append(schedule(offsetDays(start, day), true));
    } else {
      header.textContent = monthFormat.format(date);
      content = month(date);
    }
    view.replaceChildren(content);
    if (focus) view.querySelector('[data-calendar-focus="' + CSS.escape(focus) + '"]')?.focus({ preventScroll: true });
    byId('calendar-prev').disabled = nextDate(-1) < firstDate;
    byId('calendar-next').disabled = nextDate(1) > lastDate;
  }

  function nextDate(direction) {
    const date = dateObject(selected);
    return dateKey(mode === 'month' ? shiftMonth(date, direction) : offsetDays(date, direction * (mode === 'week' ? 7 : 1)));
  }

  function goTo(date) {
    if (date < firstDate || date > lastDate) return;
    selected = date;
    render();
  }
  byId('calendar-prev').addEventListener('click', () => { if (selected) goTo(nextDate(-1)); });
  byId('calendar-next').addEventListener('click', () => { if (selected) goTo(nextDate(1)); });
  byId('calendar-today').addEventListener('click', () => { if (today) goTo(today); });
  for (const control of controls) control.addEventListener('click', () => {
    mode = control.dataset.calendarMode;
    for (const item of controls) item.setAttribute('aria-pressed', String(item === control));
    render();
  });
  newAppointment.addEventListener('click', () => openAppointment({ date: selected }));

  return {
    goTo,
    render,
    update(state) {
      if (!state.overview?.today) return;
      today = state.overview.today;
      selected ??= today;
      newAppointment.disabled = false;
      const logged = state.conversations.filter(row => row.followUp).map(row => ({
        id: 'logged-' + row.id, title: row.contact, kind: row.nextAction || 'Conversation follow-up',
        date: row.followUp, status: 'Scheduled', href: '#inbox/logged/' + row.id
      }));
      events = new Map();
      for (const event of [...state.calendar, ...logged].sort((a, b) =>
        (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title))) {
        if (!events.has(event.date)) events.set(event.date, []);
        events.get(event.date).push(event);
      }
      render();
    }
  };
}
