// How someone on an enquiry or contact may be reached from a button (Call, WhatsApp, Email). The server decides: an
// empty value means the page must not offer that channel.
import { normalizePhone } from './contacts.mjs';
import { HttpError } from './listing-details.mjs';
import { isListed } from './marketing.mjs';
import { writes } from './permissions.mjs';

const none = note => ({ call: '', whatsapp: '', email: '', note });

function normalized(value) {
  try { return normalizePhone(value); }
  catch (error) { if (error instanceof HttpError) return ''; throw error; }
}

// WhatsApp needs the country code. Only a number that already carries one, or a ten digit South African number, is
// turned into that form; anything else is left to the person.
export function whatsappDigits(value) {
  const given = String(value ?? '').replace(/[\s().-]/g, '');
  if (!/^(\+|00|0\d{9}$)/.test(given)) return '';
  const number = normalized(given);
  if (number.startsWith('+27') && !/^\+27[1-9]\d{8}$/.test(number)) return '';
  return number.slice(1);
}

export function reachFor(state, actor, { contact, phones = [], emails = [] }) {
  if (!writes(actor)) return none('');
  const numbers = [...new Set([...phones, ...contact?.phones ?? []].filter(Boolean))];
  const addresses = [...new Set([...emails, ...contact?.emails ?? []].filter(Boolean))];
  // The same person saved twice must not be a way round what they asked for.
  const known = numbers.map(normalized).filter(Boolean);
  const people = state.contacts.filter(row => row.id === contact?.id || (!row.mergedInto &&
    (row.phones.some(value => known.includes(value)) || row.emails.some(value => addresses.includes(value)))));
  const values = [...known, ...addresses, ...people.flatMap(row => [...row.phones, ...row.emails])];
  if (values.some(value => isListed(state, value))) return none('On the do-not-contact list, so calling, WhatsApp and email are not offered.');
  const ids = new Set(people.map(row => row.id));
  if ((state.marketingPermissions ?? []).some(row => ids.has(row.id) && row.status === 'declined')) {
    return none('Marketing permission was declined, so calling, WhatsApp and email are not offered.');
  }
  const blocked = new Set(people.flatMap(row => row.blockedChannels ?? []));
  const number = numbers.find(value => /^\+?\d{3,15}$/.test(normalized(value)));
  const offered = {
    call: number && !blocked.has('Phone') ? normalized(number) : '',
    whatsapp: !blocked.has('WhatsApp') ? numbers.map(whatsappDigits).find(Boolean) ?? '' : '',
    email: !blocked.has('Email') ? addresses[0] ?? '' : ''
  };
  const refused = [numbers.length && blocked.has('Phone') && 'calls', numbers.length && blocked.has('WhatsApp') && 'WhatsApp',
    addresses.length && blocked.has('Email') && 'email'].filter(Boolean);
  return { ...offered, note: refused.length ? 'Asked not to be contacted by ' + refused.join(' or ') + '.' : '' };
}
