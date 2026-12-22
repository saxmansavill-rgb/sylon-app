// Sylon on your phone, for members of an agency: the address, and how to put it on the home screen.
export function setupPhone({ session }) {
  const byId = id => document.getElementById(id);
  const dialog = byId('phone-dialog');
  const card = byId('phone-card');
  const address = location.origin;
  const key = () => 'sylon-phone-hidden-' + (session()?.workspace?.id ?? '');
  const member = () => session()?.workspace?.kind === 'agency';
  byId('phone-address').textContent = address.replace(/^https?:\/\//, '');

  function show() {
    byId('phone-status').textContent = '';
    dialog.showModal();
    byId('phone-title').focus();
  }
  byId('phone-open').addEventListener('click', show);
  byId('phone-card-open').addEventListener('click', show);
  byId('phone-card-hide').addEventListener('click', () => {
    try { localStorage.setItem(key(), 'yes'); } catch {}
    card.hidden = true;
    byId('overview-title').focus();
  });
  byId('phone-copy').addEventListener('click', async () => {
    let copied = true;
    try { await navigator.clipboard.writeText(address); }
    catch {
      const range = document.createRange();
      range.selectNodeContents(byId('phone-address'));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      copied = false;
    }
    byId('phone-status').textContent = copied ? 'Address copied.' : 'The address is selected. Copy it from here.';
  });
  dialog.querySelector('.close').addEventListener('click', () => dialog.close());

  return { setSession() {
    let hidden = false;
    try { hidden = localStorage.getItem(key()) === 'yes'; } catch {}
    byId('phone-open').hidden = !member();
    // Someone already using it from their home screen needs no card.
    card.hidden = !member() || hidden || matchMedia('(display-mode: standalone)').matches;
  } };
}
