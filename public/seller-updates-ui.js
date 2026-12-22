// B2. Feedback on a finished viewing, and the seller update on a listing. Sylon writes it; the agent sends it.
import { registerSection, button, dateRow, element, field, formatDay, printDocument, saveButton, settingsLink, statusLine } from './record-sections.js';

const interests = ['Interested', 'Maybe', 'Not for them'];
const prices = ['Too high', 'About right', 'Good value'];
const timeFormat = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });

// One tap to choose, a second tap to clear.
function taps(label, options, value, disabled) {
  const group = element('fieldset', 'feature-taps');
  group.append(element('legend', '', label));
  const buttons = options.map(option => button(option, event => {
    const pressed = event.currentTarget.getAttribute('aria-pressed') === 'true';
    set(pressed ? '' : option);
  }));
  function set(next) {
    group.value = next;
    buttons.forEach((control, index) => control.setAttribute('aria-pressed', String(options[index] === next)));
  }
  buttons.forEach(control => { control.disabled = disabled; });
  set(value);
  group.append(...buttons);
  return group;
}

registerSection('appointment', {
  id: 'viewing-feedback',
  title: 'Viewing feedback',
  visible: event => Boolean(event.id) && event.kind === 'Viewing' && event.status !== 'Cancelled',
  async render(container, event, ctx) {
    const path = 'features/seller-updates/viewing/' + encodeURIComponent(event.id);
    const data = await ctx.api(path);
    if (!data.finished) {
      container.append(statusLine('Add feedback once the viewing has taken place.'));
      return;
    }
    if (!data.canEdit && !data.interest && !data.price && !data.comment) {
      container.append(statusLine('No feedback recorded.'));
      return;
    }
    if (!data.listingId) container.append(statusLine('Link a listing to this viewing so the feedback reaches the seller update.'));
    const interest = taps('Are they interested?', interests, data.interest, !data.canEdit);
    const price = taps('What did they think of the price?', prices, data.price, !data.canEdit);
    const comment = element('textarea');
    comment.rows = 3;
    comment.maxLength = 500;
    comment.value = data.comment;
    comment.disabled = !data.canEdit;
    const values = () => ({ interest: interest.value, price: price.value, comment: comment.value });
    let saved = values();
    const put = value => ctx.api(path, { method: 'PUT', data: value });
    const save = saveButton({ label: 'Save feedback', async save() {
      const before = saved;
      const next = values();
      await put(next);
      saved = next;
      return { message: 'Feedback saved.', undo: async () => { await put(before); saved = before; await ctx.refresh(); } };
    } });
    save.hidden = !data.canEdit;
    container.append(interest, price, field('Private note (never sent to the seller)', comment), save);
  }
});

