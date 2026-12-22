// "Choose a message" beside Call, WhatsApp and Email, and "Share" on a listing. The person reads the words, changes
// what they like and sends them from their own app.
import { button, context, element, field, printDocument, statusLine } from './record-sections.js';
import { sendLink } from './send-links.js';

const nameKey = 'sylon-my-name';
const myName = () => { try { return localStorage.getItem(nameKey) ?? ''; } catch { return ''; } };
const keepName = value => { try { localStorage.setItem(nameKey, value); } catch {} };
export const maySend = () => context().can('conversation.edit');

function dialogFor(title) {
  const dialog = element('dialog', 'send-dialog');
  const header = element('div', 'editor-header');
  const heading = element('h2', '', title);
  heading.id = 'send-title-' + crypto.randomUUID();
  const close = element('button', 'sylon-btn button close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => dialog.close());
  header.append(heading, close);
  const body = element('div', 'crm-form');
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.append(header, body);
  // Following a link elsewhere in the app leaves this behind.
  const leave = () => dialog.close();
  window.addEventListener('hashchange', leave);
  dialog.addEventListener('close', () => { window.removeEventListener('hashchange', leave); dialog.remove(); });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, body };
}

async function copy(text, area) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const hidden = element('textarea', 'sr-only');
    hidden.value = text;
    area.append(hidden);
    hidden.select();
    const done = document.execCommand('copy');
    hidden.remove();
    return done;
  }
}

function open(url) {
  const link = element('a');
  link.href = url;
  if (url.startsWith('https:')) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
  link.click();
}

// Copy, WhatsApp and Email for whatever is in the box now.
function senders({ area, message, reach, subject, sent, anyone = false }) {
  const actions = element('div', 'crm-actions');
  const via = (label, channel, to) => button(label, async () => {
    const link = sendLink(channel, { to, subject: subject(), text: message.value });
    if (!link.fits) {
      if (!await copy(message.value, area)) { SylonUI.toast('This is too long to open. Select the text and copy it.'); return; }
      SylonUI.toast('Too long to hand over, so it was copied. Paste it into the message.');
    }
    open(link.url);
    sent(label);
  }, true);
  if (anyone || reach?.whatsapp) actions.append(via('WhatsApp', 'whatsapp', reach?.whatsapp ?? ''));
  if (anyone || reach?.email) actions.append(via('Email', 'email', reach?.email ?? ''));
  actions.append(button('Copy', async () => {
    if (await copy(message.value, area)) { SylonUI.toast('Message copied.'); sent('Other'); }
    else SylonUI.toast('Could not copy. Select the text and copy it.');
  }));
  return actions;
}

// Offered, never automatic: the person says they have sent it.
function logger({ log }) {
  let channel = 'Other';
  const control = button('Log as contacted', async () => {
    const done = SylonUI.beginButton(control);
    if (!done) return;
    try {
      await log(channel);
      done('Logged.');
      control.textContent = 'Logged';
      control.disabled = true;
    } catch (problem) { done(); SylonUI.toast(problem.message); }
  });
  control.used = used => {
    channel = used;
    control.disabled = false;
    control.textContent = 'Log as contacted';
  };
  return control;
}

function logContact({ leadId, contactId, name, listingId, message, after }) {
  return async channel => {
    const ctx = context();
    if (leadId) await ctx.api('leads/' + encodeURIComponent(leadId), { method: 'POST', data: { action: 'log-contact', channel } });
    else await ctx.api('conversations', { method: 'POST', key: crypto.randomUUID(), data: {
      contactId, contact: name, channel, listingId: listingId(), notes: ('Message sent:\n' + message.value).slice(0, 4000), nextAction: '', followUp: ''
    } });
    await ctx.changed();
    await after?.();
  };
}

function yourName(load) {
  const input = element('input');
  input.maxLength = 100;
  input.autocomplete = 'name';
  input.value = myName();
  input.addEventListener('change', () => { keepName(input.value.trim()); load(); });
  return field('Your name (to sign messages)', input);
}

