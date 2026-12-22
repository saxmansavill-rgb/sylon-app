// Deal deadlines on the deal sheet, and the agency's usual sets of dates.
import { registerSection, button, element, field, dateRow, saveButton, statusLine, formatDay, dayDistance, settingsLink, redraw, showSaved } from './record-sections.js';

const textInput = (value, maxLength, required = false) => {
  const input = element('input');
  input.value = value ?? '';
  input.maxLength = maxLength;
  input.required = required;
  return input;
};
const check = (label, checked) => {
  const wrapper = element('label', 'feature-check');
  const input = element('input');
  input.type = 'checkbox';
  input.checked = checked;
  wrapper.append(input, ' ' + label);
  wrapper.input = input;
  return wrapper;
};

registerSection('deal', {
  id: 'deal-dates', title: 'Deadlines and conditions', order: 20,
  async render(container, deal, ctx) {
    const base = 'features/deal-dates/deal/' + encodeURIComponent(deal.id);
    let data = await ctx.api(base);
    const root = element('div', 'feature-section-body');

    async function send(path, method, body) {
      data = await ctx.api(base + path, { method, data: body });
      draw();
      await ctx.changed();
    }
    const failed = problem => SylonUI.toast(problem.message);

    function editor(row) {
      const details = element('details', 'feature-item');
      const late = row.due && !row.doneOn && row.due < data.today;
      const summary = element('summary');
      const main = element('span', 'record-main');
      main.append(element('span', 'record-title', row.kind), element('span', 'record-detail', [
        row.doneOn ? 'Done ' + formatDay(row.doneOn) : row.due ? formatDay(row.due) + (late ? ', overdue' : ', ' + dayDistance(row.due)) : 'No date yet',
        row.condition ? (row.doneOn ? 'Condition met' : 'Condition open') : ''
      ].filter(Boolean).join(' · ')));
      summary.append(main);
      details.dataset.fold = row.id;
      details.append(summary);
      if (row.note) details.append(statusLine(row.note));
      if (!data.canEdit) return details;
      const due = dateRow('Due date', { value: row.due });
      const done = dateRow('Done on', { value: row.doneOn });
      const note = textInput(row.note, 500);
      const condition = check('Condition of the offer', row.condition);
      const put = body => send('/' + row.id, 'PUT', body);
      const redrawn = selector => root.querySelector('[data-fold="' + CSS.escape(row.id) + '"] ' + selector);
      const actions = element('div', 'editor-actions');
      actions.append(
        button('Remove', () => {
          if (confirm('Remove the ' + row.kind + ' date?')) send('/' + row.id, 'DELETE').catch(failed);
        }),
        button(row.doneOn ? 'Mark not done' : 'Mark done', async () => {
          try {
            await put({ doneOn: row.doneOn ? '' : data.today });
            const toggle = redrawn('.editor-actions button:last-child');
            toggle?.focus({ preventScroll: true });
            showSaved(toggle, 'Date saved.');
          } catch (problem) { failed(problem); }
        })
      );
      details.append(due, done, field('Note', note), condition, saveButton({ save: async () => {
        await put({ due: due.input.value, doneOn: done.input.value, note: note.value, condition: condition.input.checked });
        showSaved(redrawn('.feature-save button'), 'Date saved.');
        return { message: 'Date saved.' };
      } }), actions);
      return details;
    }

    function adder() {
      const wrapper = element('div', 'feature-section-body');
      if (data.suggestions.length) {
        const chips = element('div', 'feature-chips');
        chips.append(...data.suggestions.map(row => button('Add ' + row.kind, () => send('', 'POST', { items: [row] }).catch(failed))));
        if (data.suggestions.length > 1) chips.append(button('Add all ' + data.suggestions.length, () => send('', 'POST', { items: data.suggestions }).catch(failed), true));
        wrapper.append(element('p', 'form-note', 'Usual dates for a ' + data.set + '. Add the ones this deal needs, then fill in the dates.'), chips);
      }
      const own = element('details', 'feature-item');
      own.dataset.fold = 'add';
      own.append(element('summary', '', 'Add another date'));
      const kind = textInput('', 60);
      const due = dateRow('Due date');
      const condition = check('Condition of the offer', false);
      own.append(field('What is it for?', kind), due, condition, saveButton({ label: 'Add date', save: async () => {
        await send('', 'POST', { items: [{ kind: kind.value, due: due.input.value, condition: condition.input.checked }] });
        // Ready for the next one.
        const next = root.querySelector('[data-fold="add"]');
        next?.querySelector('input').focus();
        showSaved(next?.querySelector('.feature-save button'), 'Date added.');
        return { message: 'Date added.' };
      } }));
      wrapper.append(own);
      return wrapper;
    }

    function draw() {
      const open = data.openConditions;
      redraw(root, [
        ...(open ? [statusLine(open === 1 ? '1 condition open' : open + ' conditions open', 'warn')] : []),
        ...(data.items.length ? data.items.map(editor) : [statusLine('No dates on this deal.')]),
        ...(data.canEdit ? [adder()] : []),
        ...(data.canEdit && ctx.can('work.settings', 'agency') ? [settingsLink('deal-date-sets', 'Change the usual dates', ctx.refresh)] : [])
      ]);
    }
    draw();
    container.append(root);
  }
});

registerSection('agency', {
  id: 'deal-date-sets', title: 'Usual deal dates', order: 60,
  visible: (record, ctx) => ctx.can('work.settings'),
  async render(container, record, ctx) {
    const { sets } = await ctx.api('features/deal-dates/settings');
    const boxes = {};
    for (const [key, label] of [['sale', 'Sale'], ['rental', 'Rental']]) {
      const box = element('textarea');
      box.rows = 6;
      box.value = sets[key].map(row => row.kind + (row.condition ? ' *' : '')).join('\n');
      boxes[key] = box;
      container.append(field(label + ' dates, one on each line', box));
    }
    container.append(element('p', 'form-note', 'End a line with * to mark it as a condition of the offer. Changing this list does not change deals that already have dates.'));
    const read = box => box.value.split('\n').map(line => line.trim()).filter(Boolean)
      .map(line => ({ kind: line.replace(/\s*\*$/, ''), condition: line.endsWith('*') }));
    container.append(saveButton({ label: 'Save dates', save: async () => {
      await ctx.api('features/deal-dates/settings', { method: 'PUT', data: { sets: { sale: read(boxes.sale), rental: read(boxes.rental) } } });
      return { message: 'Usual dates saved.' };
    } }));
  }
});
