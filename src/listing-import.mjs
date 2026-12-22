// Listings from a spreadsheet or another system (docs/importing.md). Nothing is fetched from any link, and anything
// that could mean two things is shown to the person instead of being guessed.
import { randomUUID } from 'node:crypto';
import { HttpError, listingDetails } from './listing-details.mjs';
import { listingTeam, saveListingAgents } from './listing-agents.mjs';
import { can } from './permissions.mjs';
import { cellOf, fixFile, headingKey, inspection, matchColumns, readTable, short, tally } from './table-import.mjs';

export const listingFields = [
  { key: 'title', label: 'Title or address', names: ['title', 'propertytitle', 'listingtitle', 'propertyname', 'property', 'listing', 'heading',
    'address', 'propertyaddress', 'streetaddress', 'name'] },
  { key: 'area', label: 'Suburb or area', names: ['suburb', 'area', 'location', 'neighbourhood', 'suburbarea'] },
  { key: 'city', label: 'City or town', names: ['city', 'town', 'cityortown', 'citytown'] },
  { key: 'price', label: 'Price', names: ['price', 'askingprice', 'listprice', 'listingprice', 'sellingprice', 'pricer', 'amount',
    'rental', 'rent', 'monthlyrental', 'monthlyrent', 'rentalprice'] },
  { key: 'offer', label: 'For sale or to let', names: ['forsaleortolet', 'saleorrental', 'salerental', 'saleorrent', 'listingtype',
    'transactiontype', 'offertype', 'offering'] },
  { key: 'status', label: 'Status', names: ['status', 'listingstatus', 'propertystatus'] },
  { key: 'bedrooms', label: 'Bedrooms', names: ['bedrooms', 'beds', 'bed', 'bedroom'] },
  { key: 'bathrooms', label: 'Bathrooms', names: ['bathrooms', 'baths', 'bath', 'bathroom'] },
  { key: 'sizeM2', label: 'Size in m²', names: ['size', 'sizem2', 'floorsize', 'floorsizem2', 'floorarea', 'm2', 'sqm', 'buildingsize'] },
  { key: 'description', label: 'Description', names: ['description', 'propertydescription', 'details', 'notes'] },
  { key: 'link', label: 'Portal link', names: ['link', 'url', 'portallink', 'portalurl', 'listinglink', 'listingurl', 'weblink',
    'property24link', 'property24url', 'p24link', 'propertylink'] }
];
const rentHeadings = new Set(['rental', 'rent', 'monthlyrental', 'monthlyrent', 'rentalprice']);
const mapHint = 'Match a title or address column, a suburb or area column and a price column.';

