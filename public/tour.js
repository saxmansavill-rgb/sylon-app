const steps = [
  {
    page: 'overview', target: '.followup-panel', prefer: 'right',
    title: 'See what needs you today',
    description: 'Open a due follow-up to see the conversation. Use the bell above for unread alerts.'
  },
  {
    page: 'listings', target: '[data-view="listings"] [data-create="listings"]', prefer: 'left',
    title: 'Add a property',
    description: 'Start a listing here. You can add property details, a photo and a Property24 link.'
  },
  {
    page: 'inbox', target: '#inbox-channel', prefer: 'below',
    title: 'Find your conversations',
    description: 'See WhatsApp messages and conversations you’ve logged. Use Channel to narrow the inbox.'
  },
  {
    page: 'assistant', target: '#question', prefer: 'above',
    title: 'Ask Sylon',
    description: 'Ask what’s due or request a draft reply. You decide what to send.'
  }
];
const desktopFirstStep = {
  page: 'overview', target: '#overview-enquiry', prefer: 'below',
  title: 'Add your first enquiry',
  description: 'Save a new lead from the overview. Find their details, next steps and related work in Leads & contacts.'
};

const gap = 15;
const margin = 14;
const seenKey = 'sylon-tour-seen';
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

export function setupWorkspaceTour({ navigate, preference, canStart, restoreFocus }) {
  const byId = id => document.getElementById(id);
  const layer = byId('workspace-tour');
  const callout = layer.querySelector('.tour-callout');
  const spotlight = layer.querySelector('.tour-spotlight');
  const copy = layer.querySelector('.tour-copy');
  const title = byId('tour-title');
  const description = byId('tour-description');
  const startButton = byId('tour-start');
  const back = byId('tour-back');
  const next = byId('tour-next');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const moves = new Map();
  const positions = new Map();
  let stepIndex = 0;
  let frame;
  let scrollReturn;

  function currentStep() {
    // With no follow-up to open (a new workspace), the first step starts with an enquiry instead.
    const empty = !document.querySelector('#urgent-followup-records li') && !byId('overview-enquiry').hidden;
    return stepIndex === 0 && (document.documentElement.hasAttribute('data-desktop') || empty) ? desktopFirstStep : steps[stepIndex];
  }

  function bounds() {
    const viewport = window.visualViewport;
    const styles = getComputedStyle(layer);
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    return {
      left: left + margin + parseFloat(styles.paddingLeft),
      top: top + margin + parseFloat(styles.paddingTop),
      right: left + Math.min(viewport?.width ?? innerWidth, document.documentElement.clientWidth) - margin - parseFloat(styles.paddingRight),
      bottom: top + (viewport?.height ?? innerHeight) - margin - parseFloat(styles.paddingBottom)
    };
  }

  function move(node, x, y, animate) {
    const transform = 'translate3d(' + x + 'px, ' + y + 'px, 0)';
    if (positions.get(node) === transform) return;
    positions.set(node, transform);
    const from = animate ? getComputedStyle(node).transform : undefined;
    moves.get(node)?.cancel();
    node.style.transform = transform;
    if (from && from !== 'none') {
      moves.set(node, node.animate([{ transform: from }, { transform }], {
        duration: 180, easing: 'cubic-bezier(.2, .72, .3, 1)'
      }));
    }
  }

  function targetForStep() {
    const step = currentStep();
    const target = document.querySelector(step.target);
    return target ?? (step.fallback ? document.querySelector(step.fallback) : null);
  }

  function position(animate = false) {
    const target = targetForStep();
    if (!target?.getClientRects().length) return false;
    const rect = target.getBoundingClientRect();
    const edge = bounds();
    const outside = rect.bottom < edge.top - margin || rect.top > edge.bottom + margin;
    layer.toggleAttribute('data-target-offscreen', outside);
    const room = {
      right: edge.right - rect.right - gap,
      below: edge.bottom - rect.bottom - gap,
      above: rect.top - edge.top - gap,
      left: rect.left - edge.left - gap
    };
    const isVertical = side => side === 'above' || side === 'below';
    callout.style.maxWidth = Math.max(0, edge.right - edge.left) + 'px';
    callout.style.maxHeight = Math.max(100, edge.bottom - edge.top) + 'px';
    const width = callout.offsetWidth;
    const prefer = currentStep().prefer;
    const order = [prefer, ...['below', 'above', 'right', 'left'].filter(side => side !== prefer)];
    const side = order.find(side => room[side] >= (isVertical(side) ? callout.offsetHeight : width))
      ?? (room.below >= room.above ? 'below' : 'above');
    if (isVertical(side) && room[side] > 115 && room[side] < callout.offsetHeight) {
      callout.style.maxHeight = Math.floor(room[side]) + 'px';
    }

    const height = callout.offsetHeight;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const x = clamp(side === 'right' ? rect.right + gap : side === 'left' ? rect.left - width - gap : centerX - width / 2,
      edge.left, edge.right - width);
    const y = clamp(side === 'below' ? rect.bottom + gap : side === 'above' ? rect.top - height - gap : centerY - 32,
      edge.top, edge.bottom - height);
    callout.dataset.side = side;
    callout.style.setProperty('--tour-pointer', (isVertical(side)
      ? clamp(centerX - x, 17, width - 17) : clamp(centerY - y, 17, height - 17)) + 'px');
    spotlight.style.width = (rect.width + 10) + 'px';
    spotlight.style.height = (rect.height + 10) + 'px';
    const shouldAnimate = animate && layer.hasAttribute('data-positioned') && !reducedMotion.matches;
    move(spotlight, rect.left - 5, rect.top - 5, shouldAnimate);
    move(callout, x, y, shouldAnimate);
    layer.dataset.positioned = '';
    return true;
  }

  function schedulePosition() {
    if (layer.hidden || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      position();
    });
  }

  function showStep() {
    const step = currentStep();
    navigate(step.page);
    const target = targetForStep();
    byId('tour-progress').textContent = 'Step ' + (stepIndex + 1) + ' of ' + steps.length;
    title.textContent = step.title;
    description.textContent = step.emptyDescription && target?.matches(step.fallback) ? step.emptyDescription : step.description;
    back.disabled = stepIndex === 0;
    next.textContent = stepIndex === steps.length - 1 ? 'Finish tour' : 'Next';

    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      target?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      if (!position(true)) {
        finish();
        return;
      }
      copy.scrollTop = 0;
      title.focus({ preventScroll: true });
      if (!reducedMotion.matches) {
        moves.get(copy)?.cancel();
        moves.set(copy, copy.animate([{ opacity: .6, translate: '0 4px' }, { opacity: 1, translate: '0 0' }], {
          duration: 160, easing: 'ease-out'
        }));
      }
    });
  }

  function start(automatic = false) {
    if (!layer.hidden || startButton.disabled || !canStart() || document.querySelector('dialog[open]')) return;
    const seen = preference(seenKey);
    if (automatic && seen !== null) return;
    if (seen === null) preference(seenKey, 'yes');
    // If the browser cannot persist the flag, keep the tour available from Help.
    if (automatic && preference(seenKey) !== 'yes') return;

    scrollReturn = { left: scrollX, top: scrollY, behavior: 'instant' };
    stepIndex = 0;
    layer.hidden = false;
    showStep();
  }

  function finish(restore = true, focus = true) {
    if (layer.hidden) return;
    cancelAnimationFrame(frame);
    frame = undefined;
    for (const animation of moves.values()) animation.cancel();
    moves.clear();
    positions.clear();
    layer.hidden = true;
    delete layer.dataset.positioned;
    delete layer.dataset.targetOffscreen;
    callout.style.removeProperty('transform');
    spotlight.style.removeProperty('transform');
    if (restore) {
      navigate();
      window.scrollTo(scrollReturn);
    }
    if (focus) restoreFocus();
  }

  byId('tour-skip').addEventListener('click', () => finish());
  back.addEventListener('click', () => {
    stepIndex -= 1;
    showStep();
  });
  next.addEventListener('click', () => {
    if (stepIndex === steps.length - 1) finish();
    else {
      stepIndex += 1;
      showStep();
    }
  });
  document.addEventListener('keydown', event => {
    if (!layer.hidden && event.key === 'Escape') {
      event.preventDefault();
      finish();
    }
  });
  document.addEventListener('click', event => {
    if (!layer.hidden && event.target.closest('a[href^="#"]')) finish(true, false);
  });
  document.addEventListener('focusin', event => {
    if (!layer.hidden && event.target.closest('dialog[open]')) {
      history.replaceState(history.state, '', '#' + steps[stepIndex].page);
      finish(false, false);
    }
  });
  window.addEventListener('scroll', schedulePosition, { passive: true });
  window.addEventListener('resize', schedulePosition);
  window.visualViewport?.addEventListener('resize', schedulePosition);
  window.visualViewport?.addEventListener('scroll', schedulePosition);
  new ResizeObserver(schedulePosition).observe(document.querySelector('.workspace'));

  return {
    start: () => start(),
    startOnFirstVisit: () => start(true),
    stopForNavigation: () => finish(false, false)
  };
}
