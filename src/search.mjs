// Full-text search over records held in memory. Text is folded (lower case, accents removed) and split into
// words; a search matches when every word in it starts a word in the record ("jo smi" finds "John Smith",
// "cafe" finds "Café"). A record's folded text is kept per saved record: saved records are frozen and shared
// until they change (see draft.mjs), so repeat searches only scan, and an edit re-folds just that record.

const maximumQuery = 120;
const fold = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const wordsOf = text => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

// The words of a search, at most 12, longest first so the rarest test runs first.
export function searchWords(text) {
  const words = [...new Set(wordsOf(String(text ?? '').trim().slice(0, maximumQuery)))].slice(0, 12);
  return words.sort((a, b) => b.length - a.length);
}

const caches = new Map(); // kind -> WeakMap record -> text
// " word word word" for the given values of a record; strings and arrays of strings are read, the rest ignored.
export function searchText(record, kind, values) {
  const frozen = Object.isFrozen(record);
  let cache = caches.get(kind);
  if (!cache) caches.set(kind, cache = new WeakMap());
  const known = frozen ? cache.get(record) : undefined;
  if (known !== undefined) return known;
  const parts = [];
  for (const value of values(record)) {
    if (typeof value === 'string') parts.push(value);
    else if (Array.isArray(value)) for (const item of value) if (typeof item === 'string') parts.push(item);
  }
  const text = ' ' + wordsOf(parts.join(' ')).join(' ');
  if (frozen) cache.set(record, text);
  return text;
}

// A test for records of one kind: matches(record) is true when every search word starts a word of its text.
// An empty search matches everything.
export function searcher(query, kind, values) {
  const words = searchWords(query).map(word => ' ' + word);
  if (!words.length) return () => true;
  return record => {
    const text = searchText(record, kind, values);
    return words.every(word => text.includes(word));
  };
}

// Digits of a search that looks like a phone number (at least three digits and only phone characters), else ''.
export function phoneDigits(query) {
  const text = String(query ?? '').trim().slice(0, maximumQuery);
  const digits = text.replace(/\D/g, '');
  return digits.length >= 3 && /^[+\d ().-]+$/.test(text) ? digits : '';
}

// The searched fields of each kind of record.
export const searchFields = Object.freeze({
  contacts: row => [row.name, row.phones, row.emails, row.tags, row.notes, row.area, row.source],
  listings: row => [row.title, row.area, row.status, row.description, row.reference],
  conversations: row => [row.contact, row.channel, row.nextAction, row.notes],
  threads: row => [row.contact, row.sender],
  messages: row => [row.text]
});
