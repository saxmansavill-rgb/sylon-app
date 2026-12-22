// B1. The mandate and disclosure section on a listing, the one warning when a listing goes Active without them,
// and the managers' Mandates page.
import { registerSection, registerPage, registerSaveCheck, attachmentList, button, choose, dateRow, element, field, formatDay, saveButton, statusLine } from './record-sections.js';
import { contactPicker, contactChoices } from './contact-picker.js';
import { showing } from './crm.js';

const types = ['Sole', 'Open', 'Dual or joint', 'Rental'];
// How many rows of each list have been asked for, kept while the app is open so going back does not shorten them.
const asked = {};
const path = id => 'features/mandates/' + encodeURIComponent(id);
const timeFormat = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });

function control(tag, value = '', attributes = {}) {
  const input = element(tag);
  Object.assign(input, attributes);
  input.value = value ?? '';
  return input;
}

registerSection('listing', {
  id: 'mandate',
  title: 'Mandate and disclosure',
  order: 10,
  visible: (listing, ctx) => listing.canEdit !== false || ctx.can('mandate.view', 'agency'),
  async render(container, listing, ctx) {
    let data = await ctx.api(path(listing.id));
    const state = element('div', 'feature-files');
    function describe() {
      const row = data.mandate;
      const lines = [];
      if (data.missing.length) lines.push(statusLine('Missing: ' + data.missing.join(' and ').replaceAll('a signed', 'signed') + '.', 'warn'));
      else lines.push(statusLine('Signed mandate and disclosure form recorded.', 'done'));
      if (row?.type === 'Sole' && !row.expiry) lines.push(statusLine('A sole mandate usually has an expiry date. Add it so Sylon can remind you.'));
      if (row?.expiry) {
        const days = Math.round((Date.parse(row.expiry) - Date.parse(ctx.today())) / 86_400_000);
        lines.push(statusLine(days < 0 ? 'The mandate expired on ' + formatDay(row.expiry) + '.' : 'The mandate runs until ' + formatDay(row.expiry) + '.', days <= 30 ? 'warn' : ''));
      }
      const carried = data.missing.length && row?.carriedOn.at(-1);
      if (carried) lines.push(statusLine(carried.byName + ' set this listing Active without ' + carried.missing.join(' or ') + ' on ' + timeFormat.format(new Date(carried.at)) + '.'));
      state.replaceChildren(...lines);
    }
    describe();
    const reload = async () => { data = await ctx.api(path(listing.id)); describe(); };

    const row = data.mandate ?? {};
    const seller = control('select');
    seller.append(...contactChoices([['', 'No seller chosen']], row.sellerId, { [row.sellerId]: data.sellerName }).map(([value, text]) => new Option(text, value)));
    seller.value = row.sellerId ?? '';
    const type = control('select');
    type.append(new Option('Not chosen', ''), ...types.map(value => new Option(value, value)));
    type.value = row.type ?? '';
    const signed = dateRow('Mandate signed', { value: row.signed });
    const start = dateRow('Starts', { value: row.start });
    const expiry = dateRow('Expires (leave blank if it does not)', { value: row.expiry });
    const percent = control('input', row.commissionPercent, { type: 'number', min: '0', max: '100', step: '0.01', inputMode: 'decimal' });
    const amount = control('input', row.commissionCents == null ? '' : row.commissionCents / 100, { type: 'number', min: '0', step: '0.01', inputMode: 'decimal' });
    // One or the other: a percentage of the price, or a fixed amount.
    const agreed = control('select');
    agreed.append(new Option('A percentage of the price', 'percent'), new Option('A fixed amount', 'amount'));
    agreed.value = row.commissionPercent == null && row.commissionCents != null ? 'amount' : 'percent';
    const percentField = field('Commission (%)', percent), amountField = field('Commission amount (R)', amount);
    const showAgreed = () => {
      percentField.hidden = agreed.value !== 'percent';
      amountField.hidden = agreed.value !== 'amount';
    };
    agreed.addEventListener('change', showAgreed);
    showAgreed();
    const disclosure = dateRow('Disclosure form signed', { value: row.disclosureSigned });
    const form = element('div', 'fields');
    const sellerField = field('Seller or landlord', seller);
    form.append(sellerField, field('Mandate type', type), signed, start, expiry, field('Commission agreed as', agreed), percentField, amountField);
    if (!data.canEdit) for (const input of form.querySelectorAll('input, select')) input.disabled = true;

    const values = () => ({ sellerId: seller.value, type: type.value, signed: signed.input.value, start: start.input.value, expiry: expiry.input.value,
      disclosureSigned: disclosure.input.value, commissionPercent: agreed.value !== 'percent' || percent.value === '' ? null : Number(percent.value),
      commissionCents: agreed.value !== 'amount' || amount.value === '' ? null : Math.round(Number(amount.value) * 100) });
    let saved = values();
    const put = value => ctx.api(path(listing.id), { method: 'PUT', data: value });
    const save = saveButton({ label: 'Save mandate', async save() {
      const before = saved;
      const next = values();
      await put(next);
      saved = next;
      await reload();
      await ctx.changed();
      return { message: 'Mandate saved.', undo: async () => { await put(before); saved = before; await ctx.changed(); await ctx.refresh(); } };
    } });
    save.hidden = !data.canEdit;
    disclosure.input.disabled = !data.canEdit;
    container.append(state, form,
      attachmentList(ctx, { purpose: 'mandate', label: 'Attach the signed mandate', onChange: reload }),
      disclosure,
      attachmentList(ctx, { purpose: 'disclosure', label: 'Attach the signed disclosure form', onChange: reload }),
      save);
    if (data.canEdit) contactPicker(seller, ctx.api);
  }
});