registerSection('listing', {
  id: 'seller-update',
  title: 'Seller update',
  order: 20,
  visible: (listing, ctx) => listing.canEdit !== false || ctx.can('seller-update.view', 'agency'),
  async render(container, listing, ctx) {
    const path = 'features/seller-updates/' + encodeURIComponent(listing.id);
    let data = await ctx.api(path);
    const lastLine = () => data.last ? 'Last update ' + timeFormat.format(new Date(data.last.at)) + ' by ' + data.last.by + '.' : 'No update made yet.';
    // Someone who cannot send one sees when it last happened, not a message they can do nothing with.
    if (!data.canSend) {
      container.append(statusLine(lastLine()), statusLine('The listing’s agents and managers send these.'));
      return;
    }
    const last = statusLine('');
    const from = dateRow('From', { value: data.from, distance: false, onChange: load });
    const to = dateRow('To', { value: data.to, distance: false, onChange: load });
    const next = element('textarea');
    next.rows = 2;
    next.maxLength = 600;
    next.placeholder = 'For example: show house on Sunday.';
    const text = element('textarea', 'feature-update');
    text.rows = 12;
    const error = element('p', 'notice error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const flags = statusLine('', 'warn');
    const notes = element('details', 'workspace-disclosure');
    const actions = element('div', 'crm-actions');
    const reach = statusLine('');

    function write() {
      text.value = [data.greeting, data.body, next.value.trim() ? 'Next step: ' + next.value.trim() : '', data.signoff].filter(Boolean).join('\n\n');
    }
    function draw() {
      last.textContent = lastLine();
      flags.textContent = (data.seller?.flags ?? []).map(flag => flag.label).join(' · ');
      flags.hidden = !flags.textContent;
      whatsApp.hidden = !data.seller?.phone;
      email.hidden = !data.seller?.email;
      reach.textContent = !data.seller ? 'Choose the seller under Mandate and disclosure to send this by WhatsApp or email.'
        : !data.seller.phone && !data.seller.email ? 'Add a phone number or email address to ' + data.seller.name + ' to send this.' : 'To ' + data.seller.name + '.';
      notes.hidden = !data.notes.length;
      notes.replaceChildren(element('summary', '', 'Private viewing notes (not in the update)'),
        ...data.notes.map(note => element('p', 'form-note', formatDay(note.date) + ': ' + note.comment)));
      write();
    }
    async function load() {
      error.hidden = true;
      try {
        data = await ctx.api(path + '?' + new URLSearchParams({ from: from.input.value, to: to.input.value }));
        draw();
      } catch (problem) { error.textContent = problem.message; error.hidden = false; }
    }
    // Copying, printing or opening a message counts as the update being made.
    async function made(message) {
      try {
        await ctx.api(path, { method: 'POST', data: { from: from.input.value, to: to.input.value } });
        await load();
        await ctx.changed();
        SylonUI.toast(message);
      } catch (problem) { error.textContent = problem.message; error.hidden = false; }
    }
    function follow(url, newTab) {
      const link = element('a');
      link.href = url;
      if (newTab) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
      link.click();
    }
    const copy = button('Copy text', async () => {
      try { await navigator.clipboard.writeText(text.value); }
      catch { text.select(); document.execCommand('copy'); }
      await made('Update copied.');
    }, true);
    const print = button('Print', () => {
      const sheet = element('div', 'feature-update-print');
      sheet.append(element('h2', '', data.subject), element('p', '', text.value));
      printDocument(sheet);
      void made('Update recorded.');
    });
    const whatsApp = button('WhatsApp', () => {
      follow('https://wa.me/' + data.seller.phone.replace(/\D/g, '') + '?text=' + encodeURIComponent(text.value), true);
      void made('Opened in WhatsApp. Send it from there.');
    });
    const email = button('Email', () => {
      follow('mailto:' + encodeURIComponent(data.seller.email).replace('%40', '@') + '?subject=' + encodeURIComponent(data.subject) + '&body=' + encodeURIComponent(text.value));
      void made('Opened in your email app. Send it from there.');
    });
    actions.append(copy, print, whatsApp, email);
    next.addEventListener('input', write);
    const period = element('div', 'fields');
    period.append(from, to, field('Next step', next));
    draw();
    container.append(last, period, field('Update for the seller', text), flags, reach, actions, error, notes);
    if (ctx.can('seller-update.settings', 'agency')) container.append(settingsLink('seller-update-reminders', 'Change when you are reminded'));
  }
});

// How often to be reminded: the agency's choice, or your own when you work alone.
registerSection('agency', {
  id: 'seller-update-reminders',
  title: 'Seller update reminders',
  visible: (record, ctx) => ctx.can('seller-update.settings', 'agency'),
  async render(container, record, ctx) {
    let { days } = await ctx.api('features/seller-updates/settings');
    const input = element('input');
    input.type = 'number';
    input.min = '0';
    input.max = '365';
    input.value = String(days);
    const put = value => ctx.api('features/seller-updates/settings', { method: 'PUT', data: { days: value } });
    container.append(field('Days without an update before a reminder (0 turns it off)', input), saveButton({ async save() {
      const before = days;
      await put(Number(input.value));
      days = Number(input.value);
      await ctx.changed();
      return { message: 'Saved.', undo: async () => { await put(before); days = before; await ctx.changed(); await ctx.refresh(); } };
    } }));
  }
});
