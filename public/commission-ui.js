// Commission on the deal sheet (amount or percentage, VAT, split, status), the Statements page and the agency's VAT
// settings. The server works the figures out (src/commission.mjs); this shows them with the working.
import { registerSection, registerPage, button, element, field, dateRow, saveButton, statusLine, formatDay, printDocument, settingsLink } from './record-sections.js';

const zar = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const money = cents => zar.format(cents / 100);
const percentText = value => String(value / 1000) + '%';
const cents = text => Math.round(Number(text) * 100);
const thousandths = text => Math.round(Number(text) * 1000);
const accountant = 'Check the VAT on splits and referrals with your accountant.';

function select(options, value) {
  const control = element('select');
  control.append(...options.map(([id, label]) => new Option(label, id)));
  control.value = value;
  return control;
}
function number(value, step = '0.01') {
  const input = element('input');
  input.type = 'number';
  input.inputMode = 'decimal';
  input.min = '0';
  input.step = step;
  input.value = value;
  return input;
}
const line = text => element('p', 'form-note', text);
function figures(rows) {
  const list = element('dl', 'feature-figures');
  for (const [label, value] of rows) list.append(element('dt', '', label), element('dd', '', value));
  return list;
}

// The sums an owner can check with a calculator.
function working(data) {
  const lines = [];
  const base = data.vatMode === 'excluded' ? data.exVat : data.total;
  // After a settled deal changes, today's price no longer leads to the settled figures.
  if (data.mode === 'percent' && !data.changedSince) lines.push(money(data.price) + ' price × ' + percentText(data.percent) + ' = ' + money(base) +
    (data.vatMode === 'excluded' ? ' excluding VAT' : ''));
  const rate = data.vatRate / 1000;
  if (data.vatMode === 'excluded') lines.push('VAT added: ' + money(data.exVat) + ' × ' + rate + '% = ' + money(data.vat),
    'Total: ' + money(data.exVat) + ' + ' + money(data.vat) + ' = ' + money(data.total));
  if (data.vatMode === 'included') lines.push('VAT inside the total: ' + money(data.total) + ' × ' + rate + ' ÷ ' + (100 + rate) + ' = ' + money(data.vat),
    'Excluding VAT: ' + money(data.total) + ' − ' + money(data.vat) + ' = ' + money(data.exVat));
  return lines;
}
// One share, in the order it is worked out: the total for a percentage, then its VAT, then what is left.
function shareWorking(share, data) {
  const percent = share.percent !== undefined;
  const of = percent ? ' × ' + percentText(share.percent) : ' × ' + money(share.exVat) + ' ÷ ' + money(data.exVat);
  const lines = [];
  if (!data.vat) lines.push(percent ? money(data.total) + of + ' = ' + money(share.total) : 'Fixed share ' + money(share.total));
  else if (percent && data.vatMode === 'included') lines.push(money(data.total) + of + ' = ' + money(share.total),
    'VAT: ' + money(data.vat) + of + ' = ' + money(share.vat),
    'Excluding VAT: ' + money(share.total) + ' − ' + money(share.vat) + ' = ' + money(share.exVat));
  else lines.push(percent ? 'Excluding VAT: ' + money(data.exVat) + of + ' = ' + money(share.exVat) : 'Fixed share excluding VAT ' + money(share.exVat),
    'VAT: ' + money(data.vat) + of + ' = ' + money(share.vat),
    'Total: ' + money(share.exVat) + ' + ' + money(share.vat) + ' = ' + money(share.total));
  if (share.adjusted) lines.push('Rounded by a cent here so that the shares add up exactly.');
  return lines;
}

