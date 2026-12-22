// Pickers for records an agency has too many of to list in full: contacts and logged conversations. The <select>
// keeps its place in the form; a search box after it fills it with the first matches from the server. Choices
// already made stay selected, and a blank choice ("No contact") stays first.

const pending = new WeakMap();

export function searchPicker(select, { find, names, label }) {
  pending.get(select)?.remove();
  const box = document.createElement('input');
  box.type = 'search';
  box.className = 'picker-search';
  box.placeholder = label + '…';
  box.setAttribute('aria-label', label);
  box.autocomplete = 'off';
  box.spellcheck = false;
  select.after(box);
  pending.set(select, box);
  let timer;
  let request = 0;
  async function fill(query) {
    const sequence = ++request;
    let items;
    try { items = await find(query); } catch { return; }
    if (sequence !== request || !select.isConnected) return;
    const keep = [...select.options].filter(option => option.value === '' || option.selected);
    const kept = new Set(keep.map(option => option.value));
    select.replaceChildren(...keep, ...items.filter(([value]) => !kept.has(value)).map(([value, text]) => new Option(text, value)));
    return items;
  }
  box.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => fill(box.value.trim()), 250);
  });
  box.addEventListener('keydown', event => {
    // Enter searches now instead of submitting the form.
    if (event.key !== 'Enter') return;
    event.preventDefault();
    clearTimeout(timer);
    fill(box.value.trim());
  });
  (async () => {
    // Name the choices already made (a record may only know a contact's id), then offer the first matches.
    const unnamed = [...select.options].filter(option => option.value && (!option.text || option.text === option.value));
    if (unnamed.length && names) {
      try {
        const known = new Map(await names(unnamed.map(option => option.value)));
        for (const option of unnamed) option.text = known.get(option.value) ?? 'Contact no longer available';
      } catch {}
    }
    // Nobody to search yet: a new workspace keeps only the blank choice.
    if ((await fill(''))?.length === 0 && ![...select.options].some(option => option.value)) box.hidden = true;
  })();
  return box;
}

// Options for a contact picker before it searches: the blank choices and the contacts already chosen.
export function contactChoices(blank, selected = [], named = {}) {
  const ids = (Array.isArray(selected) ? selected : [selected]).filter(Boolean);
  return [...blank, ...ids.map(id => [id, named[id] ?? id])];
}

export function contactPicker(select, api, { archived = false, exclude = [] } = {}) {
  return searchPicker(select, {
    label: 'Search contacts',
    async find(q) {
      const { items } = await api('contact-options?' + new URLSearchParams({ q, ...(archived ? { archived: 'any' } : {}) }));
      return items.filter(row => !exclude.includes(row.id)).map(row => [row.id, row.name + (row.archived ? ' (archived)' : '')]);
    },
    async names(ids) {
      const { items } = await api('contact-options?' + new URLSearchParams({ ids: ids.join(',') }));
      return items.map(row => [row.id, row.name]);
    }
  });
}

export function conversationPicker(select, api) {
  return searchPicker(select, {
    label: 'Search conversations',
    async find(q) {
      const { rows } = await api('conversations?' + new URLSearchParams({ q, limit: '25' }));
      return rows.map(row => [row.id, row.contact + (row.channel ? ' · ' + row.channel : '')]);
    },
    async names(ids) {
      return Promise.all(ids.map(async id => [id, (await api('conversations/' + encodeURIComponent(id))).row.contact]));
    }
  });
}
