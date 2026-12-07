{
  const { protocol, pathname, search, hash } = location;
  if ((protocol === 'sylon:' || window.sylonLaunch) && pathname === '/') {
    const root = document.documentElement;
    root.dataset.desktop = '';
    if (/Mac/i.test(globalThis.navigator?.platform ?? '')) root.dataset.platform = 'mac';
    let saved;
    try { saved = localStorage.getItem('sylon-theme'); } catch {}
    root.dataset.theme = saved === 'light' || (!saved && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
    if (search === '?launch') {
      history.replaceState(history.state, '', pathname + hash);
      root.dataset.desktopLaunch = '';
    }
  }
}