// Asks before throwing away words the person has typed.
function editor(rows) {
  const message = element('textarea', 'feature-update');
  message.rows = rows;
  message.maxLength = 4000;
  let written = '';
  return {
    message,
    keep: () => message.value === written || confirm('Replace what you have written?'),
    set(text) { written = message.value = text; }
  };
}

export function chooseMessage({ kind, id, after }) {
  const ctx = context();
  const { dialog, body } = dialogFor('Choose a message');
  const picker = element('select');
  const listing = element('select');
  const { message, keep, set } = editor(10);
  const flags = statusLine('', 'warn');
  const missing = statusLine('');
  const error = element('p', 'notice error');
  error.setAttribute('role', 'alert');
  const rest = element('div', 'crm-form');
  error.hidden = true;
  rest.hidden = true;
  const waiting = statusLine('Loading…');
  body.append(waiting, error, rest);
  let data;
  let chosenMessage = '';
  let chosenListing = '';
  let request = 0;
  const current = () => data.messages.find(row => row.id === picker.value) ?? data.messages[0];
  const show = () => {
    const row = current();
    chosenMessage = picker.value = row.id;
    set(row.text);
    missing.textContent = row.missing.length ? 'Not filled in: ' + row.missing.map(key => ({ contact: 'their name', listing: 'a listing', viewing: 'a viewing', agent: 'your name' })[key] ?? key).join(', ') + '. Read it through before you send it.' : '';
    missing.hidden = !row.missing.length;
  };
  picker.addEventListener('change', () => { if (keep()) show(); else picker.value = chosenMessage; });
  listing.addEventListener('change', () => { if (keep()) load(); else listing.value = chosenListing; });

  const path = () => 'features/messages/' + kind + '/' + encodeURIComponent(id) + '?' +
    new URLSearchParams({ me: myName(), ...(data ? { listing: listing.value } : {}) });
  async function load() {
    const sequence = ++request;
    error.hidden = true;
    try {
      const result = await ctx.api(path());
      if (sequence !== request) return;
      const first = !data;
      data = result;
      waiting.remove();
      if (first) build();
      chosenListing = listing.value;
      picker.replaceChildren(...data.messages.map(row => new Option(row.name, row.id)));
      picker.value = chosenMessage || data.messages[0].id;
      show();
    } catch (problem) {
      if (sequence !== request) return;
      waiting.remove();
      error.textContent = problem.message;
      error.hidden = false;
    }
  }

  function build() {
    rest.hidden = false;
    flags.textContent = data.flags.map(flag => flag.label).join(' · ');
    flags.hidden = !flags.textContent;
    listing.replaceChildren(new Option('No listing', ''), ...data.listings.map(row => new Option(row.title, row.id)));
    listing.value = chosenListing = data.listingId;
    const log = data.canLog && logger({ log: logContact({ leadId: kind === 'lead' ? id : '', contactId: data.contactId, name: data.name,
      listingId: () => listing.value, message, after }) });
    const actions = senders({ area: dialog, message, reach: data.reach, subject: () => current().subject, sent: channel => log && log.used(channel) });
    const wording = button('Change the wording', () => changeWording(current()));
    wording.classList.add('feature-settings-link');
    rest.append(field('Message', picker), field('Listing', listing), ...(data.needsName ? [yourName(() => { if (keep()) load(); })] : []),
      flags, field('Text', message), missing, ...(data.reach.note ? [element('p', 'form-note', data.reach.note)] : []), actions,
      ...(log ? [log] : []), wording);
  }

  // Agencies change the words with the reply templates they already have: one saved under the same name is used instead.
  function changeWording(row) {
    const work = document.getElementById('work-editor');
    document.getElementById('template-open').click();
    const prefill = new MutationObserver(() => {
      const form = document.getElementById('work-form');
      if (!work.open || !form.elements.text || !form.elements.name) return;
      prefill.disconnect();
      form.elements.name.value = row.name;
      form.elements.text.value = row.wording;
      work.addEventListener('close', () => { if (dialog.isConnected) load(); }, { once: true });
    });
    prefill.observe(work, { attributes: true, subtree: true, childList: true });
  }
  load();
}

