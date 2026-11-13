{
  const { protocol, pathname, search, hash } = location;
  if (protocol === 'sylon:' && pathname === '/') {
    const root = document.documentElement;
    root.dataset.desktop = '';
    try { root.dataset.theme = localStorage.getItem('sylon-theme') === 'light' ? 'light' : 'dark'; } catch {}
    if (search === '?launch') {
      history.replaceState(history.state, '', pathname + hash);
      root.dataset.desktopLaunch = '';
    }
  }
}
