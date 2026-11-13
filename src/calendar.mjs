import { HttpError } from './listing-details.mjs';
import { validDate } from './overview.mjs';

export function calendarEvent(data, workspace, id) {
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!title || title.length > 120) throw new HttpError(400, 'Enter an appointment title of 1 to 120 characters.');
  const { date, time, duration, kind, status, listingId = '', conversationId = '' } = data;
  if (!validDate(date) || date < '2000-01-01' || date > '2099-12-31' ||
      typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new HttpError(400, 'Choose a valid date and time in South Africa.');
  }
  if (!Number.isInteger(duration) || duration < 15 || duration > 480) throw new HttpError(400, 'Choose a duration from 15 to 480 minutes.');
  if (!['Viewing', 'Follow-up'].includes(kind) || !['Scheduled', 'Completed', 'Cancelled'].includes(status)) {
    throw new HttpError(400, 'Choose a valid appointment type and status.');
  }
  if (typeof listingId !== 'string' || (listingId && !workspace.listings.some(row => row.id === listingId))) {
    throw new HttpError(400, 'Choose a listing from your workspace.');
  }
  if (typeof conversationId !== 'string' || (conversationId && !workspace.conversations.some(row => row.id === conversationId))) {
    throw new HttpError(400, 'Choose a conversation from your workspace.');
  }
  const previous = workspace.calendar.find(row => row.id === id);
  return { id, title, date, time, duration, kind, status, listingId, conversationId, updatedAt: new Date().toISOString(),
    completedAt: previous?.completedAt ?? '', completedOwnerId: previous?.completedOwnerId ?? '',
    sequence: previous ? (previous.sequence ?? 0) + 1 : 0 };
}

function escapeText(value) {
  return value.replaceAll('\\', '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/([,;])/g, '\\$1');
}

function fold(line) {
  let output = '';
  let bytes = 0;
  for (const character of line) {
    const length = Buffer.byteLength(character);
    if (bytes + length > 75) {
      output += '\r\n ';
      bytes = 1;
    }
    output += character;
    bytes += length;
  }
  return output;
}

function timestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export function calendarFile(event) {
  const start = new Date(event.date + 'T' + event.time + ':00+02:00');
  const end = new Date(start.getTime() + event.duration * 60_000);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Sylon Systems//Workspace calendar//EN',
    'BEGIN:VEVENT', 'UID:' + event.id + '@sylon', 'SEQUENCE:' + event.sequence,
    'DTSTAMP:' + timestamp(new Date(event.updatedAt)),
    'DTSTART:' + timestamp(start), 'DTEND:' + timestamp(end),
    'SUMMARY:' + escapeText(event.title), 'STATUS:' + (event.status === 'Cancelled' ? 'CANCELLED' : 'CONFIRMED'),
    'END:VEVENT', 'END:VCALENDAR', ''
  ].map(fold).join('\r\n');
}
