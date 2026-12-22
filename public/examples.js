// Example records for someone working alone: the offer on an empty Overview, the banner while they are there and
// removing them again. The server decides what may be removed (demo-data.mjs).
export function setupExamples({ api, session, changed }) {
  const byId = id => document.getElementById(id);
  const banner = byId('examples-banner');
  const offer = byId('examples-offer');
  const remove = byId('examples-remove');
  const note = byId('examples-note');
  let loaded = false;
  let removed = '';

  async function send(button, action, done) {
    const finished = SylonUI.beginButton(button);
    if (!finished) return;
    note.hidden = true;
    try {
      const result = await api('demo-data', { method: 'POST', data: { action } });
      finished(done);
      if (action === 'remove') {
        removed = 'Examples removed.' + (result.kept ? ' ' + result.kept + (result.kept === 1 ? ' record' : ' records') +
          ' you changed or used ' + (result.kept === 1 ? 'was' : 'were') + ' kept.' : '');
      }
      await changed();
      if (action === 'remove') byId('notification').textContent = removed;
      byId('overview-title').focus();
    } catch (error) {
      finished();
      note.textContent = error.message;
      note.hidden = false;
    }
  }
  offer.addEventListener('click', () => { removed = ''; location.hash = '#overview'; void send(offer, 'add', 'Examples added.'); });
  remove.addEventListener('click', () => {
    if (confirm('Remove the example records? Anything you added or changed stays.')) void send(remove, 'remove', 'Examples removed.');
  });
  byId('examples-dismiss').addEventListener('click', () => { removed = ''; render(); });

  // started: what the person has of their own, which decides whether the offer still makes sense.
  function render(workspace) {
    if (workspace) loaded = { examples: workspace.examples, empty: workspace.started && !Object.values(workspace.started).some(Boolean) };
    // Just me, on their own computer. The server offers examples nowhere else.
    const alone = session()?.mode === 'desktop';
    const here = Boolean(alone && loaded?.examples);
    banner.hidden = !here && !removed;
    byId('examples-text').textContent = here ? 'These are example records so you can look around. Nothing in them is real.' : removed;
    remove.hidden = !here;
    byId('examples-dismiss').hidden = here;
    offer.closest('p').hidden = !(alone && loaded?.empty && !loaded.examples);
  }
  return { render };
}