registerSection('deal', {
  id: 'commission', title: 'Commission', order: 30,
  async render(container, deal, ctx) {
    const base = 'features/commission/deal/' + encodeURIComponent(deal.id);
    let data = await ctx.api(base);
    const root = element('div', 'feature-section-body');

    async function save(part, body) {
      data = await ctx.api(base + '/' + part, { method: 'PUT', data: { ...body, rev: data.rev } });
      // The deal form above still holds the old figure: bring it up to date, so saving the deal keeps this one.
      const fresh = await ctx.api('deals/' + encodeURIComponent(deal.id));
      deal.version = fresh.row.version;
      deal.commission = fresh.row.commission;
      const input = document.querySelector('#work-form [name="commission"]');
      if (input) input.value = fresh.row.commission / 100;
      draw();
      await ctx.changed();
    }

    const termsBody = ({ mode, percent, current }) => ({ mode, percent, amount: current.vatMode === 'excluded' ? current.exVat : current.total,
      vatMode: current.vatMode || 'none', vatRate: current.vatRate });
    const splitBody = shares => ({ splits: shares.map(({ kind, memberId, name, percent, amount }) =>
      ({ kind, memberId, name, ...(percent !== undefined ? { percent } : { amount }) })) });

    function terms() {
      const details = element('details', 'feature-item');
      details.append(element('summary', '', 'Change how the commission is worked out'));
      const current = data.current;
      const vatMode = select([['included', 'VAT is included in it'], ['excluded', 'VAT is added on top'], ['none', 'No VAT']], current.vatMode || data.suggestedVatMode);
      const mode = select([['amount', 'An amount'], ['percent', 'A percentage of the price']], data.mode);
      const amount = number((current.vatMode === 'excluded' ? current.exVat : current.total) / 100);
      const percent = number(data.percent / 1000, '0.001');
      const rate = number(current.vatRate / 1000, '0.001');
      const amountField = field('Commission (R)', amount), percentField = field('Percentage of ' + money(data.price), percent), rateField = field('VAT rate (%)', rate);
      const show = () => {
        amountField.hidden = mode.value !== 'amount';
        percentField.hidden = mode.value !== 'percent';
        rateField.hidden = vatMode.value === 'none';
      };
      mode.addEventListener('change', show);
      vatMode.addEventListener('change', show);
      show();
      details.append(field('Agreed as', mode), amountField, percentField, field('VAT', vatMode), rateField, saveButton({ label: 'Save commission', save: async () => {
        const before = data;
        await save('terms', { mode: mode.value, amount: cents(amount.value), percent: thousandths(percent.value), vatMode: vatMode.value, vatRate: thousandths(rate.value) });
        return { message: 'Commission saved.', ...(before.current.vatMode ? { undo: () => save('terms', termsBody(before)) } : {}) };
      } }));
      return details;
    }

    function splitEditor() {
      const details = element('details', 'feature-item');
      details.append(element('summary', '', data.isSplit ? 'Change the split' : 'Split the commission'));
      const list = element('div', 'feature-section-body');
      const rows = [];
      function addRow(share) {
        const box = element('fieldset', 'feature-share');
        const outside = share.kind === 'outside';
        const who = outside ? element('input') : select(data.members.map(member => [member.id, member.name]), share.memberId);
        if (outside) {
          who.value = share.name ?? '';
          who.maxLength = 80;
        } else if (!data.members.some(member => member.id === share.memberId)) {
          who.append(new Option(share.name + ' (left)', share.memberId));
          who.value = share.memberId;
        }
        const how = select([['percent', 'Percentage'], ['amount', 'Rand amount']], share.amount !== undefined ? 'amount' : 'percent');
        const value = number(share.amount !== undefined ? share.amount / 100 : (share.percent ?? 0) / 1000, '0.001');
        const entry = { read: () => ({ kind: share.kind, ...(outside ? { name: who.value } : { memberId: who.value }),
          ...(how.value === 'percent' ? { percent: thousandths(value.value) } : { amount: cents(value.value) }) }) };
        rows.push(entry);
        const remove = button('Remove share', () => { rows.splice(rows.indexOf(entry), 1); box.remove(); });
        box.append(element('legend', '', outside ? 'Outside party' : 'Team member'), field(outside ? 'Name (referral, joint mandate)' : 'Who', who),
          field('Share as', how), field('Share', value), remove);
        list.append(box);
      }
      data.shares.forEach(addRow);
      const add = element('div', 'feature-chips');
      // Working alone, everything not shared is yours, so only outside parties are added.
      if (!data.solo) add.append(button('Add a team member', () => {
        const taken = rows.map(row => row.read().memberId);
        const free = data.members.filter(member => !taken.includes(member.id));
        const member = free.find(member => member.id === deal.ownerId) ?? free[0];
        if (member) addRow({ kind: 'member', memberId: member.id, percent: member.percent });
      }));
      add.append(button('Add an outside party', () => addRow({ kind: 'outside', percent: 0 })));
      details.append(line('Shares come out of the commission excluding VAT (' + money(data.exVat) + '). ' +
        (data.solo ? 'You keep the rest.' : 'The agency keeps the rest.')), list, add, saveButton({ label: 'Save split', save: async () => {
        const before = data.shares;
        await save('split', { splits: rows.map(row => row.read()) });
        return { message: 'Split saved.', undo: () => save('split', splitBody(before)) };
      } }));
      return details;
    }

    function statusEditor() {
      const wrapper = element('div', 'feature-section-body');
      const status = select([['Expected', 'Expected'], ['Invoiced', 'Invoiced'], ['Paid', 'Paid']], data.status);
      const on = dateRow('Date', { value: data.statusOn });
      wrapper.append(field('Status', status), on, saveButton({ label: 'Save status', primary: false, save: async () => {
        const before = { status: data.status, on: data.statusOn };
        await save('status', { status: status.value, on: on.input.value });
        return { message: 'Status saved.', undo: () => save('status', before) };
      } }));
      return wrapper;
    }

    function draw() {
      const rows = [['Total commission', money(data.total)]];
      if (data.vatMode === 'included' || data.vatMode === 'excluded') rows.push(['Excluding VAT', money(data.exVat)], ['VAT', money(data.vat)]);
      rows.push(['Status', data.status + (data.statusOn ? ' ' + formatDay(data.statusOn) : '')]);
      const parts = [figures(rows)];
      if (!data.vatMode) parts.push(line('VAT is not recorded for this commission.'));
      if (data.changedSince) {
        const now = data.current;
        parts.push(statusLine('The deal has changed since it was marked ' + data.changedSince.toLowerCase() + '. Commission is now ' + money(now.total) +
          (now.vat ? ', including VAT of ' + money(now.vat) : '') + '. The figures here are those of the day it was marked.' +
          (data.canEditStatus ? ' To use the new figures, set the status to Expected, then mark it again.' : ''), 'warn'));
      }
      if (data.lockedBecause) parts.push(line(data.lockedBecause));
      if (data.problem) parts.push(statusLine(data.problem, 'warn'));
      parts.push(...working(data).map(line));
      if (data.isSplit) {
        const list = element('ul', 'feature-shares');
        for (const share of data.shares) {
          const item = element('li');
          item.append(element('strong', '', share.name + ': ' + money(share.total)),
            ...shareWorking(share, data).map(line));
          list.append(item);
        }
        if (data.agency) {
          const item = element('li');
          item.append(element('strong', '', (data.solo ? 'You keep: ' : 'Agency keeps: ') + money(data.agency.total)),
            line('Excluding VAT ' + money(data.agency.exVat) + ', VAT ' + money(data.agency.vat)),
            line('What is left after the shares above.' + (data.agency.rounding
              ? ' This includes ' + (data.agency.rounding > 0 ? 'one cent more' : 'one cent less') + ' from rounding.' : '')));
          list.append(item);
        }
        parts.push(element('h4', '', data.full ? 'Split' : 'Your share'), list);
        if (!data.full) parts.push(line(data.shares.length ? 'Other shares are not shown to you.' : 'This commission is split. You do not have a share shown here.'));
        parts.push(line(accountant));
      }
      if (data.canEditTerms) parts.push(terms());
      if (data.canEditTerms && ctx.can('work.settings', 'agency')) parts.push(settingsLink('commission-settings', data.solo ? 'Your VAT setting' : 'Agency VAT setting', ctx.refresh));
      if (data.canEditSplit) parts.push(splitEditor());
      if (data.canEditStatus) parts.push(statusEditor());
      if (data.history.length) {
        const history = element('details', 'feature-item');
        history.append(element('summary', '', 'Commission history'), ...data.history.map(entry =>
          line(entry.action + ' · ' + entry.byName + ' · ' + formatDay(entry.at.slice(0, 10)))));
        parts.push(history);
      }
      root.replaceChildren(...parts);
    }
    draw();
    container.append(root);
  }
});

