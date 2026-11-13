const root = document.documentElement;
const active = root.hasAttribute('data-desktop-launch');
const motion = active && matchMedia('(prefers-reduced-motion: reduce)');
const controls = active ? ['main', 'workspace-sidebar', 'workspace-skip', 'account-gate']
  .map(id => document.getElementById(id)) : [];
const splash = active ? document.querySelector('.desktop-launch') : null;
const logoVariant = root.dataset.theme === 'light' ? '.brand-light' : '.brand-dark';
const logo = splash?.querySelector(logoVariant);
const settle = 'cubic-bezier(.22, .75, .25, 1)';

async function holdOpeningFrame() {
  // Start the hold after the native window shows and the large logo can be painted.
  await Promise.all([window.sylonLaunch?.whenShown(), logo.decode().catch(() => {})]);
  if (motion.matches) return;
  await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 700)));
}

const openingFrame = active && !motion.matches ? holdOpeningFrame() : null;
for (const control of controls) control.inert = true;

export async function finishDesktopLaunch() {
  if (!active) return;
  const animations = [];
  const interruption = new AbortController();
  const stop = () => animations.forEach(animation => animation.cancel());
  try {
    const sidebar = document.getElementById('workspace-sidebar');
    const brand = sidebar.querySelector('.brand');
    if (motion.matches || !brand.getClientRects().length) return;
    await openingFrame;
    if (motion.matches || document.hidden) return;
    const destination = brand.querySelector(logoVariant);
    const from = logo.getBoundingClientRect();
    const to = destination.getBoundingClientRect();
    if (!from.width || !to.width) return;

    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const signal = interruption.signal;
    window.addEventListener('resize', stop, { signal });
    document.addEventListener('visibilitychange', stop, { signal });
    motion.addEventListener('change', stop, { signal });
    const reveal = (element, offset, duration, delay = 0) => element.animate(
      [{ opacity: 0, transform: offset }, { opacity: 1, transform: 'none' }],
      { duration, delay, easing: settle, fill: 'both' }
    );
    animations.push(
      logo.animate([{ transform: 'none' }, {
        transform: `translate(${dx}px, ${dy}px) scale(${to.width / from.width})`
      }], { duration: 770, easing: 'cubic-bezier(.48, .03, .2, 1)', fill: 'forwards' }),
      splash.querySelector('.desktop-launch-background').animate(
        [{ opacity: 1 }, { opacity: 0 }], { duration: 470, easing: 'ease-in-out', fill: 'forwards' }
      ),
      reveal(sidebar, 'translateX(-24px)', 650),
      reveal(document.querySelector('.desktop-titlebar > span'), 'translateY(-5px)', 470, 140),
      reveal(document.querySelector('.topbar'), 'translateY(-10px)', 560, 140),
      reveal(document.querySelector('.workspace'), 'translateY(24px)', 620, 200),
      brand.querySelector(':scope > span').animate(
        [{ clipPath: 'inset(0 100% 0 0)', transform: 'translateX(-8px)' },
          { clipPath: 'inset(0 0 0 0)', transform: 'none' }],
        { delay: 650, duration: 290, easing: settle, fill: 'both' }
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
