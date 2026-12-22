// Says who already has a new contact's phone number or email address, before a second one is saved. It asks the
// same question as a new enquiry, so only people this member may see are named. Saving anyway is always possible.
import { node, relatedLink, values } from './crm.js';

export function duplicateWarning({ api, form, box, save }) {
  let lookup = 0;
  let timer;
  let shown = new Set();
  let active = false;

  async function find() {
    const phones = values(form.elements.phones.value).slice(0, 8);
    const emails = values(form.elements.emails.value).slice(0, 8);
    const answers = await Promise.all(Array.from({ length: Math.max(phones.length, emails.length) }, (_, index) =>
      api('leads/duplicates', { method: 'POST', data: { phone: phones[index] ?? '', email: emails[index] ?? '' } })));
    const found = new Map();
    for (const match of answers.flatMap(answer => answer.matches)) {
      const row = found.get(match.id) ?? { ...match, ways: new Set() };
      for (const way of match.by.split(' and ')) row.ways.add(way);
      found.set(match.id, row);
    }
    return [...found.values()].slice(0, 3);
  }

  function show(matches) {
    shown = new Set(matches.map(row => row.id));
    box.replaceChildren(...matches.map(row => {
      const ways = ['phone number', 'email address'].filter(way => row.ways.has(way)).join(' and ');
      const line = node('p', 'This ' + ways + (row.ways.size > 1 ? ' are' : ' is') + ' already saved as ' + row.name + (row.archived ? ' (archived). ' : '. '));
      const link = relatedLink('Open contact', 'people', row.id);
      link.setAttribute('aria-label', 'Open contact: ' + row.name);
      line.append(link);
      return line;
    }));
    box.hidden = !matches.length;
    save.textContent = matches.length ? 'Save anyway' : 'Save contact';
  }

  async function check() {
    const request = ++lookup;
    try {
      const matches = await find();
      if (request === lookup && active) show(matches);
    } catch { /* The warning is a help; saving does not depend on it. */ }
  }

  for (const name of ['phones', 'emails']) form.elements[name].addEventListener('input', () => {
    if (!active) return;
    clearTimeout(timer);
    lookup++;
    timer = setTimeout(check, 400);
  });

  return {
    // `on` for a new contact only.
    reset(on) {
      active = on;
      clearTimeout(timer);
      lookup++;
      show([]);
    },
    // False when there is someone this person has not been shown yet: they are shown, and save again to carry on.
    async allows() {
      if (!active) return true;
      clearTimeout(timer);
      const request = ++lookup;
      let matches;
      try { matches = await find(); } catch { return true; }
      if (request !== lookup) return false;
      const unseen = matches.some(row => !shown.has(row.id));
      show(matches);
      return !unseen;
    }
  };
}
