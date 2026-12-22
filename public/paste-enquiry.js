// Reads a pasted WhatsApp message or portal email on this computer and picks out what it can, for the person to check.
// Nothing is sent anywhere and nothing is saved.
const email = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi;
// Addresses that send enquiries on someone's behalf.
const automated = /^(no-?reply|do-?not-?reply|notifications?|leads?|enquir(y|ies)|info|mailer)@|@([\w-]+\.)*(property24|privateproperty)\.co/i;
// A South African number, or one written with a country code. Never part of a longer run of digits.
const phone = /(?<![\w+/=.-])\(?(?:(?:(?:\+27|0027|27)[ \t()-]{0,3}(?:0[ \t()-]{0,2})?|0[ \t()-]{0,3})[1-8]\d(?:[ \t()-]{0,2}\d){7}|\+(?!27)[1-9]\d(?:[ \t()-]{0,2}\d){6,12})(?![\d-])/g;
// Something typed like a phone number with a digit missing or too many. A date such as 05-01-2027 is not one.
const nearlyPhone = /(?<![\w+/=.-])(?!\d\d[ -]\d\d[ -]\d{4}(?!\d))(?:(?:\+27|0027)[ \t()-]{0,3}(?:0[ \t()-]{0,2})?|0[ \t()-]{0,3})[1-8](?:[ \t()-]{0,2}\d){6,10}(?![\d/-])/g;
// "[10:15, 22/12/2026] Name: text", "[2026/12/22, 10:15] Name: text" and "22/12/2026, 10:15 - Name: text".
const whatsappLine = /^(?:\[[^\]\n]*\d{1,2}[:h]\d{2}[^\]\n]*\]|\d{1,4}[/-]\d{1,2}[/-]\d{1,4},? \d{1,2}[:h]\d{2}(?::\d{2})?(?: ?[ap]\.?m\.?)? -)\s*([^:\n]{1,60}):\s?/i;

const labels = {
  name: 'name|full name|your name|contact name|client name|enquirer',
  from: 'from',
  first: 'first ?name',
  last: 'surname|last ?name',
  phone: 'phone|phone number|cell|cell ?number|cell ?phone|mobile|mobile number|telephone|tel|contact number|contact no\\.?|whatsapp',
  email: 'e-?mail|e-?mail address'
};

function labelled(lines, kind) {
  const exact = new RegExp('^(?:' + labels[kind] + ')\\s*(?:[:\\t]|\\s-\\s)\\s*(.*)$', 'i');
  const alone = new RegExp('^(?:' + labels[kind] + ')\\s*:?$', 'i');
  for (const [index, line] of lines.entries()) {
    const match = exact.exec(line);
    if (match?.[1].trim()) return match[1].trim();
    // Some portal emails put the label on one line and the answer on the next.
    if ((match || alone.test(line)) && kind !== 'name' && kind !== 'from') return lines[index + 1]?.trim() ?? '';
  }
  return '';
}

function cleanName(value) {
  const name = String(value ?? '').replace(/<[^>]*>/g, '').replace(email, '').replace(/["'*_~]/g, '').replace(/\s+/g, ' ').trim();
  return name.length >= 2 && name.length <= 60 && /\p{L}/u.test(name) && !/\d|@|:\/\//.test(name) &&
    !/property ?24|private ?property|no-?reply/i.test(name) ? name : '';
}

function introduced(text) {
  const word = "\\p{Lu}[\\p{L}'-]+";
  const said = new RegExp("(?:[Mm]y name is|[Mm]y name's|[Ii] am|[Ii]'m|[Ii]’m|[Tt]his is)\\s+(" + word + '(?:[ \\t]+' + word + '){0,2})', 'u').exec(text);
  const signed = new RegExp('(?:[Rr]egards|[Tt]hanks|[Tt]hank you|[Cc]heers)[,.!]?[ \\t]*\\n+[ \\t]*(' + word + '(?:[ \\t]+' + word + '){0,2})[ \\t]*(?=\\n|$)', 'u').exec(text);
  const found = said?.[1] ?? signed?.[1] ?? '';
  return /^(Interested|Looking|Writing|Keen|The|Very|Also|Just|Not|Good|Hi|Hello)\b/.test(found) ? '' : cleanName(found);
}

const digitsOf = value => value.replace(/\D/g, '').replace(/^(0027|27|0)/, '');

const plain = value => String(value).toLowerCase().replace(/\s+/g, ' ').trim();

// One listing that the message clearly points to, by its Property24 reference or its name. Two is no answer.
function listingIn(text, listings) {
  const haystack = plain(text);
  const byLink = listings.filter(row => {
    const reference = /(\d{6,})\/?(?:\?.*)?$/.exec(row.property24Url ?? '')?.[1];
    return reference && new RegExp('(?<!\\d)' + reference + '(?!\\d)').test(haystack);
  });
  if (byLink.length) return byLink.length === 1 ? byLink[0] : null;
  const byName = listings.filter(row => {
    const title = plain(row.title ?? '');
    if (title.length < 6) return false;
    const at = haystack.indexOf(title);
    return at >= 0 && !/[\p{L}\p{N}]/u.test(haystack[at - 1] ?? '') && !/[\p{L}\p{N}]/u.test(haystack[at + title.length] ?? '');
  });
  // "12 Oak Road" inside "12 Oak Road, Unit 3" is the same mention: keep the longest.
  const longest = byName.filter(row => !byName.some(other => other !== row && plain(other.title).includes(plain(row.title)) && plain(other.title) !== plain(row.title)));
  return longest.length === 1 ? longest[0] : null;
}

export function readEnquiry(raw, listings = []) {
  const text = String(raw ?? '').slice(0, 12000).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u00a0\u202f]/g, ' ').replace(/\r\n?/g, '\n');
  const lines = text.split('\n').map(line => line.replace(/^[\s>*•|]+/, '').replace(/\*(\s*:?)\s*/g, '$1 ').replace(/[ ]+$/, ''));
  const sender = lines.map(line => whatsappLine.exec(line)?.[1]?.replace(/^~\s*/, '').trim()).find(Boolean) ?? '';

  const full = [labelled(lines, 'first'), labelled(lines, 'last')].filter(Boolean).join(' ');
  const name = cleanName(full) || cleanName(labelled(lines, 'name')) || cleanName(labelled(lines, 'from')) || cleanName(sender) || introduced(text);

  const addresses = (labelled(lines, 'email').match(email) ?? []).concat(text.match(email) ?? []);
  const address = addresses.find(value => !automated.test(value))?.toLowerCase() ?? '';

  // Dates and times in a WhatsApp export are not numbers to phone.
  const body = lines.map(line => line.replace(whatsappLine, '')).join('\n');
  const numbers = [labelled(lines, 'phone'), sender, body].flatMap(value => value.match(phone) ?? []);
  const number = numbers[0]?.trim() ?? '';
  const others = [...new Set(numbers.map(digitsOf))].length - 1;

  // Shown and filled in as typed, so a slip in the message is corrected instead of lost.
  const incompletePhone = number ? '' : [labelled(lines, 'phone'), body].flatMap(value => value.match(nearlyPhone) ?? [])[0]?.trim() ?? '';

  const listing = listingIn(text, listings);
  return {
    name, phone: number, incompletePhone, email: address, listingId: listing?.id ?? '', listing: listing?.title ?? '',
    otherNumbers: Math.max(0, others),
    found: Boolean(name || number || incompletePhone || address || listing)
  };
}