// ---- Statements ----

function statementList(data) {
  const list = element('div', 'feature-section-body');
  const total = element('ul', 'feature-shares');
  for (const [status, sum] of Object.entries(data.totals)) {
    const item = element('li');
    item.append(element('strong', '', status + ': ' + money(sum.total)), line('Excluding VAT ' + money(sum.exVat) + ', VAT ' + money(sum.vat)));
    total.append(item);
  }
  list.append(total);
  const rows = element('ul', 'feature-shares');
  for (const row of data.rows) {
    const item = element('li');
    item.append(element('strong', '', row.title), line([formatDay(row.day), row.status, 'Deal commission ' + money(row.commission)].join(' · ')),
      line('Share excluding VAT ' + money(row.exVat) + ' · VAT ' + (row.vatRecorded ? money(row.vat) : 'not recorded') + ' · Share ' + money(row.total)));
    if (row.note) item.append(statusLine(row.note, 'warn'));
    rows.append(item);
  }
  list.append(data.rows.length ? rows : statusLine('No shares in this period.'));
  if (data.unsplit.length) {
    const others = element('ul', 'feature-shares');
    for (const row of data.unsplit) {
      const item = element('li');
      item.append(element('strong', '', row.title), line([formatDay(row.day), row.status, 'Deal commission ' + money(row.commission)].join(' · ')));
      others.append(item);
    }
    list.append(element('h3', '', 'Deals not split yet'), line('These are not counted in the totals above.'), others);
  }
  return list;
}