const looksLikeData = cells => cells.some(cell => /^(R|ZAR)?\s*\d{1,3}([ ,.\u00a0]?\d{3})+([.,]\d{2})?$/i.test(cell) || /^https?:\/\//i.test(cell));

export async function readListingFile(data) {
  const table = await readTable(data.csv, looksLikeData);
  return { table, columns: matchColumns(table.header, listingFields, data.columns) };
}
export const inspectListings = ({ table }, data) => inspection(table, listingFields, data.columns);

// Whole numbers grouped in threes by spaces, commas or full stops, or not grouped at all.
const grouped = (value, mark) => new RegExp('^\\d{1,3}(' + mark + '\\d{3})+$').test(value);

// "R 1 250 000", "1,250,000", "R1.25m", "R950k" and "R18 500 pm". Returns { price, monthly } or { problem }.
export function readPrice(cell) {
  const unclear = why => ({ problem: 'Price “' + short(cell) + '” ' + why });
  if (!cell) return { problem: 'There is no price.' };
  if (cell.length > 40) return unclear('is not an amount.');
  let text = cell.toLowerCase().replace(/[\s\u00a0\u202f']+/g, ' ').trim();
  const monthly = /\s*(pm|p\/m|p\.m\.?|per month|\/\s?month|monthly)$/.exec(text);
  if (monthly) text = text.slice(0, monthly.index);
  text = text.replace(/^(zar|r)\s?\.?\s?/, '').replace(/(,-|\.-)$/, '').trim();
  const unit = /^([\d., ]*\d)\s?(m|mil|mill|million|k|thousand)$/.exec(text);
  let amount;
  if (unit) {
    // Before m or k, one full stop or comma is a decimal mark. Three digits after it could be thousands.
    const figure = unit[1];
    if (!/^\d+([.,]\d{1,2})?$/.test(figure) && !/^\d+[.]\d{3}$/.test(figure)) return unclear('could mean more than one amount. Write it in full.');
    if (/[.,]\d{3}$/.test(figure) && unit[2].startsWith('k')) return unclear('could mean more than one amount. Write it in full.');
    amount = Math.round(Number(figure.replace(',', '.')) * (unit[2].startsWith('m') ? 1_000_000 : 1_000));
  } else {
    if (!/^\d[\d., ]*$/.test(text)) return unclear('is not an amount.');
    let whole = text, cents = '';
    const tail = /^(.*\d)([.,])(\d{1,2})$/.exec(text);
    if (tail && !tail[1].includes(tail[2])) { whole = tail[1]; cents = tail[3]; }
    const plain = /^\d+$/.test(whole) || grouped(whole, ' ') || grouped(whole, ',') || (grouped(whole, '\\.') && whole.split('.').length > 2);
    if (!plain) return unclear('could mean more than one amount. Write it in full, like 1 250 000.');
    if (cents && Number(cents)) return unclear('has cents. Write whole rand.');
    amount = Number(whole.replace(/\D/g, ''));
    if (amount && amount < 1000 && !monthly) return unclear('looks too low. Write it in full, or as R1.25m.');
  }
  if (!Number.isSafeInteger(amount) || amount > 1_000_000_000_000) return unclear('is too high.');
  return { price: amount, monthly: Boolean(monthly) };
}

const statusNames = { '': 'Draft', draft: 'Draft', active: 'Active', forsale: 'Active', tolet: 'Active', available: 'Active',
  underoffer: 'Under offer', offerpending: 'Under offer', sold: 'Sold' };
const offers = { sale: 'buy', sales: 'buy', forsale: 'buy', buy: 'buy', sell: 'buy',
  tolet: 'rent', let: 'rent', torent: 'rent', forrent: 'rent', rent: 'rent', rental: 'rent', lease: 'rent', letting: 'rent' };

const known = (words, cell) => Object.hasOwn(words, headingKey(cell)) ? words[headingKey(cell)] : undefined;

function readNumber(cell, label, unit) {
  if (!cell || /^(n\/?a|-+)$/i.test(cell)) return null;
  const text = cell.toLowerCase().replace(unit, '').trim();
  const value = grouped(text, ' ') ? Number(text.replaceAll(' ', '')) : /^\d+([.,]\d{1,2})?$/.test(text) ? Number(text.replace(',', '.')) : NaN;
  if (!Number.isFinite(value)) throw new HttpError(400, label + ' “' + short(cell) + '” is not a number.');
  return value;
}

// The web address as it is kept, or '' when it is not one.
function webLink(cell) {
  const text = /^www\./i.test(cell) ? 'https://' + cell : cell;
  if (!/^https?:\/\//i.test(text) || text.length > 2048 || /\s/.test(text)) return '';
  try {
    const url = new URL(text);
    return url.username || url.password ? '' : url.href;
  } catch { return ''; }
}
const property24 = link => {
  const url = new URL(link);
  if (!['property24.com', 'www.property24.com'].includes(url.hostname) || url.port) return '';
  url.protocol = 'https:';
  return url.href;
};
const linkKey = link => {
  const url = new URL(link);
  return url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/+$/, '').toLowerCase();
};
const note = 'Portal link: ';
function linksOf(listing) {
  const kept = [listing.property24Url, ...String(listing.description ?? '').split('\n').filter(line => line.startsWith(note)).map(line => line.slice(note.length))];
  return kept.map(value => value && webLink(value)).filter(Boolean).map(linkKey);
}
const placeKey = (title, area) => [title, area].map(value => String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).join('|');

function readRow(row, columns, header) {
  const cell = key => cellOf(row, columns, key);
  const oneLine = key => cell(key).replace(/\s+/g, ' ');
  const title = oneLine('title');
  const city = oneLine('city');
  const suburb = oneLine('area');
  const area = !city || headingKey(suburb).includes(headingKey(city)) ? suburb : suburb ? suburb + ', ' + city : city;
  if (!title) throw new HttpError(400, 'There is no title or address.');
  if (title.length > 120) throw new HttpError(400, 'The title is longer than 120 characters.');
  if (!area) throw new HttpError(400, 'There is no suburb or area.');
  if (area.length > 120) throw new HttpError(400, 'The suburb or area is longer than 120 characters.');
  const price = readPrice(cell('price'));
  if (price.problem) throw new HttpError(400, price.problem);
  const status = known(statusNames, cell('status'));
  if (!status || (cell('status') && !headingKey(cell('status')))) {
    throw new HttpError(400, 'Status “' + short(cell('status')) + '” is not one of Draft, Active, Under offer, Sold.');
  }
  let offer = known(offers, cell('offer'));
  if (cell('offer') && !offer) throw new HttpError(400, '“' + short(cell('offer')) + '” does not say for sale or to let.');
  const rent = price.monthly || rentHeadings.has(headingKey(header[columns.price] ?? ''));
  const stated = { forsale: 'buy', tolet: 'rent' }[headingKey(cell('status'))];
  if ((offer === 'buy' && (rent || stated === 'rent')) || (offer === 'rent' && stated === 'buy') || (rent && stated === 'buy')) {
    throw new HttpError(400, 'The row says both for sale and to let.');
  }
  offer ??= stated ?? (rent ? 'rent' : undefined);
  let description = cell('description');
  let property24Url = null;
  let link = '';
  const notes = [];
  if (cell('link')) {
    link = webLink(cell('link'));
    if (!link) throw new HttpError(400, 'Link “' + short(cell('link')) + '” is not a web address.');
    property24Url = property24(link) || null;
    if (!property24Url) {
      description = [description, note + link].filter(Boolean).join('\n\n');
      notes.push('The link is not from Property24, so it is kept at the end of the description.');
    }
  }
  const details = listingDetails({
    description, property24Url,
    bedrooms: readNumber(cell('bedrooms'), 'Bedrooms', /(bed(room)?s?)$/),
    bathrooms: readNumber(cell('bathrooms'), 'Bathrooms', /(bath(room)?s?)$/),
    sizeM2: readNumber(cell('sizeM2'), 'Size', /(m²|m2|sqm|square met(re|er)s?)$/)
  });
  return { record: { id: randomUUID(), title, area, price: price.price, status, ...details, photo: null }, offer, link, notes };
}

export function importListings(workspace, { table, columns }, data, actor) {
  if (!can(actor, 'listing.import')) throw new HttpError(403, 'Only an agency manager can import listings.');
  if (columns.title < 0 || (columns.area < 0 && columns.city < 0) || columns.price < 0) throw new HttpError(400, mapHint);
  const agents = saveListingAgents({}, null, listingTeam(actor));
  // What is already there, by link and by title and area; and the rows of this file so far.
  const links = new Map(), places = new Map();
  const remember = (place, keys, entry) => {
    for (const key of keys) links.set(key, entry);
    places.set(place, [...places.get(place) ?? [], { ...entry, keys }]);
  };
  const offered = new Map((workspace.listingOffers ?? []).map(row => [row.id, row.offer]));
  for (const listing of workspace.listings) remember(placeKey(listing.title, listing.area), linksOf(listing), { offer: offered.get(listing.id) });
  const added = [], addedOffers = [];
  const rows = table.rows.map(row => {
    const outcome = { row: row.line, name: short(cellOf(row, columns, 'title').replace(/\s+/g, ' ')) };
    let read;
    try {
      if (row.long) throw new HttpError(400, 'A cell in this row is longer than 20 000 characters.');
      read = readRow(row, columns, table.header);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return { ...outcome, status: 'invalid', reason: error.message };
    }
    const { record, offer, link, notes } = read;
    const key = link && linkKey(link);
    const place = placeKey(record.title, record.area);
    // Two units in one building have the same title and area but their own links; so do a sale and a letting.
    const same = (key && links.get(key)) || (places.get(place) ?? []).find(other =>
      !(key && other.keys.length && !other.keys.includes(key)) && !(offer && other.offer && offer !== other.offer));
    if (same) {
      return { ...outcome, status: 'duplicate', reason: same.line ? 'The same property as row ' + same.line + '.' : 'Already in Sylon.' };
    }
    remember(place, key ? [key] : [], { line: row.line, offer });
    added.push({ ...record, ...agents });
    if (offer) addedOffers.push({ id: record.id, offer });
    return { ...outcome, status: 'ready', offer: offer ?? '', price: record.price, place: record.area, notes };
  });
  const commit = data.commit === true;
  if (commit && added.length) {
    workspace.listings.unshift(...added);
    workspace.listingOffers = [...workspace.listingOffers ?? [], ...addedOffers];
  }
  return { header: table.header, rows, counts: tally(rows), fix: fixFile(table, rows), added: commit ? added.length : 0 };
}
