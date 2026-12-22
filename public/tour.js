// The opening tour: how a day works, on the real screens, in six steps. It suits who is looking (working alone, the
// agency's owner or an admin, someone who was invited, or a read-only member) and hands over to the getting started
// list. Only transform and opacity move, and with reduced motion only a plain fade.
const seenKey = 'sylon-tour-seen';
const margin = 12;
const gap = 14;
const pad = 5;
const glow = 4;
const radius = 16;
const corner = radius + glow;
const narrow = matchMedia('(max-width: 600px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
const shown = node => Boolean(node && !node.hidden && node.getBoundingClientRect().height > 0);
// The first of these that is on screen. A selector matching several things (a group of panels) explains them together.
function together(selectors) {
  for (const selector of selectors) {
    const nodes = [...document.querySelectorAll(selector)].filter(shown);
    if (!nodes.length) continue;
    const rects = nodes.map(node => node.getBoundingClientRect());
    const left = Math.min(...rects.map(rect => rect.left)), top = Math.min(...rects.map(rect => rect.top));
    const right = Math.max(...rects.map(rect => rect.right)), bottom = Math.max(...rects.map(rect => rect.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }
}

// What each person reads. A string is the same for everyone.
const steps = [
  { page: 'overview', title: 'An enquiry comes in', targets: ['#overview-enquiry', '#lead-overview-alert', '.followup-panel'], text: {
    solo: 'Here is how a day works, in under a minute. Someone asks about a property: add it with New enquiry.',
    owner: 'Here is how a day works, in under a minute. Someone asks about a property: add it with New enquiry, or your team does.',
    agent: 'Here is how a day works, in under a minute. Someone asks about a property: add it with New enquiry.',
    readonly: 'Here is how a day works, in under a minute. Your team records each enquiry as it comes in.' } },
  { page: 'leads', title: 'You answer it', targets: ['#lead-records > li:first-child', '[data-view="leads"] .panel:has(#lead-records)'], text: {
    solo: 'Enquiries wait here, under Leads & contacts. Open one to call, WhatsApp or email the person.',
    owner: 'Every enquiry is here, under Leads & contacts, with who is looking after it and who still needs a reply.',
    agent: 'Your enquiries are here, under Leads & contacts. Open one to call, WhatsApp or email the person.',
    readonly: 'Every enquiry is here, under Leads & contacts. Open one to see what was said.' } },
  { page: 'agenda', title: 'You book a viewing', targets: ['#agenda-add', '.calendar-toolbar'], text: {
    solo: 'Put the viewing in Calendar. It shows on Overview on the day.',
    owner: 'Viewings go in Calendar, yours and your team’s. Today’s show on Overview.',
    agent: 'Put the viewing in Calendar. It shows on Overview on the day.',
    readonly: 'Calendar shows the viewings and follow-ups that are coming up.' } },
  { page: 'deals', title: 'It becomes a deal', targets: ['#deal-new', '[data-view="deals"] .page-heading'], text: {
    solo: 'When a buyer or tenant is serious, start a deal and move it along, stage by stage, until it closes.',
    owner: 'Serious buyers and tenants become deals. Follow each one, stage by stage, until it closes.',
    agent: 'When a buyer or tenant is serious, start a deal and move it along, stage by stage, until it closes.',
    readonly: 'Deals show each sale and rental, stage by stage, until it closes.' } },
  { page: 'overview', title: 'Overview tells you what is next', targets: ['#lead-overview-alert, .followup-panel, #overview-tasks-panel'], text: {
    solo: 'Start each day here. Replies that are waiting, follow-ups and tasks that are due are all in one place.',
    owner: 'Start each day here. You see what is waiting and what is due.',
    agent: 'Start each day here. Replies that are waiting, follow-ups and tasks that are due are all in one place.',
    readonly: 'Start here to see what is waiting and what is due.' } },
  { page: 'overview', title: 'Your turn', last: true, targets: ['#setup-checklist', '#lead-overview-alert', '#overview-enquiry', '[data-view="overview"] .page-heading'] }
];
const firstSteps = {
  listing: ['Add a listing', 'Start with a listing, a property you are selling or letting. The list ticks itself as you go.'],
  contact: ['Add your contacts', 'Next, bring in the people you work with. The list ticks itself as you go.'],
  enquiry: ['Log an enquiry', 'Next, log an enquiry so that Sylon can keep track of the reply.'],
  team: ['Invite your team', 'Start by inviting your team, so that everyone works from the same records.'],
  whatsapp: ['Connect WhatsApp', 'Next, connect WhatsApp Business so that client messages arrive in your Inbox.'],
  ai: ['Choose your AI', 'Last on the list is the AI. You can also carry on without one.']
};

// The one thing to do first. It presses the same button the person would.
function handover(persona) {
  if (persona === 'readonly') return { text: 'You can look at everything and change nothing. Overview is the place to start.' };
  const next = shown(document.getElementById('setup-checklist')) &&
    document.querySelector('#setup-checklist li[data-step]:not([hidden]):not([data-done])');
  if (next) {
    const [label, text] = firstSteps[next.dataset.step];
    return { label, text, control: next.querySelector('[data-step-open]') };
  }
  if (shown(document.getElementById('lead-overview-alert'))) return { label: 'See enquiries', control: document.getElementById('answer-all'),
    text: persona === 'agent' ? 'Someone is waiting for a reply, so start there. Sylon on your phone is in your profile menu.' : 'Someone is waiting for a reply, so start there.' };
  const enquiry = document.getElementById('overview-enquiry');
  if (shown(enquiry)) return { label: 'Add an enquiry', control: enquiry,
    text: persona === 'agent' ? 'Start with your first enquiry. Sylon on your phone is in your profile menu.' : 'Start with the next enquiry that comes in.' };
  return { text: 'Overview is the place to start each day.' };
}

export function setupWorkspaceTour({ navigate, preference, canStart, restoreFocus, persona, feedback }) {
  const byId = id => document.getElementById(id);
  const layer = byId('workspace-tour');
  const callout = layer.querySelector('.tour-callout');
  const spotlight = layer.querySelector('.tour-spotlight');
  const copy = layer.querySelector('.tour-copy');
  const title = byId('tour-title');
  const description = byId('tour-description');
  const progress = byId('tour-progress');
  const bar = byId('tour-bar');
  const links = byId('tour-links');
  const examples = byId('tour-examples');
  const startButton = byId('tour-start');
  const skip = byId('tour-skip');
  const back = byId('tour-back');
  const next = byId('tour-next');
  // The highlight is a frame of pieces, so that it can glide and change size with transforms alone.
  const pieces = {};
  for (const name of ['dim-top', 'dim-bottom', 'dim-left', 'dim-right', 'edge-top', 'edge-bottom', 'edge-left', 'edge-right',
    'corner-tl', 'corner-tr', 'corner-bl', 'corner-br']) {
    const piece = document.createElement('span');
    piece.className = 'tour-piece tour-' + name.split('-')[0] + ' tour-' + name;
    spotlight.append(piece);
    pieces[name] = piece;
  }
  let open = false;
  let stepIndex = 0;
  let frame;
  let origin;
  let action;
  let lastBox = '';
  let leaving;

  const viewport = () => {
    const view = window.visualViewport;
    const top = (view?.offsetTop ?? 0) + (document.documentElement.hasAttribute('data-desktop') && !narrow.matches ? 42 : 0);
    return { top: top + margin, left: (view?.offsetLeft ?? 0) + margin,
      right: Math.min(view?.width ?? innerWidth, document.documentElement.clientWidth) - margin,
      bottom: (view?.offsetTop ?? 0) + (view?.height ?? innerHeight) - margin };
  };
  const target = () => together(steps[stepIndex].targets);

  function glide(node, transform, animate) {
    const from = animate ? getComputedStyle(node).transform : 'none';
    for (const running of node.getAnimations()) running.cancel();
    node.style.transform = transform;
    if (from !== 'none') node.animate([{ transform: from }, { transform }], { duration: 320, easing: 'cubic-bezier(.65, 0, .35, 1)' });
  }

  function highlight(box, animate) {
    const left = Math.round(box.left - glow), top = Math.round(box.top - glow);
    const right = Math.round(box.right + glow), bottom = Math.round(box.bottom + glow);
    const wide = Math.ceil(Math.max(innerWidth, right)) + 2, tall = Math.ceil(Math.max(innerHeight, bottom)) + 2;
    const place = (name, x, y, scaleX = 1, scaleY = 1) =>
      glide(pieces[name], 'translate(' + x + 'px, ' + y + 'px) scale(' + Math.max(0, scaleX) + ', ' + Math.max(0, scaleY) + ')', animate);
    place('dim-top', 0, 0, wide / 100, top / 100);
    place('dim-bottom', 0, bottom, wide / 100, (tall - bottom) / 100);
    place('dim-left', 0, top, left / 100, (bottom - top) / 100);
    place('dim-right', right, top, (wide - right) / 100, (bottom - top) / 100);
    place('edge-top', left + corner, top, (right - left - 2 * corner) / 100, 1);
    place('edge-bottom', left + corner, bottom - glow - 2, (right - left - 2 * corner) / 100, 1);
    place('edge-left', left, top + corner, 1, (bottom - top - 2 * corner) / 100);
    place('edge-right', right - glow - 2, top + corner, 1, (bottom - top - 2 * corner) / 100);
    place('corner-tl', left, top);
    place('corner-tr', right - corner, top);
    place('corner-bl', left, bottom - corner);
    place('corner-br', right - corner, bottom - corner);
  }

  // Puts the card beside what it explains, never over it. Where no side has room (a phone, or a very tall part of the
  // page) the card sits along the bottom or top, and the highlight stops short of it.
  function position(animate = false) {
    const rect = target();
    if (!rect) return false;
    const edge = viewport();
    const box = { left: rect.left - pad, top: rect.top - pad, right: rect.right + pad, bottom: rect.bottom + pad };
    callout.style.maxWidth = Math.max(0, edge.right - edge.left) + 'px';
    const width = callout.offsetWidth, height = callout.offsetHeight;
    const room = { right: edge.right - box.right - gap, left: box.left - edge.left - gap,
      below: edge.bottom - box.bottom - gap, above: box.top - edge.top - gap };
    const tall = box.bottom - box.top > edge.bottom - edge.top - height - gap;
    let side = narrow.matches ? undefined : ['below', 'right', 'left', 'above']
      .find(name => room[name] >= (name === 'below' || name === 'above' ? height : width) && !(tall && (name === 'below' || name === 'above')));
    let x, y;
    if (side) {
      const vertical = side === 'below' || side === 'above';
      x = side === 'right' ? box.right + gap : side === 'left' ? box.left - gap - width : (box.left + box.right - width) / 2;
      y = side === 'below' ? box.bottom + gap : side === 'above' ? box.top - gap - height : box.top;
      x = clamp(x, edge.left, edge.right - width);
      y = clamp(y, edge.top, edge.bottom - height);
      callout.style.setProperty('--tour-pointer', clamp(vertical ? (rect.left + rect.right) / 2 - x : Math.min(rect.height, height) / 2,
        24, (vertical ? width : height) - 24) + 'px');
    } else {
      // Along the bottom unless more of it shows with the card along the top. Something very tall shows its start.
      const under = Math.min(box.bottom, edge.bottom - height - gap) - box.top;
      const over = box.bottom - Math.max(box.top, edge.top + height + gap);
      const atTop = !tall && over > under + pad;
      x = narrow.matches ? edge.left + (edge.right - edge.left - width) / 2 : edge.right - width;
      y = atTop ? edge.top : edge.bottom - height;
      if (atTop) box.top = Math.max(box.top, y + height + gap);
      else box.bottom = Math.min(box.bottom, y - gap);
      side = 'docked';
    }
    box.top = Math.max(box.top, glow);
    box.left = Math.max(box.left, glow);
    box.right = Math.min(box.right, innerWidth - glow);
    box.bottom = Math.max(box.top + 2 * radius, Math.min(box.bottom, innerHeight - glow));
    callout.dataset.side = side;
    callout.style.transform = 'translate(' + Math.round(x) + 'px, ' + Math.round(y) + 'px)';
    const key = [box.left, box.top, box.right, box.bottom, innerWidth, innerHeight].map(Math.round).join();
    if (key !== lastBox) highlight(box, animate && lastBox !== '' && !reducedMotion.matches);
    lastBox = key;
    layer.dataset.positioned = '';
    return true;
  }

  function schedulePosition(animate = false) {
    if (!open || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      position(animate);
    });
  }

  // Scrolls so that what is explained and the card under it both fit, or else so that it starts at the top.
  function reveal(rect) {
    if (!rect) return;
    const edge = viewport();
    // The page gets room to scroll past the card, so that what is near its end can still sit above it.
    document.documentElement.style.setProperty('--tour-room', callout.offsetHeight + gap + 'px');
    const space = edge.bottom - edge.top - callout.offsetHeight - gap - 2 * pad;
    const wanted = edge.top + pad + (rect.height < space ? (space - rect.height) / (narrow.matches ? 2 : 3) : 0);
    window.scrollBy({ top: rect.top - wanted, behavior: 'instant' });
  }

  function showStep() {
    const step = steps[stepIndex];
    const who = persona();
    navigate(step.page);
    const hand = step.last ? handover(who) : undefined;
    progress.textContent = (stepIndex + 1) + ' of ' + steps.length;
    bar.style.transform = 'scaleX(' + (stepIndex + 1) / steps.length + ')';
    title.textContent = step.title;
    description.textContent = hand ? hand.text : step.text[who];
    action = hand?.control;
    links.hidden = !step.last;
    examples.hidden = !(step.last && shown(byId('examples-offer')));
    back.hidden = stepIndex === 0;
    skip.textContent = step.last ? 'Finish' : 'Skip tour';
    skip.hidden = step.last && !action;
    next.textContent = step.last ? hand.label ?? 'Done' : 'Next';
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      reveal(target());
      if (!position(true)) {
        finish();
        return;
      }
      copy.scrollTop = 0;
      title.focus({ preventScroll: true });
      for (const running of callout.getAnimations()) running.cancel();
      const settled = callout.style.transform;
      callout.animate(reducedMotion.matches ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, transform: settled + ' translateY(8px)' }, { opacity: 1, transform: settled }],
        { duration: reducedMotion.matches ? 150 : 240, delay: reducedMotion.matches ? 0 : 60, easing: 'cubic-bezier(.23, 1, .32, 1)', fill: 'backwards' });
    });
  }

  function start(automatic = false) {
    if (open || startButton.disabled || !canStart() || document.querySelector('dialog[open]')) return;
    const seen = preference(seenKey);
    if (automatic && seen !== null) return;
    if (seen === null) preference(seenKey, 'yes');
    // If the browser cannot persist the flag, keep the tour available from the profile menu.
    if (automatic && preference(seenKey) !== 'yes') return;

    origin = { hash: location.hash, left: scrollX, top: scrollY };
    stepIndex = 0;
    open = true;
    leaving?.cancel();
    lastBox = '';
    callout.style.pointerEvents = '';
    layer.hidden = false;
    showStep();
    if (!reducedMotion.matches) layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }

  // restore: go back to where the person was. focus: put focus back on the control that starts the tour.
  function finish(restore = true, focus = true) {
    if (!open) return;
    open = false;
    cancelAnimationFrame(frame);
    frame = undefined;
    const clear = () => {
      layer.hidden = true;
      delete layer.dataset.positioned;
    };
    callout.style.pointerEvents = 'none';
    document.documentElement.style.removeProperty('--tour-room');
    leaving = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-in' });
    leaving.finished.then(clear, () => {});
    if (restore) {
      navigate(undefined, origin.hash);
      window.scrollTo({ left: origin.left, top: origin.top, behavior: 'instant' });
    }
    if (focus) restoreFocus();
  }

  function go(index) {
    if (index < 0 || index >= steps.length) return;
    stepIndex = index;
    showStep();
  }

  skip.addEventListener('click', () => finish());
  back.addEventListener('click', () => go(stepIndex - 1));
  next.addEventListener('click', () => {
    if (stepIndex < steps.length - 1) return go(stepIndex + 1);
    const control = action;
    if (!control) return finish();
    finish(false, false);
    control.click();
  });
  byId('tour-feedback').addEventListener('click', () => {
    finish(false, false);
    feedback();
  });
  examples.addEventListener('click', () => {
    finish(false, false);
    byId('examples-offer').click();
  });
  document.addEventListener('keydown', event => {
    if (!open || event.altKey || event.ctrlKey || event.metaKey || event.target.closest?.('input, select, textarea, dialog')) return;
    if (event.key === 'Escape') finish();
    else if (event.key === 'ArrowRight') go(stepIndex + 1);
    else if (event.key === 'ArrowLeft') go(stepIndex - 1);
    else return;
    event.preventDefault();
  });
  document.addEventListener('click', event => {
    if (open && event.target.closest('a[href^="#"]')) finish(false, false);
  });
  document.addEventListener('focusin', event => {
    if (open && event.target.closest('dialog[open]')) finish(false, false);
  });
  window.addEventListener('scroll', () => schedulePosition(), { passive: true });
  window.addEventListener('resize', () => schedulePosition());
  window.visualViewport?.addEventListener('resize', () => schedulePosition());
  window.visualViewport?.addEventListener('scroll', () => schedulePosition());
  // Records that arrive after a step is drawn can move what it explains.
  new ResizeObserver(() => schedulePosition(true)).observe(document.querySelector('.workspace'));

  return {
    start: () => start(),
    startOnFirstVisit: () => start(true),
    stopForNavigation: () => finish(false, false)
  };
}