// Adds "Choose a message" to the Call, WhatsApp and Email buttons, only where there is somewhere to write to.
export function withMessage(nodes, reach, options) {
  if (!reach?.whatsapp && !reach?.email) return nodes;
  const actions = nodes[0];
  actions.append(button('Choose a message', () => chooseMessage(options)));
  return nodes;
}

export function shareListing({ listingId, contactId = '' }) {
  const ctx = context();
  const { dialog, body } = dialogFor('Share listing');
  const { message, keep, set } = editor(12);
  const waiting = statusLine('Loading…');
  const error = element('p', 'notice error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const address = element('input');
  address.type = 'checkbox';
  const what = element('p', 'form-note');
  const warnings = statusLine('', 'warn');
  body.append(waiting, error);
  let data;
  let photo;
  let request = 0;

  const show = () => {
    set(data.text);
    what.textContent = 'This shares: ' + data.shares.join(', ') + '. Never the seller’s details.';
    warnings.textContent = data.warnings.join(' ');
    warnings.hidden = !data.warnings.length;
  };
  async function load() {
    const sequence = ++request;
    error.hidden = true;
    try {
      const result = await ctx.api('features/messages/share/' + encodeURIComponent(listingId) + '?' +
        new URLSearchParams({ me: myName(), ...(contactId ? { contact: contactId } : {}), ...(address.checked ? { address: '1' } : {}) }));
      if (sequence !== request) return;
      const first = !data;
      data = result;
      waiting.remove();
      if (first) build();
      show();
    } catch (problem) {
      if (sequence !== request) return;
      waiting.remove();
      error.textContent = problem.message;
      error.hidden = false;
    }
  }

  async function print() {
    const sheet = element('article', 'share-print');
    if (data.photo) {
      const picture = element('img');
      picture.src = data.photo;
      picture.alt = '';
      try { await picture.decode(); sheet.append(picture); }
      catch { SylonUI.toast('The photo could not be loaded, so it is left off.'); }
    }
    const [heading, ...rest] = message.value.trim().split('\n');
    sheet.append(element('h2', '', heading), element('p', '', rest.join('\n').trim()));
    printDocument(sheet);
  }

  // The photo is fetched ahead, so the share sheet opens straight from the tap.
  async function fetchPhoto() {
    if (!data.photo || !navigator.share) return;
    try {
      const blob = await (await fetch(data.photo)).blob();
      photo = new File([blob], 'listing.' + (blob.type.split('/')[1] ?? 'jpg'), { type: blob.type });
    } catch {}
  }

  function build() {
    const { to } = data;
    if (to) dialog.querySelector('h2').textContent = 'Share with ' + to.name;
    const log = to?.canLog && logger({ log: logContact({ contactId: to.contactId, name: to.name, listingId: () => listingId, message }) });
    const actions = senders({ area: dialog, message, reach: to?.reach, anyone: !to, subject: () => data.subject, sent: channel => log && log.used(channel) });
    if (!to && navigator.share) actions.append(button('More ways to share', async () => {
      const content = { title: data.subject, text: message.value };
      if (photo && navigator.canShare?.({ ...content, files: [photo] })) content.files = [photo];
      try { await navigator.share(content); }
      catch (problem) { if (problem.name !== 'AbortError') SylonUI.toast('Could not open the share list. Copy the text instead.'); }
    }));
    actions.append(button('Print', print));
    const tick = element('label', 'lead-checkbox');
    tick.append(address, element('span', '', 'Include the name or street address: ' + data.listingName));
    tick.hidden = !data.canAddress;
    address.addEventListener('change', () => { if (keep()) load(); else address.checked = !address.checked; });
    const flags = statusLine((to?.flags ?? []).map(flag => flag.label).join(' · '), 'warn');
    flags.hidden = !flags.textContent;
    body.append(...(data.needsName ? [yourName(() => { if (keep()) load(); })] : []), flags, tick, field('Text', message), what, warnings,
      ...(to?.reach.note ? [element('p', 'form-note', to.reach.note)] : []), actions, ...(log ? [log] : []));
    fetchPhoto();
  }
  load();
}
