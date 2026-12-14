// Each member's remembered list filters and the people they can narrow lists to (F7).
// One request per page load (signing in or out reloads the page); each page restores its filters from here and saves them
// whenever they change, so they come back after signing out and in, on any computer.
export function setupSavedFilters({ api }) {
  let loading;
  let saved = {};
  let agents = [];

  const load = () => loading ??= api('filters').then(result => {
    saved = result.saved ?? {};
    agents = result.agents ?? [];
  }, () => { loading = undefined; });

  // Fill an agent select: everyone in reach, plus "all". Hidden when there is no one else to choose (agents, demo).
  function fill(select, value = '', everyone = 'All agents') {
    const current = agents.some(row => row.id === value) ? value : '';
    select.replaceChildren(new Option(everyone, ''), ...agents.map(row => new Option(row.name, row.id)));
    select.value = current;
    const field = select.closest('.field') ?? select;
    field.hidden = agents.length < 2;
    return current;
  }

  // One colour per agent, in roster order, for the calendar. Anyone outside the list (or no one) gets none.
  function colour(id) {
    const index = agents.findIndex(row => row.id === id);
    return index < 0 ? '' : 'var(--agent-' + (index % 8 + 1) + ')';
  }

  async function save(page, values) {
    saved = { ...saved, [page]: values };
    try { saved = (await api('filters', { method: 'PUT', data: { page, values } })).saved ?? saved; } catch {}
  }

  return {
    load, fill, colour, save,
    get: page => saved[page] ?? {},
    agents: () => agents,
    name: id => agents.find(row => row.id === id)?.name ?? ''
  };
}
