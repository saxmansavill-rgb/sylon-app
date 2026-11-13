const root = document.documentElement;
const active = root.hasAttribute('data-desktop-launch');
const motion = active && matchMedia('(prefers-reduced-motion: reduce)');
const controls = active ? ['main', 'workspace-sidebar', 'workspace-skip', 'account-gate']
  .map(id => document.getElementById(id)) : [];

// Give the logo a short first paint while the workspace requests run in parallel.
const firstPaint = active && !motion.matches
  ? new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 180))))
  : null;
for (const control of controls) control.inert = true;

export async function finishDesktopLaunch() {
  if (!active) return;
  const animations = [];
  const interruption = new AbortController();
  const stop = () => animations.forEach(animation => animation.cancel());
  try {
    const brand = document.querySelector('#workspace-sidebar .brand');
    if (motion.matches || !brand.getClientRects().length || document.hidden) return;
    await firstPaint;
    if (motion.matches || document.hidden) return;
    const variant = root.dataset.theme === 'light' ? '.brand-light' : '.brand-dark';
    const logo = document.querySelector('.desktop-launch ' + variant);
    const destination = brand.querySelector(variant);
    const from = logo.getBoundingClientRect();
    const to = destination.getBoundingClientRect();
    if (!from.width || !to.width) return;

    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const ease = 'cubic-bezier(.2, .72, .3, 1)';
    const signal = interruption.signal;
    window.addEventListener('resize', stop, { signal });
    document.addEventListener('visibilitychange', stop, { signal });
    motion.addEventListener('change', stop, { signal });
    animations.push(
      logo.animate([{ transform: 'none' }, {
        transform: `translate(${dx}px, ${dy}px) scale(${to.width / from.width})`
      }], { duration: 500, easing: ease, fill: 'forwards' }),
      document.querySelector('.desktop-launch-background').animate(
        [{ opacity: 1 }, { opacity: 0 }], { duration: 255, easing: ease, fill: 'forwards' }
      ),
      brand.querySelector(':scope > span').animate(
        [{ clipPath: 'inset(0 100% 0 0)', transform: 'translateX(-5px)' },
          { clipPath: 'inset(0 0 0 0)', transform: 'none' }],
        { delay: 335, duration: 230, easing: ease, fill: 'both' }
      )
    );
    root.dataset.launchReveal = '';
    await Promise.allSettled(animations.map(animation => animation.finished));
  } catch (error) {
    console.warn('Could not play the desktop launch animation.', error);
  } finally {
    interruption.abort();
    delete root.dataset.desktopLaunch;
    delete root.dataset.launchReveal;
    stop();
    for (const control of controls) control.inert = false;
  }
}
