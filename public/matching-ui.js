// B3. What a contact is looking for, matching listings on their sheet and matching buyers on a listing.
import { registerSection, button, element, field, saveButton, statusLine } from './record-sections.js';
import { maySend, shareListing } from './message-ui.js';
import { areaHint } from './area-hint.js';

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0 });
const reasons = list => { const text = list.join(', '); return text.charAt(0).toUpperCase() + text.slice(1); };

function control(tag, value, attributes = {}) {
  const input = element(tag);
  Object.assign(input, attributes);
  input.value = value ?? '';
  return input;
}
const numberInput = (value, step = '1') => control('input', value, { type: 'number', min: '0', step, inputMode: 'decimal' });
function select(options, value) {
  const input = element('select');
  input.append(...options.map(([key, text]) => new Option(text, key)));
  input.value = value;
  return input;
}

function record(href, title, detail, extra) {
  const item = element('li');
  const link = element('a', 'record');
  link.href = href;
  const main = element('span', 'record-main');
  main.append(element('span', 'record-title', title), element('span', 'record-detail', detail), ...(extra ? [extra] : []));
  link.append(main);
  item.append(link);
  return item;
}

// Strict matches first, then near misses, each under its own heading.
function grouped(rows, draw, total) {
  const parts = [];
  for (const [title, group] of [['Fits everything', rows.filter(row => !row.near)], ['Close, but not quite', rows.filter(row => row.near)]]) {
    if (!group.length) continue;
    const list = element('ul', 'records');
    list.append(...group.map(draw));
    parts.push(element('h4', 'feature-group', title), list);
  }
  if (total > rows.length) parts.push(element('p', 'form-note', 'Showing ' + rows.length + ' of ' + total + '.'));
  return parts;
}

function searchForm(ctx, path, search, canEdit) {
  const form = element('fieldset', 'lead-fieldset');
  form.append(element('legend', '', search.id ? (search.deal === 'rent' ? 'Wants to rent' : 'Wants to buy') + (search.paused ? ' (paused)' : '') : 'New search'));
  const deal = select([['buy', 'Buy'], ['rent', 'Rent']], search.deal ?? 'buy');
  const low = numberInput(search.priceMinCents == null ? '' : search.priceMinCents / 100);
  const high = numberInput(search.priceMaxCents == null ? '' : search.priceMaxCents / 100);
  const areas = control('input', (search.areas ?? []).join(', '), { placeholder: 'Sea Point, Green Point' });
  const bedrooms = numberInput(search.bedrooms);
  const bathrooms = numberInput(search.bathrooms, '0.5');
  const note = control('input', search.note, { maxLength: 500 });
  const paused = select([['', 'Active'], ['yes', 'Paused']], search.paused ? 'yes' : '');
  const hint = areaHint(areas);
  const areaField = element('div');
  areaField.append(field('Areas, separated by commas', areas), hint.box);
  const fields = element('div', 'fields feature-grid');
  fields.append(field('Buy or rent', deal), field('Matching', paused), field('Price from (R)', low), field('Price to (R)', high),
    areaField, field('Bedrooms, at least', bedrooms), field('Bathrooms, at least', bathrooms), field('Note', note));
  const value = input => input.value === '' ? null : Number(input.value);
  const cents = input => input.value === '' ? null : Math.round(Number(input.value) * 100);
  const data = () => ({ deal: deal.value, priceMinCents: cents(low), priceMaxCents: cents(high), areas: areas.value.split(',').map(part => part.trim()).filter(Boolean),
    bedrooms: value(bedrooms), bathrooms: value(bathrooms), note: note.value, paused: paused.value === 'yes' });
  const actions = element('div', 'crm-actions');
  const save = saveButton({ label: 'Save search', async save() {
    const created = !search.id;
    const result = await ctx.api(created ? path : path + '/' + search.id, { method: created ? 'POST' : 'PUT', data: data() });
    await ctx.refresh();
    return { message: 'Search saved.', undo: async () => {
      await ctx.api(path + '/' + result.search.id, created ? { method: 'DELETE' } : { method: 'PUT', data: search });
      await ctx.refresh();
    } };
  } });
  actions.append(save);
  if (search.id) actions.append(button('Remove', async () => {
    if (!confirm('Remove this search?')) return;
    try { await ctx.api(path + '/' + search.id, { method: 'DELETE' }); await ctx.refresh(); }
    catch (problem) { SylonUI.toast(problem.message); }
  }));
  if (!canEdit) {
    for (const input of fields.querySelectorAll('input, select')) input.disabled = true;
    actions.hidden = true;
  }
  hint.show();
  form.append(fields, actions);
  return form;
}

registerSection('contact', {
  id: 'looking-for',
  title: 'Looking for',
  order: 30,
  async render(container, contact, ctx) {
    const path = 'features/matching/contact/' + encodeURIComponent(contact.id);
    const data = await ctx.api(path);
    const forms = element('div', 'feature-files');
    forms.append(...data.searches.map(search => searchForm(ctx, path, search, data.canEdit)));
    if (!data.searches.length) forms.append(statusLine('Nothing recorded about what they are looking for.'));
    const actions = element('div', 'crm-actions');
    const add = (label, start) => button(label, () => {
      const form = searchForm(ctx, path, start, true);
      forms.querySelector('.feature-status')?.remove();
      forms.append(form);
      actions.hidden = true;
      form.querySelector('select').focus();
    });
    if (data.suggestion) actions.append(add('Start from ' + data.suggestion.from, data.suggestion));
    actions.append(add(data.searches.length ? 'Add another search' : 'Add a search', {}));
    actions.hidden = !data.canEdit;
    container.append(forms, actions);
    if (!data.searches.length) return;
    container.append(element('h3', 'feature-group', 'Matching listings'));
    if (!data.matches.length) container.append(statusLine(data.searches.every(row => row.paused) ? 'Matching is paused.' : 'No active listings fit yet.'));
    container.append(...grouped(data.matches, row => record('#listings/' + encodeURIComponent(row.listingId), row.title,
      [row.area, money.format(row.price), reasons(row.reasons)].join(' · ')), data.total));
  }
});

registerSection('listing', {
  id: 'matching-buyers',
  title: 'Matching buyers',
  order: 30,
  async render(container, listing, ctx) {
    const path = 'features/matching/listing/' + encodeURIComponent(listing.id);
    const data = await ctx.api(path);
    const offer = select([['buy', 'For sale'], ['rent', 'To let']], data.offer);
    offer.disabled = !data.canEdit;
    offer.addEventListener('change', async () => {
      try {
        await ctx.api(path, { method: 'PUT', data: { offer: offer.value } });
        await ctx.refresh();
      } catch (problem) { SylonUI.toast(problem.message); }
    });
    container.append(field('This listing is', offer));
    if (!data.rows.length) container.append(statusLine('Nobody is looking for this yet.' + (data.canEdit ? ' Add what a buyer wants under Looking for on their contact.' : '')));
    container.append(...grouped(data.rows, row => {
      const item = record('#people/' + encodeURIComponent(row.contactId), row.name,
        [reasons(row.reasons), row.agent].filter(Boolean).join(' · '),
        row.flags.length ? statusLine(row.flags.map(flag => flag.label).join(' · '), 'warn') : null);
      // One buyer at a time, and never someone on the do-not-contact list.
      if (maySend() && !row.flags.some(flag => flag.id === 'do-not-contact')) {
        const share = button('Share this listing', () => shareListing({ listingId: listing.id, contactId: row.contactId }));
        share.setAttribute('aria-label', 'Share this listing with ' + row.name);
        item.append(share);
      }
      return item;
    }, data.total));
  }
});