// Opens the section on the listing sheet, once the sheet is there.
function openSection(tries = 40) {
  const details = document.querySelector('#editor[open] [data-section="mandate"]');
  if (details) {
    details.open = true;
    details.scrollIntoView({ block: 'start' });
    details.querySelector('summary').focus({ preventScroll: true });
  } else if (tries) setTimeout(() => openSection(tries - 1), 100);
}

// One question, only when a listing is becoming Active. It never stops the save for good.
const carried = new Set();
registerSaveCheck('listing', async ({ data, row }, ctx) => {
  if (data.status !== 'Active' || row?.status === 'Active') return true;
  let missing = ['a signed mandate', 'a signed disclosure form'];
  if (row?.id) {
    // If the check itself fails, the save goes ahead.
    try { missing = (await ctx.api(path(row.id))).missing; } catch { return true; }
  }
  if (!missing.length) return true;
  const key = row?.id ?? data.title;
  const keepRecord = async saved => {
    await ctx.api(path(saved.id) + '/carried', { method: 'POST', data: {} });
    carried.delete(key);
  };
  // Already answered for this save: a retry after an error does not ask again.
  if (carried.has(key)) return keepRecord;
  const answer = await choose('This listing has no record of ' + missing.join(' or ') + '.', ['Add it now', 'Carry on']);
  if (answer === 1) { carried.add(key); return keepRecord; }
  if (answer !== 0) return false;
  if (row?.id) { openSection(); return false; }
  // A new listing has to exist before anything can be attached to it.
  return saved => {
    location.hash = '#listings/' + encodeURIComponent(saved.id);
    openSection();
  };
});

registerPage({
  name: 'mandates',
  title: 'Mandates',
  group: 'records',
  order: 10,
  visible: ctx => ctx.can('mandate.list'),
  async render(container, ctx) {
    const read = () => ctx.api('features/mandates?' + new URLSearchParams(asked));
    const data = await read();
    const group = (key, title, detail, empty) => {
      const panel = element('section', 'panel');
      const head = element('div', 'panel-heading');
      const count = element('span', 'panel-meta');
      head.append(element('h2', '', title), count);
      const list = element('ul', 'records');
      const rowOf = row => {
        const item = element('li');
        const link = element('a', 'record');
        link.href = '#listings/' + encodeURIComponent(row.listingId);
        const main = element('span', 'record-main');
        main.append(element('span', 'record-title', row.title), element('span', 'record-detail', [detail(row), row.agent].filter(Boolean).join(' · ')));
        link.append(main);
        item.append(link);
        return item;
      };
      let rows = data[key];
      let total = data.totals[key];
      // "Show more" as on the other long lists: one more page each time, up to ten.
      const more = button('Show more', async () => {
        const before = rows.length;
        asked[key] = Math.min(Math.max(asked[key] ?? 0, data.pageSize) + data.pageSize, data.pageSize * 10);
        more.disabled = true;
        try {
          const next = await read();
          rows = next[key];
          total = next.totals[key];
          show();
          more.disabled = false;
          if (more.hidden) list.children[before]?.querySelector('a').focus();
          else more.focus({ preventScroll: true });
        } catch (problem) { more.disabled = false; SylonUI.toast(problem.message); }
      });
      more.classList.add('list-more');
      more.setAttribute('aria-label', 'Show more: ' + title);
      function show() {
        count.textContent = total + showing(total, rows.length);
        list.replaceChildren(...rows.map(rowOf));
        more.hidden = rows.length >= total || (asked[key] ?? 0) >= data.pageSize * 10;
      }
      show();
      panel.append(head, total ? list : element('p', 'empty', empty), more);
      return panel;
    };
    const expiry = verb => row => [row.type ? row.type + ' mandate' : 'Mandate', verb + ' ' + formatDay(row.expiry)].join(' ');
    container.append(
      group('expiring', 'Expiring in the next 30 days', expiry('expires'), 'No mandates expire in the next 30 days.'),
      group('expired', 'Expired', expiry('expired'), 'No expired mandates.'),
      group('missing', 'On the market with a form missing', row => 'Missing ' + row.missing.join(' and ').replaceAll('a signed', 'signed'),
        'Every listing on the market has its forms recorded.'));
  }
});