registerPage({
  name: 'statements', title: 'Commission statements', label: 'Statements', group: 'records', order: 40,
  visible: ctx => ctx.can('commission.view'),
  async render(container, ctx) {
    const year = ctx.today().slice(0, 4);
    const from = dateRow('From', { value: year + '-01-01', distance: false });
    // Far enough ahead to take in deals still expected to close.
    const to = dateRow('To', { value: Number(year) + 1 + '-12-31', distance: false });
    const member = element('select');
    const memberField = field('Statement for', member);
    const controls = element('div', 'feature-controls panel');
    const result = element('div', 'panel feature-statement');
    const status = element('p', 'form-note');
    status.setAttribute('role', 'status');
    let data, request = 0;
    const query = () => new URLSearchParams({ from: from.input.value, to: to.input.value, ...(member.value ? { member: member.value } : {}) });

    async function load() {
      const current = ++request;
      status.textContent = 'Loading statement…';
      try {
        const next = await ctx.api('features/commission/statement?' + query());
        if (current !== request) return;
        data = next;
        const chosen = data.member.id;
        member.replaceChildren(...data.members.map(row => new Option(row.name + (row.former ? ' (left)' : ''), row.id)));
        member.value = chosen;
        memberField.hidden = data.members.length < 2;
        result.replaceChildren(statementList(data));
        status.textContent = '';
      } catch (problem) {
        if (current === request) { status.textContent = problem.message; result.replaceChildren(); data = undefined; }
      }
    }
    for (const control of [from.input, to.input, member]) control.addEventListener('change', load);

    const actions = element('div', 'feature-chips');
    actions.append(button('Print', () => {
      if (!data) return;
      const page = element('div');
      page.append(element('h1', '', 'Commission statement: ' + data.member.name), element('p', '', formatDay(data.from) + ' to ' + formatDay(data.to)),
        statementList(data), element('p', '', accountant));
      printDocument(page);
    }), button('Download CSV', async () => {
      try {
        const blob = await ctx.api('features/commission/statement.csv?' + query(), { download: true });
        const link = element('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'sylon-statement.csv';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } catch (problem) { status.textContent = problem.message; }
    }));
    controls.append(memberField, from, to, actions);
    container.append(controls, status, result, line('Deals count on the day they were paid or invoiced, otherwise on the expected close date. ' + accountant));
    await load();
  }
});

// ---- Agency settings ----

registerSection('agency', {
  id: 'commission-settings', title: 'Commission and VAT', order: 50,
  visible: (record, ctx) => ctx.can('work.settings') || ctx.can('commission.edit'),
  async render(container, record, ctx) {
    const data = await ctx.api('features/commission/settings');
    const put = body => ctx.api('features/commission/settings', { method: 'PUT', data: body });
    if (data.canEdit) {
      const registered = select([['no', 'Not VAT registered'], ['yes', 'VAT registered']], data.vatRegistered ? 'yes' : 'no');
      const rate = number(data.vatRate / 1000, '0.001');
      container.append(field('Agency VAT', registered), field('VAT rate (%)', rate), saveButton({ label: 'Save VAT', save: async () => {
        await put({ vatRegistered: registered.value === 'yes', vatRate: thousandths(rate.value) });
        return { message: 'VAT settings saved.' };
      } }), line('These fill in new commission entries. Deals already worked out keep their rate.'));
    }
    if (!data.members.length) return;
    const inputs = data.members.filter(member => member.canEdit).map(member => ({ member, input: number(member.percent / 1000, '0.001') }));
    if (!inputs.length) return;
    container.append(element('h4', '', 'Usual share for each person (%)'), line('Fills in the share when you split a deal. Leave 0 for none.'),
      ...inputs.map(({ member, input }) => field(member.name, input)), saveButton({ label: 'Save shares', save: async () => {
        for (const { member, input } of inputs) {
          if (thousandths(input.value) === member.percent) continue;
          await put({ memberId: member.id, percent: thousandths(input.value) });
          member.percent = thousandths(input.value);
        }
        return { message: 'Usual shares saved.' };
      } }));
  }
});
