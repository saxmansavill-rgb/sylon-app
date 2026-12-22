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

// `answering`: they sent an open enquiry. Answering it is not marketing, so a declined permission or the do-not-contact
// list does not hide the buttons; it limits them to that answer (`answerOnly`). A channel they blocked stays blocked.
export const answering = lead => lead?.kind === 'enquiry' && lead.status === 'open' && !lead.deletedAt;

export function reachFor(state, actor, { contact, phones = [], emails = [], answering: answer = false }) {
  if (!writes(actor)) return none('');
  const numbers = [...new Set([...phones, ...contact?.phones ?? []].filter(Boolean))];
  const addresses = [...new Set([...emails, ...contact?.emails ?? []].filter(Boolean))];
  // The same person saved twice must not be a way round what they asked for.
  const known = numbers.map(normalized).filter(Boolean);
  const people = state.contacts.filter(row => row.id === contact?.id || (!row.mergedInto &&
    (row.phones.some(value => known.includes(value)) || row.emails.some(value => addresses.includes(value)))));
  const values = [...known, ...addresses, ...people.flatMap(row => [...row.phones, ...row.emails])];
  const ids = new Set(people.map(row => row.id));
  const limit = values.some(value => isListed(state, value)) ? 'On the do-not-contact list'
    : (state.marketingPermissions ?? []).some(row => ids.has(row.id) && row.status === 'declined') ? 'Marketing permission was declined' : '';
  if (limit && !answer) return none(limit + ', so calling, WhatsApp and email are not offered.');
  const blocked = new Set(people.flatMap(row => row.blockedChannels ?? []));
  const number = numbers.find(value => /^\+?\d{3,15}$/.test(normalized(value)));
  const offered = {
    call: number && !blocked.has('Phone') ? normalized(number) : '',
    whatsapp: !blocked.has('WhatsApp') ? numbers.map(whatsappDigits).find(Boolean) ?? '' : '',
    email: !blocked.has('Email') ? addresses[0] ?? '' : ''
  };
  const refused = [numbers.length && blocked.has('Phone') && 'calls', numbers.length && blocked.has('WhatsApp') && 'WhatsApp',
    addresses.length && blocked.has('Email') && 'email'].filter(Boolean);
  const notes = [limit && limit + '. Answer this enquiry, and send nothing else.',
    refused.length && 'Asked not to be contacted by ' + refused.join(' or ') + '.'].filter(Boolean);
  return { ...offered, note: notes.join(' '), ...(limit ? { answerOnly: true } : {}) };
}
