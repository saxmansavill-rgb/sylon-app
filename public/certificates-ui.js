// Certificates on a member, on the agency, and in one list.
import { registerSection, registerPage, attachmentList, button, element, field, dateRow, saveButton, statusLine, formatDay, dayDistance, redraw, showSaved } from './record-sections.js';

const words = { valid: 'In date', expiring: 'Expiring soon', expired: 'Expired', none: 'Not recorded' };
const tones = { valid: 'done', expiring: 'warn', expired: 'warn', none: '' };
const expiryText = row => row.expiry ? (row.status === 'expired' ? 'Expired ' : 'Expires ') + formatDay(row.expiry) + ', ' + dayDistance(row.expiry) : 'No expiry date recorded';

function textInput(value, maxLength) {
  const input = element('input');
  input.value = value ?? '';
  input.maxLength = maxLength;
  return input;
}

async function editor(container, holder, ctx, onChange) {
  const base = 'features/certificates/holder/' + encodeURIComponent(holder);
  let data = await ctx.api(base);
  const list = element('div', 'feature-section-body');

  async function send(path, method, body) {
    data = await ctx.api(base + path, { method, data: body });
    draw();
    onChange?.(data);
    await ctx.changed();
  }

  function form(row, type) {
    const name = textInput(row?.name, 80);
    const number = textInput(row?.number, 60);
    const expiry = dateRow('Expiry date', { value: row?.expiry });
    const parts = [...(type === 'ffc' ? [] : [field('Certificate name', name)]), field('Certificate number (optional)', number), expiry];
    parts.push(saveButton({ label: row ? 'Save certificate' : 'Add certificate', save: async () => {
      const before = row && { name: row.name, number: row.number, expiry: row.expiry };
      const path = row ? '/' + row.id : '';
      const known = new Set(data.items.map(entry => entry.id));
      await send(path, row ? 'PUT' : 'POST', { type, name: name.value, number: number.value, expiry: expiry.input.value });
      confirmSaved(row?.id, type, known);
      return { message: 'Certificate saved.', ...(before ? { undo: () => send(path, 'PUT', before) } : {}) };
    } }));
    return parts;
  }

  // Keeps the person where they are: on the row they saved, or ready to add the next certificate.
  function confirmSaved(id, type, known) {
    const fold = key => list.querySelector('[data-fold="' + CSS.escape(key) + '"]');
    let target = id ? fold(id) : fold('add-' + type);
    if (!id && target) target.querySelector('input').focus();
    if (!target) {
      // The Fidelity Fund form goes once it is filled in, so open what took its place.
      const added = data.items.find(entry => !known.has(entry.id));
      target = added && fold(added.id);
      if (!target) return;
      target.open = true;
      target.querySelector('summary').focus({ preventScroll: true });
    }
    showSaved(target.querySelector('.feature-save button'), 'Certificate saved.');
  }

  function item(row) {
    const details = element('details', 'feature-item');
    const summary = element('summary');
    const main = element('span', 'record-main');
    main.append(element('span', 'record-title', row.name), element('span', 'record-detail', [row.number, expiryText(row), words[row.status]].filter(Boolean).join(' · ')));
    summary.append(main);
    details.dataset.fold = row.id;
    details.append(summary);
    if (data.canEdit) details.append(...form(row, row.type), button('Remove certificate', async () => {
      if (!confirm('Remove ' + row.name + '?')) return;
      try { await send('/' + row.id, 'DELETE'); }
      catch (problem) { SylonUI.toast(problem.message); }
    }));
    return details;
  }

  function draw() {
    const parts = [statusLine(words[data.status], tones[data.status]), ...data.items.map(item)];
    if (data.canEdit) {
      for (const [type, label] of [...(data.items.some(row => row.type === 'ffc') ? [] : [['ffc', 'Record Fidelity Fund Certificate']]), ['other', 'Add another certificate']]) {
        const details = element('details', 'feature-item');
        details.dataset.fold = 'add-' + type;
        details.append(element('summary', '', label), ...form(undefined, type));
        parts.push(details);
      }
    }
    redraw(list, parts);
  }
  draw();
  container.append(list, element('p', 'form-note', 'Certificate files'), attachmentList(ctx, holder === 'agency'
    ? { purpose: 'agency-certificate', recordType: 'agency', recordId: 'agency' }
    : { purpose: 'certificate', recordType: 'member', recordId: holder }));
}

registerSection('member', {
  id: 'certificates', title: 'Certificates', order: 10,
  visible: (record, ctx) => record.self || ctx.can('certificate.view', 'team'),
  render: (container, member, ctx) => editor(container, member.id, ctx)
});
registerSection('agency', {
  id: 'agency-certificates', title: 'Agency certificates', order: 10,
  render: (container, record, ctx) => editor(container, 'agency', ctx)
});

registerPage({
  name: 'certificates', title: 'Certificates', group: 'records', order: 50,
  async render(container, ctx) {
    const { rows } = await ctx.api('features/certificates/list');
    const counts = Object.keys(words).map(status => [status, rows.filter(row => row.status === status).length]).filter(([, count]) => count);
    container.append(statusLine(counts.map(([status, count]) => words[status] + ': ' + count).join(' · ')));
    const list = element('div', 'panel feature-statement');
    const order = ['expired', 'expiring', 'none', 'valid'];
    for (const row of [...rows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.name.localeCompare(b.name))) {
      const details = element('details', 'feature-item');
      const summary = element('summary');
      const main = element('span', 'record-main');
      const nearest = row.items.filter(entry => entry.expiry).sort((a, b) => a.expiry.localeCompare(b.expiry))[0];
      const detail = element('span', 'record-detail');
      const describe = (status, first) => { detail.textContent = [words[status], first && first.name + ': ' + expiryText(first)].filter(Boolean).join(' · '); };
      describe(row.status, nearest);
      main.append(element('span', 'record-title', row.name), detail);
      summary.append(main);
      details.append(summary);
      let loaded = false;
      details.addEventListener('toggle', async () => {
        if (!details.open || loaded) return;
        loaded = true;
        const body = element('div', 'feature-section-body');
        details.append(body);
        try { await editor(body, row.id, ctx, data => describe(data.status, data.items.filter(entry => entry.expiry).sort((a, b) => a.expiry.localeCompare(b.expiry))[0])); }
        catch (problem) { body.textContent = problem.message; loaded = false; }
      });
      list.append(details);
    }
    container.append(list);
  }
});
