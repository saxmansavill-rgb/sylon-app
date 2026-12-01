// Native modal focus trapping does not lock the document's scroll container.
export function setupModalScrollLock() {
  const root = document.documentElement;
  let saved;
  let touch;
  const page = () => location.hash.split('/')[0] || '#overview';
  const dialogs = () => [...document.querySelectorAll('dialog[open]')].filter(dialog => dialog.matches(':modal'));
  function sync() {
    const open = dialogs().length > 0;
    if (open && !saved) {
      saved = { x: window.scrollX, y: window.scrollY, page: page() };
      root.style.setProperty('--modal-scroll-top', -saved.y + 'px');
      root.style.setProperty('--modal-scroll-left', -saved.x + 'px');
      root.setAttribute('data-modal-open', '');
    } else if (!open && saved) {
      const previous = saved;
      saved = undefined;
      root.removeAttribute('data-modal-open');
      root.style.removeProperty('--modal-scroll-top');
      root.style.removeProperty('--modal-scroll-left');
      window.scrollTo({ left: previous.x, top: page() === previous.page ? previous.y : 0, behavior: 'instant' });
    }
  }
  function canScroll(event, dx, dy) {
    const path = event.composedPath();
    const modal = path.find(element => element instanceof HTMLDialogElement && element.matches(':modal'));
    if (!modal) return dialogs().length === 0;
    if (!path.includes(modal)) return false;
    const rect = modal.getBoundingClientRect();
    const point = event.touches?.[0] ?? event;
    if (Number.isFinite(point.clientX) && (point.clientX < rect.left || point.clientX > rect.right || point.clientY < rect.top || point.clientY > rect.bottom)) return false;
    for (const element of path) {
      if (!(element instanceof HTMLElement)) continue;
      const style = getComputedStyle(element);
      if (dy && /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight &&
        (dy < 0 ? element.scrollTop > 0 : element.scrollTop + element.clientHeight < element.scrollHeight - 1)) return true;
      if (dx && /(auto|scroll)/.test(style.overflowX) && element.scrollWidth > element.clientWidth &&
        (dx < 0 ? element.scrollLeft > 0 : element.scrollLeft + element.clientWidth < element.scrollWidth - 1)) return true;
      if (element === modal) break;
    }
    return false;
  }
  document.addEventListener('wheel', event => {
    if (saved && !event.ctrlKey && !canScroll(event, event.deltaX, event.deltaY)) event.preventDefault();
  }, { passive: false, capture: true });
  document.addEventListener('touchstart', event => {
    const point = event.touches[0];
    touch = point && { x: point.clientX, y: point.clientY };
  }, { passive: true, capture: true });
  document.addEventListener('touchmove', event => {
    if (!saved || event.touches.length !== 1) return;
    const point = event.touches[0];
    const previous = touch;
    touch = { x: point.clientX, y: point.clientY };
    if (previous && !canScroll(event, previous.x - point.clientX, previous.y - point.clientY)) event.preventDefault();
  }, { passive: false, capture: true });
  new MutationObserver(sync).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  document.addEventListener('close', sync, true);
  sync();
}
