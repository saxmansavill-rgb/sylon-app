// Forwarded email → enquiry. Agents forward their enquiry mail (Gmail, Outlook, portal alerts)
// to their team's private Sylon address; Resend receives it and calls our signed webhook.
import { createHmac, timingSafeEqual } from 'node:crypto';

const fiveMinutes = 300;

// Resend signs webhooks the Svix way: HMAC-SHA256 over "id.timestamp.body" with the whsec_ key.
export function verifyResendSignature(secret, headers, raw, now = Date.now()) {
  const id = headers['svix-id'], stamp = headers['svix-timestamp'], signature = headers['svix-signature'];
  if (typeof secret !== 'string' || !secret.startsWith('whsec_')) return false;
  if (typeof id !== 'string' || typeof stamp !== 'string' || typeof signature !== 'string' || !/^\d{1,12}$/.test(stamp)) return false;
  if (Math.abs(now / 1000 - Number(stamp)) > fiveMinutes) return false;
  const key = Buffer.from(secret.slice(6), 'base64');
  const expected = createHmac('sha256', key).update(id + '.' + stamp + '.').update(raw).digest();
  return signature.split(' ').some(part => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) return false;
    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6]|table|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
      if (code[0] !== '#') return entities[code.toLowerCase()] ?? match;
      const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return value > 0 && value < 0x110000 ? String.fromCodePoint(value) : '';
    })
    .replace(/[ \u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// "Jane Doe" <jane@example.com> → { name, email }
export function mailbox(value) {
  const text = String(value ?? '').trim();
  const angle = /^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(text);
  if (angle) return { name: angle[1].trim().replace(/^"|"$/g, '').trim().slice(0, 100), email: angle[2].toLowerCase() };
  const bare = /([^\s<>"]+@[^\s<>"]+)/.exec(text);
  return { name: '', email: bare ? bare[1].toLowerCase() : '' };
}

const labels = {
  name: ['name', 'full name', 'your name', 'contact name', 'client name', 'buyer name', 'customer name'],
  email: ['email', 'e-mail', 'email address', 'e-mail address', 'your email'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'cell', 'cellphone', 'cell number', 'cellphone number', 'contact number', 'telephone', 'tel', 'whatsapp'],
  listing: ['listing id', 'listing number', 'listing reference', 'listing ref', 'property id', 'property reference', 'property ref', 'web reference', 'web ref', 'reference', 'ref'],
  type: ['enquiry type', 'inquiry type'],
  message: ['message', 'comments', 'comment', 'enquiry', 'inquiry', 'question']
};
const labelPattern = new RegExp('^(' + Object.values(labels).flat().sort((a, b) => b.length - a.length)
  .map(label => label.replace(/[-]/g, '\\-')).join('|') + ')\\s*(?::|\\t|\\s-\\s)[\\s:\\t]*(.*)$', 'i');
const keyOf = label => Object.keys(labels).find(key => labels[key].includes(label.toLowerCase()));
const automated = /^(no-?reply|do-?not-?reply|donotreply|notifications?|mailer-daemon|postmaster|bounce[s]?|alerts?|forwarding-noreply)([+.@-]|$)/i;

function clean(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
    .map(line => line.replace(/^(\s*>)+/, '').replace(/\*\*?|__/g, '').trim());
}

function labelled(lines) {
  const fields = {};
  for (let index = 0; index < lines.length; index++) {
    const match = labelPattern.exec(lines[index]);
    if (!match) continue;
    const key = keyOf(match[1]);
    if (!key || Object.hasOwn(fields, key)) continue;
    let value = match[2].replace(/\t+/g, ' ').trim();
    if (key === 'message') {
      const rest = [];
      for (let next = index + 1; next < lines.length && rest.length < 30; next++) {
        if (labelPattern.test(lines[next]) || (!lines[next] && (value || rest.length))) break;
        if (lines[next]) rest.push(lines[next].replace(/\t+/g, ' '));
      }
      value = [value, ...rest].filter(Boolean).join('\n');
    }
    if (value) fields[key] = value;
  }
  return fields;
}

// The original sender inside a manually forwarded email (Gmail, Outlook and Apple Mail all write a From: line).
function forwardedSender(lines) {
  const start = lines.findIndex(line => /^-{2,}\s*(Forwarded message|Original Message)|^Begin forwarded message:|^From:\s.+@/i.test(line));
  if (start < 0) return null;
  for (let index = start; index < Math.min(lines.length, start + 8); index++) {
    const match = /^From:\s*(.+)$/i.exec(lines[index]);
    if (match) {
      const sender = mailbox(match[1]);
      if (sender.email) return sender;
    }
  }
  return null;
}

function guessType(...texts) {
  const text = texts.join(' ').toLowerCase();
  if (/\b(to rent|rental|to let|lease|tenant)\b/.test(text)) return 'Tenant';
  if (/\b(valuation|sell my|selling my|list my)\b/.test(text)) return 'Seller';
  if (/\b(for sale|to buy|buying|purchase|viewing|interested in)\b/.test(text)) return 'Buyer';
  return 'Other';
}

const typeOf = value => ['Buyer', 'Seller', 'Tenant', 'Landlord', 'Other'].find(type => type.toLowerCase() === String(value ?? '').trim().toLowerCase());
const firstPhone = text => /(?:\+?\d[\d ()-]{7,16}\d)/.exec(text)?.[0].replace(/[^\d+]/g, '') ?? '';

// Gmail sends a confirmation email to a new forwarding address. Surface its code instead of making an enquiry.
export function gmailConfirmation({ from, subject, text }) {
  if (mailbox(from).email !== 'forwarding-noreply@google.com') return null;
  const code = /\(#(\d{6,12})\)/.exec(subject ?? '')?.[1] ?? /Confirmation code:\s*(\d{6,12})/i.exec(text ?? '')?.[1] ?? '';
  const link = /https:\/\/(?:mail-settings\.google\.com|mail\.google\.com|isolated\.mail\.google\.com)\/[^\s<>"')]+/.exec(text ?? '')?.[0] ?? '';
  const account = /Receive Mail from\s+(\S+@\S+)/i.exec(subject ?? '')?.[1] ?? mailbox(/^(\S+@\S+) has requested/m.exec(text ?? '')?.[1]).email;
  return code || link ? { code, link: link.slice(0, 600), account: String(account ?? '').slice(0, 254) } : null;
}

// Returns the fields captureLead expects, or { unparsed } so the email lands in manager review.
export function parseInboundEmail({ from, subject = '', text = '', teamEmails = [] }) {
  const lines = clean(text);
  const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const summary = (subject ? 'Subject: ' + String(subject).slice(0, 200) + '\n\n' : '') + body;
  const unparsed = { unparsed: true, message: summary.slice(0, 2000) || 'Empty email' };
  const fields = labelled(lines);
  const type = typeOf(fields.type) ?? guessType(subject, fields.message ?? '');
  if (fields.name && (fields.email || fields.phone)) {
    return {
      name: fields.name.slice(0, 100), email: mailbox(fields.email).email || '', phone: (fields.phone ?? '').slice(0, 40),
      listingId: fields.listing?.slice(0, 100) ?? '', type, message: (fields.message ?? summary).slice(0, 2000)
    };
  }
  const sender = mailbox(from);
  const team = new Set(teamEmails.map(value => String(value).toLowerCase()));
  const original = forwardedSender(lines);
  const person = original ?? sender;
  if (!person.email || automated.test(person.email.split('@')[0]) || team.has(person.email)) return unparsed;
  return {
    name: (fields.name || person.name).slice(0, 100), email: person.email, phone: (fields.phone || firstPhone(fields.message ?? '')).slice(0, 40),
    listingId: fields.listing?.slice(0, 100) ?? '', type, message: summary.slice(0, 2000)
  };
}
