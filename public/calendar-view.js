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
const minutesPerDay = 24 * 60;
const localClock = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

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

const minutesOf = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeText = minutes => [Math.floor(minutes / 60), minutes % 60].map(part => String(part).padStart(2, '0')).join(':');

function nowInJohannesburg() {
  const { year, month, day, hour, minute } = Object.fromEntries(localClock.formatToParts().map(part => [part.type, part.value]));
  return { date: year + '-' + month + '-' + day, minute: Number(hour) * 60 + Number(minute) };
}

function groupOverlaps(entries) {
  const groups = [];
  let groupEnd = -1;
  let lanes;
  for (const entry of [...entries].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (entry.start >= groupEnd) {
      lanes = [];
      groups.push({ entries: [], lanes });
    }
    const available = lanes.findIndex(end => end <= entry.start);
    const lane = available === -1 ? lanes.length : available;
    lanes[lane] = entry.end;
    groupEnd = Math.max(groupEnd, entry.end);
    groups.at(-1).entries.push({ ...entry, lane });
  }
  return groups.flatMap(group => group.entries.map(entry => ({ ...entry, laneCount: group.lanes.length })));
}

// The calendar loads the appointments and logged follow-ups for the dates it shows (and a week either side), not
// the agency's whole calendar, and loads them again when the workspace changes.
export function setupCalendar({ api, openAppointment, filters }) {
  const view = byId('calendar-content');
  // One agent's calendar, or everyone's in reach with a colour each (F7). The choice is remembered per person.
  const agentSelect = byId('calendar-agent');
  const legend = byId('calendar-legend');
  let agent = '';
  const ready = filters ? filters.load().then(() => {
    agent = filters.fill(agentSelect, filters.get('calendar').agent);
    showLegend();
  }) : Promise.resolve();

  function showLegend() {
    const people = filters?.agents() ?? [];
    legend.hidden = people.length < 2;
    legend.replaceChildren(...people.filter(row => !agent || row.id === agent).map(row => {
      const item = node('li', row.name);
      item.style.setProperty('--agent-colour', filters.colour(row.id));
      return item;
    }));
  }
  agentSelect.addEventListener('change', () => {
    agent = agentSelect.value;
    loaded = undefined;
    stale = true;
    showLegend();
    filters?.save('calendar', { agent });
    render(true);
  });
  const header = byId('calendar-period');
  const newAppointment = byId('agenda-add');
  const controls = [...document.querySelectorAll('[data-calendar-mode]')];
  let mode = 'week';
  let selected;
  let today;
  let events = new Map();
  let timed = new Map();
  let loaded;
  let stale = true;
  let truncated = false;
  let loading = 0;

  function wantedRange() {
    const date = dateObject(selected);
    if (mode !== 'month') {
      const start = monday(date);
      return [offsetDays(start, -7), offsetDays(start, 13)].map(dateKey);
    }
    const first = makeDate(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const last = makeDate(date.getUTCFullYear(), date.getUTCMonth() + 1, 0);
    return [offsetDays(monday(first), -1), offsetDays(monday(last), 6)].map(dateKey);
  }

  function index({ rows, followUps }) {
    const logged = followUps.map(row => ({
      id: 'logged-' + row.id, title: row.contact, kind: row.nextAction || 'Conversation follow-up',
      date: row.followUp, status: 'Scheduled', href: '#inbox/logged/' + row.id
    }));
    events = new Map();
    timed = new Map();
    for (const event of [...rows, ...logged].sort((a, b) =>
      (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title))) {
      if (!events.has(event.date)) events.set(event.date, []);
      events.get(event.date).push(event);
      if (event.time && event.duration) {
        const start = minutesOf(event.time);
        const end = start + event.duration;
        if (!timed.has(event.date)) timed.set(event.date, []);
        timed.get(event.date).push({ event, start, end: Math.min(end, minutesPerDay) });
        if (end > minutesPerDay) {
          const next = dateKey(offsetDays(dateObject(event.date), 1));
          if (!timed.has(next)) timed.set(next, []);
          timed.get(next).push({ event, start: 0, end: end - minutesPerDay });
        }
      }
    }
  }

  function eventControl(event, compact = false, date = event.date, timeRange) {
    const label = event.title;
    const detail = [timeRange || event.time || 'All day', event.status !== 'Scheduled' ? event.status : '', event.kind,
      event.ownerId && (filters?.agents().length ?? 0) > 1 ? filters.name(event.ownerId) : ''].filter(Boolean).join(' · ');
    const control = event.href ? node('a') : node('button');
    if (event.href) control.href = event.href;
    else {
      control.type = 'button';
      control.addEventListener('click', () => {
        selected = date;
        openAppointment(event);
      });
    }
    control.className = 'calendar-event';
    const colour = event.ownerId ? filters?.colour(event.ownerId) : '';
    if (colour) {
      control.classList.add('has-agent');
      control.style.setProperty('--agent-colour', colour);
    }
    control.dataset.status = event.status;
    control.dataset.calendarFocus = event.id;
    if (compact) control.setAttribute('aria-label', label + ', ' + detail);
    const shortDetail = [timeRange || event.time || 'All day', event.status !== 'Scheduled' ? event.status : ''].filter(Boolean).join(' · ');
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

  function schedule(date) {
    const key = dateKey(date);
    const section = node('section', '', 'calendar-day');
    const heading = node('h3', dayFormat.format(date));
    heading.id = 'calendar-date-' + key;
    if (key === today) heading.setAttribute('aria-current', 'date');
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading, eventList(key));
    return section;
  }

  function timeline(dates) {
    const scroller = node('div', '', 'calendar-timeline');
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', dates.length === 1 ? 'Day schedule, all 24 hours' : 'Week schedule, all 24 hours');
    scroller.style.setProperty('--calendar-days', dates.length);
    if (dates.length > 1) scroller.dataset.week = '';
    const headings = node('div', '', 'calendar-timeline-head');
    const days = node('div', '', 'calendar-timeline-grid');
    const hours = node('div', '', 'calendar-hour-axis');
    const timeLabel = node('div', 'SAST', 'calendar-time-zone');
    timeLabel.append(node('small', 'All day'));
    headings.append(timeLabel);
    days.append(hours);
    for (let hour = 0; hour < 24; hour++) {
      const label = node('span', timeText(hour * 60), 'calendar-hour-label');
      hours.append(label);
    }
    for (const date of dates) {
      const key = dateKey(date);
      const head = node('div', '', 'calendar-timeline-heading');
      const title = node('h3', weekDayFormat.format(date));
      title.id = 'timeline-date-' + key;
      if (key === today) title.setAttribute('aria-current', 'date');
      head.append(title);
      const allDay = node('div', '', 'calendar-all-day');
      for (const event of (events.get(key) ?? []).filter(event => !event.time)) allDay.append(eventControl(event, true));
      head.append(allDay);
      headings.append(head);

      const column = node('section', '', 'calendar-time-column');
      column.dataset.date = key;
      column.toggleAttribute('data-weekend', [0, 6].includes(date.getUTCDay()));
      column.setAttribute('aria-labelledby', title.id);
      column.addEventListener('click', event => {
        if (event.target !== column || key < firstDate || key > lastDate) return;
        const bounds = column.getBoundingClientRect();
        const start = Math.max(0, Math.min(1425, Math.floor((event.clientY - bounds.top) / bounds.height * 96) * 15));
        selected = key;
        openAppointment({ date: key, time: timeText(start) });
      });
      for (const item of groupOverlaps(timed.get(key) ?? [])) {
        const range = timeText(item.start) + '–' + timeText(item.end);
        const block = eventControl(item.event, true, key, range);
        block.classList.add('calendar-time-block');
        block.dataset.calendarFocus = key + '/' + item.event.id;
        if (item.end - item.start < 30) block.lastElementChild.hidden = true;
        block.title = item.event.title + ' · ' + range;
        block.style.setProperty('--event-top', item.start / minutesPerDay * 100 + '%');
        block.style.setProperty('--event-height', (item.end - item.start) / minutesPerDay * 100 + '%');
        block.style.setProperty('--event-left', item.lane / item.laneCount * 100 + '%');
        block.style.setProperty('--event-width', 100 / item.laneCount + '%');
        column.append(block);
      }
      days.append(column);
    }
    scroller.append(headings, days);
    return scroller;
  }

  function setCurrentTime(scroller, clock = nowInJohannesburg()) {
    const column = scroller.querySelector('[data-date="' + clock.date + '"]');
    const previous = scroller.querySelector('.calendar-now');
    if (previous && previous.parentElement !== column) previous.remove();
    if (!column) return;
    const line = column.querySelector('.calendar-now') ?? node('div', '', 'calendar-now');
    line.style.top = clock.minute / minutesPerDay * 100 + '%';
    line.replaceChildren(node('span', timeText(clock.minute)));
    line.setAttribute('role', 'img');
    line.setAttribute('aria-label', 'Current time ' + timeText(clock.minute));
    if (!line.parentElement) column.append(line);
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

  function render(resetScroll = false) {
    if (!selected || byId('agenda-title').closest('[data-view]').hidden) return;
    const [from, to] = wantedRange();
    const covered = loaded && loaded.from <= from && loaded.to >= to;
    if (covered) draw(resetScroll);
    if (covered && !stale) return;
    const request = ++loading;
    ready.then(() => api('calendar?' + new URLSearchParams({ from, to, ...(agent ? { agent } : {}) }))).then(data => {
      if (request !== loading) return;
      index(data);
      loaded = { from, to };
      stale = false;
      truncated = data.truncated;
      if (selected && !byId('agenda-title').closest('[data-view]').hidden) draw(covered ? false : resetScroll);
    }).catch(error => {
      if (request === loading && !covered) view.replaceChildren(node('p', 'Could not load the calendar. ' + error.message, 'empty calendar-empty'));
    });
  }

  function draw(resetScroll) {
    const oldTimeline = view.querySelector('.calendar-timeline');
    const previousScroll = oldTimeline && [oldTimeline.scrollLeft, oldTimeline.scrollTop];
    const focus = view.contains(document.activeElement) && document.activeElement.dataset.calendarFocus;
    const date = dateObject(selected);
    const start = monday(date);
    let content;
    if (mode === 'day') {
      header.textContent = dayFormat.format(date);
      content = timeline([date]);
    } else if (mode === 'week') {
      const end = offsetDays(start, 6);
      header.textContent = rangeStart.format(start) + ' – ' + rangeEnd.format(end);
      content = timeline(Array.from({ length: 7 }, (_, index) => offsetDays(start, index)));
    } else {
      header.textContent = monthFormat.format(date);
      content = month(date);
    }
    if (truncated) header.textContent += ' · too many entries to show them all';
    view.replaceChildren(content);
    if (mode !== 'month') {
      const clock = nowInJohannesburg();
      setCurrentTime(content, clock);
      if (previousScroll && !resetScroll) {
        content.scrollTo(...previousScroll);
      } else {
        const startAt = selected === clock.date ? Math.max(0, clock.minute - 120) : 8 * 60;
        const starts = (timed.get(selected) ?? []).filter(item => item.event.status === 'Scheduled').map(item => item.start);
        const minute = Math.min(startAt, Math.max(0, Math.min(...starts) - 60));
        const column = content.querySelector('[data-date="' + selected + '"]');
        const left = mode === 'week' && column ? column.offsetLeft - (content.clientWidth - column.offsetWidth) / 2 : 0;
        content.scrollTo(Math.max(0, left), content.querySelector('.calendar-timeline-grid').offsetHeight * minute / minutesPerDay);
      }
    }
    if (focus) view.querySelector('[data-calendar-focus="' + CSS.escape(focus) + '"]')?.focus({ preventScroll: true });
    byId('calendar-prev').disabled = nextDate(-1) < firstDate;
    byId('calendar-next').disabled = nextDate(1) > lastDate;
  }

  setInterval(() => {
    const visible = view.querySelector('.calendar-timeline');
    if (visible && !document.hidden && visible.getClientRects().length) setCurrentTime(visible);
  }, 30_000);

  function nextDate(direction) {
    const date = dateObject(selected);
    return dateKey(mode === 'month' ? shiftMonth(date, direction) : offsetDays(date, direction * (mode === 'week' ? 7 : 1)));
  }

  function goTo(date) {
    if (date < firstDate || date > lastDate) return;
    const changed = selected !== date;
    selected = date;
    render(changed);
  }
  byId('calendar-prev').addEventListener('click', () => { if (selected) goTo(nextDate(-1)); });
  byId('calendar-next').addEventListener('click', () => { if (selected) goTo(nextDate(1)); });
  byId('calendar-today').addEventListener('click', () => {
    if (today) {
      selected = today;
      render(true);
    }
  });
  for (const control of controls) control.addEventListener('click', () => {
    mode = control.dataset.calendarMode;
    for (const item of controls) item.setAttribute('aria-pressed', String(item === control));
    render(true);
  });
  newAppointment.addEventListener('click', () => openAppointment({ date: selected }));

  return {
    goTo,
    render: () => render(),
    update(state) {
      if (!state.overview?.today) return;
      today = state.overview.today;
      selected ??= today;
      newAppointment.disabled = false;
      stale = true;
      render();
    }
  };
}
