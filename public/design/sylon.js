/* Sylon Systems V2 behaviours. No dependencies. Load once per page (end of body).
   Gives: theme toggle (mask reveal + icon crossfade), segmented-control indicator, switches,
   dropdown menus, toasts with undo, bottom sheets (drag, rubberband, swipe to dismiss),
   number swaps, arc flights, idempotency keys and a view-transition helper. */
(function () {
  'use strict';
  var SylonUI = window.SylonUI = window.SylonUI || {};
  var root = document.documentElement;
  var EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
  var EASE_IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)';
  function reduce() { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function ev(el, name, detail) { el.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true })); }
  SylonUI.reduce = reduce;

  /* ---- view transitions: names are set only for the duration of one transition ---- */
  SylonUI.transition = function (update, named) {
    named = named || [];
    if (!document.startViewTransition || reduce()) { update(); return { finished: Promise.resolve(), ready: Promise.resolve() }; }
    named.forEach(function (p) { p[0].style.viewTransitionName = p[1]; if (p[2]) p[0].style.viewTransitionClass = p[2]; });
    var ran = false, run = function () { if (!ran) { ran = true; update(); } };
    var t = document.startViewTransition(run);
    t.ready.catch(function () {});
    // a page that isn't painting (background tab, hidden pane) never reaches the update: skip the animation, keep the change
    setTimeout(function () { if (!ran) { try { t.skipTransition(); } catch (e) {} setTimeout(run, 50); } }, 300);
    t.finished.catch(function () {}).then(function () { named.forEach(function (p) { p[0].style.viewTransitionName = ''; p[0].style.viewTransitionClass = ''; }); });
    return t;
  };

  /* ---- theme: the new theme is revealed through a circle that grows from the toggle ---- */
  function effectiveTheme() {
    var t = root.getAttribute('data-theme');
    if (t === 'dark' || t === 'light') return t;
    return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function syncThemeIcons() {
    var dark = effectiveTheme() === 'dark';
    document.querySelectorAll('[data-sylon-theme-toggle]').forEach(function (b) {
      var sun = b.querySelector('[data-icon="sun"]'), moon = b.querySelector('[data-icon="moon"]');
      if (sun && moon) { sun.toggleAttribute('data-off', !dark); moon.toggleAttribute('data-off', dark); }
      b.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    });
  }
  SylonUI.setTheme = function (next, fromEl) {
    var applied = false;
    function apply() {
      if (applied) return; applied = true;
      root.classList.add('sylon-no-trans');   // colours switch at once; component transitions would lag behind the reveal
      root.setAttribute('data-theme', next); try { localStorage.setItem('sylon-theme', next); } catch (e) {}
      syncThemeIcons(); void root.offsetWidth;
      setTimeout(function () { root.classList.remove('sylon-no-trans'); }, 60);
      ev(root, 'sylon-theme', { theme: next });
    }
    if (!document.startViewTransition || reduce() || !fromEl) { apply(); return; }
    var b = fromEl.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
    var r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    root.classList.add('sylon-vt-theme');
    var t = document.startViewTransition(apply);
    setTimeout(function () { if (!applied) { try { t.skipTransition(); } catch (e) {} setTimeout(apply, 50); } }, 300);
    t.ready.then(function () {
      root.animate({ clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + r + 'px at ' + x + 'px ' + y + 'px)'] },
        { duration: 480, easing: EASE_OUT, pseudoElement: '::view-transition-new(root)' });
    }).catch(function () {});
    t.finished.catch(function () {}).then(function () { root.classList.remove('sylon-vt-theme'); });
  };
  function initTheme() {
    if (root.hasAttribute('data-sylon-remember-theme')) {
      try { var s = localStorage.getItem('sylon-theme'); if (s === 'dark' || s === 'light') root.setAttribute('data-theme', s); } catch (e) {}
    }
    syncThemeIcons();
    if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeIcons);
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sylon-theme-toggle]'); if (!b) return;
      SylonUI.setTheme(effectiveTheme() === 'dark' ? 'light' : 'dark', b);
    });
  }

  /* ---- segmented control: one indicator moves (ease-in-out) and stretches 12% on the way ---- */
  SylonUI.seg = function (seg) {
    if (seg._sylon) return; seg._sylon = true;
    var ind = document.createElement('span'); ind.className = 'sylon-seg__ind'; ind.setAttribute('aria-hidden', 'true'); seg.prepend(ind);
    function current() { return seg.querySelector('button[aria-pressed="true"]') || seg.querySelector('button'); }
    function place(btn, stretch) {
      seg.style.setProperty('--ind-x', btn.offsetLeft + 'px');
      seg.style.setProperty('--ind-w', btn.offsetWidth + 'px');
      if (stretch && !reduce()) ind.animate({ scale: ['1 1', '1.12 1', '1 1'] }, { duration: 250, easing: EASE_IN_OUT });
    }
    ind.style.transition = 'none'; place(current()); void ind.offsetWidth; ind.style.transition = '';
    seg.classList.add('is-ready');
    seg.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || b.getAttribute('aria-pressed') === 'true') return;
      seg.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      place(b, true);
      ev(seg, 'sylon-change', { value: b.dataset.value || b.textContent.trim() });
    });
    if (window.ResizeObserver) new ResizeObserver(function () { place(current()); }).observe(seg);
  };

  /* ---- switch: the knob stretches while it travels, and while pressed ---- */
  SylonUI.switch = function (sw) {
    if (sw._sylon) return; sw._sylon = true;
    sw.setAttribute('role', 'switch');
    if (!sw.hasAttribute('aria-checked')) sw.setAttribute('aria-checked', 'false');
    if (!sw.querySelector('.sylon-switch__knob')) { var k = document.createElement('span'); k.className = 'sylon-switch__knob'; sw.append(k); }
    sw.addEventListener('click', function () {
      var on = sw.getAttribute('aria-checked') !== 'true';
      sw.setAttribute('aria-checked', String(on));
      sw.classList.add('is-moving'); clearTimeout(sw._t);
      sw._t = setTimeout(function () { sw.classList.remove('is-moving'); }, 125);
      ev(sw, 'sylon-change', { checked: on });
    });
  };

  /* ---- dropdown: opens from its trigger (scale 0.95 to 1, 200ms), closes back to it (160ms) ---- */
  SylonUI.menu = function (trigger) {
    if (trigger._sylonMenu) return trigger._sylonMenu;
    var menu = document.getElementById(trigger.getAttribute('aria-controls'));
    if (!menu) return;
    function opts() { return Array.prototype.slice.call(menu.querySelectorAll(':is([role="option"],[role="menuitem"]):not([hidden], :disabled, [aria-disabled="true"])')); }
    function open() {
      // grow from whichever side of the trigger the menu is anchored to
      var block = menu.dataset.side === 'above' ? 'bottom' : 'top';
      menu.style.setProperty('--origin', (menu.classList.contains('sylon-menu--end') ? 'right' : 'left') + ' ' + block);
      menu.inert = false;
      menu.setAttribute('data-open', ''); trigger.setAttribute('aria-expanded', 'true');
      var sel = menu.querySelector('[aria-selected="true"]') || opts()[0];
      if (sel) {
        sel.focus({ preventScroll: true });
        if (document.activeElement !== sel) requestAnimationFrame(function () {
          if (menu.hasAttribute('data-open') && !menu.contains(document.activeElement)) sel.focus({ preventScroll: true });
        });
      }
    }
    function close(refocus) {
      if (!menu.hasAttribute('data-open')) return;
      menu.removeAttribute('data-open'); trigger.setAttribute('aria-expanded', 'false');
      if (refocus) trigger.focus({ preventScroll: true });
      menu.inert = true;
    }
    menu.inert = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', function () { menu.hasAttribute('data-open') ? close() : open(); });
    trigger.addEventListener('keydown', function (e) { if (e.key === 'ArrowDown') { e.preventDefault(); open(); } });
    menu.addEventListener('click', function (e) {
      var o = e.target.closest('[role="option"],[role="menuitem"]'); if (!o) return;
      if (o.getAttribute('role') === 'option') {
        opts().forEach(function (x) { x.setAttribute('aria-selected', String(x === o)); });
        var lab = trigger.querySelector('[data-label]'); if (lab) lab.textContent = o.dataset.label || o.textContent.trim();
      }
      close(true);
      ev(menu, 'sylon-change', { value: o.dataset.value || o.textContent.trim() });
    });
    menu.addEventListener('keydown', function (e) {
      var list = opts(), i = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' && list.length) { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp' && list.length) { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'Tab') close();
    });
    document.addEventListener('pointerdown', function (e) { if (!menu.contains(e.target) && !trigger.contains(e.target)) close(); });
    trigger._sylonMenu = { close: close };
    return trigger._sylonMenu;
  };

  /* ---- toasts: the new one arrives as the old one leaves; exits run 20% shorter ---- */
  SylonUI.toast = function (msg, opts) {
    opts = opts || {};
    var life = opts.life || 5000;
    var host = opts.host || document.querySelector('.sylon-toasts');
    if (!host) { host = document.createElement('div'); host.className = 'sylon-toasts'; host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite'); document.body.append(host); }
    function leave(el) {
      if (el.classList.contains('is-leaving')) return;
      el.classList.add('is-leaving');
      el.addEventListener('animationend', function h(e) { if (e.target === el) { el.removeEventListener('animationend', h); el.remove(); } });
      setTimeout(function () { el.remove(); }, 600);
    }
    host.querySelectorAll('.sylon-toast:not(.is-leaving)').forEach(leave);
    var t = document.createElement('div'); t.className = 'sylon-toast'; t.style.setProperty('--life', life + 'ms');
    var m = document.createElement('span'); m.className = 'sylon-toast__msg'; m.textContent = msg; t.append(m);
    if (opts.action) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = opts.action.label;
      b.addEventListener('click', function () { opts.action.onClick(); leave(t); }); t.append(b);
    }
    var bar = document.createElement('span'); bar.className = 'sylon-toast__timer'; bar.setAttribute('aria-hidden', 'true'); t.append(bar);
    host.append(t);
    var left = life, start = performance.now(), id = setTimeout(function () { leave(t); }, life);
    function pause() { clearTimeout(id); left -= performance.now() - start; bar.style.animationPlayState = 'paused'; }
    function resume() { start = performance.now(); id = setTimeout(function () { leave(t); }, Math.max(800, left)); bar.style.animationPlayState = 'running'; }
    t.addEventListener('pointerenter', pause); t.addEventListener('pointerleave', resume);
    t.addEventListener('focusin', pause); t.addEventListener('focusout', resume);
    return { close: function () { leave(t); } };
  };

  /* ---- bottom sheet: follows the finger 1:1 (no tween), rubberbands past the top, swipe down to dismiss ---- */
  SylonUI.sheet = function (sheet) {
    if (sheet._sylon) return sheet._sylon;
    var panel = sheet.querySelector('.sylon-sheet__panel'), scrim = sheet.querySelector('.sylon-sheet__scrim');
    var last = null, y0 = 0, dy = 0, dragging = false, moved = false, samples = [];
    function H() { return panel.getBoundingClientRect().height || 1; }
    function open(from) {
      last = from || document.activeElement;
      sheet.style.setProperty('--drag', '0px'); sheet.style.removeProperty('--scrim-o');
      sheet.setAttribute('data-open', ''); panel.focus({ preventScroll: true });
      ev(sheet, 'sylon-open', {});
    }
    function close() {
      if (!sheet.hasAttribute('data-open')) return;
      sheet.removeAttribute('data-open'); sheet.style.removeProperty('--scrim-o');
      if (last && last.focus) last.focus({ preventScroll: true });
    }
    panel.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      if (e.target.closest('button, a, input, select, textarea, [contenteditable]')) return;
      if (panel.scrollTop > 0 && !e.target.closest('.sylon-sheet__grip')) return;
      dragging = true; moved = false; y0 = e.clientY; dy = 0; samples = [[e.timeStamp, e.clientY]];
      try { panel.setPointerCapture(e.pointerId); } catch (x) {}
    });
    panel.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var d = e.clientY - y0;
      if (!moved && Math.abs(d) < 3) return;
      if (!moved) { moved = true; sheet.classList.add('is-dragging'); }
      if (d < 0) { var h = H(); d = -(1 - 1 / ((-d) * 0.55 / h + 1)) * h; }   // rubberband: resistance grows past the open position
      dy = d;
      sheet.style.setProperty('--drag', d + 'px');
      sheet.style.setProperty('--scrim-o', String(Math.max(0, Math.min(1, 1 - Math.max(d, 0) / H()))));
      samples.push([e.timeStamp, e.clientY]); if (samples.length > 6) samples.shift();
    });
    function end() {
      if (!dragging) return; dragging = false;
      if (!moved) return;
      sheet.classList.remove('is-dragging');
      var a = samples[0], b = samples[samples.length - 1], v = (b[1] - a[1]) / Math.max(1, b[0] - a[0]);
      if (dy > H() * 0.3 || v > 0.5) close();                    // the exit transition picks up from where the finger let go
      else { sheet.style.setProperty('--drag', '0px'); sheet.style.removeProperty('--scrim-o'); }
    }
    panel.addEventListener('pointerup', end); panel.addEventListener('pointercancel', end);
    scrim.addEventListener('click', close);
    sheet.addEventListener('click', function (e) { if (e.target.closest('[data-sylon-close]')) close(); });
    sheet.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); close(); } });
    sheet._sylon = { open: open, close: close };
    return sheet._sylon;
  };

  /* ---- numbers: the old value leaves as the new one arrives (no gap, no fade to empty) ---- */
  function num(s) { var n = parseFloat(String(s).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n; }
  SylonUI.swapText = function (el, text) {
    var cur = el._v != null ? el._v : el.textContent;
    if (cur === text) return;
    el._v = text;
    if (reduce()) { el.textContent = text; return; }
    var up = num(text) >= num(cur), o = document.createElement('span'), n = document.createElement('span');
    o.textContent = cur; n.textContent = text; o.setAttribute('aria-hidden', 'true');
    el.classList.add('sylon-roll'); el.replaceChildren(o, n);
    o.animate({ translate: ['0 0', '0 ' + (up ? '-0.55em' : '0.55em')], opacity: [1, 0], filter: ['blur(0px)', 'blur(3px)'] }, { duration: 200, easing: EASE_OUT, fill: 'forwards' });
    n.animate({ translate: ['0 ' + (up ? '0.55em' : '-0.55em'), '0 0'], opacity: [0, 1], filter: ['blur(3px)', 'blur(0px)'] }, { duration: 250, easing: EASE_OUT })
      .finished.then(function () { if (el._v === text) { el.textContent = text; el.classList.remove('sylon-roll'); } }).catch(function () {});
  };

  /* ---- arcs: an object travelling across the page curves (x and y use different easing) ---- */
  SylonUI.fly = function (fromEl, toEl, label) {
    if (reduce()) return Promise.resolve();
    var a = fromEl.getBoundingClientRect(), b = toEl.getBoundingClientRect();
    var outer = document.createElement('div'), inner = document.createElement('div');
    outer.className = 'sylon-fly'; inner.className = 'sylon-fly__chip'; inner.textContent = label;
    outer.style.cssText = 'position:fixed;left:' + a.left + 'px;top:' + a.top + 'px;z-index:90;pointer-events:none';
    outer.append(inner); document.body.append(outer);
    var dx = b.left - a.left, dy = b.top - a.top, d = 420;
    outer.animate({ translate: ['0 0', dx + 'px 0'] }, { duration: d, easing: EASE_IN_OUT, fill: 'forwards' });
    var anim = inner.animate({ translate: ['0 0', '0 ' + dy + 'px'], scale: [1, 0.92] },
      { duration: d, easing: dy > 0 ? 'cubic-bezier(0.5, 0, 0.9, 0.4)' : 'cubic-bezier(0.1, 0.6, 0.5, 1)', fill: 'forwards' });
    return anim.finished.then(function () { outer.remove(); }, function () { outer.remove(); });
  };

  /* ---- idempotency: one key per intended action, reused on every retry of that action ---- */
  SylonUI.newKey = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'k-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  };

  /* ---- permissions (F6): what the signed-in member may do, from the session the server sends ---- */
  // Scopes widen from own to team, branch and agency. A session without permissions (signed out, or an older
  // server) shows nothing extra: the server still refuses what a role may not do.
  var scopes = ['none', 'own', 'team', 'branch', 'agency'];
  SylonUI.can = function (session, action, atLeast) {
    if (!session) return true;
    var have = (session.permissions && session.permissions[action]) || 'none';
    return have !== 'none' && scopes.indexOf(have) >= scopes.indexOf(atLeast || 'own');
  };
  // Roles a member may invite or set: those below their own; only the principal makes admins.
  SylonUI.roles = [['admin', 'Admin'], ['branch-manager', 'Branch manager'], ['team-leader', 'Team leader'], ['agent', 'Agent'], ['read-only', 'Read-only']];
  var rank = { principal: 5, owner: 5, admin: 4, 'branch-manager': 3, 'team-leader': 2, agent: 1, 'read-only': 1 };
  SylonUI.rolesBelow = function (role) {
    return SylonUI.roles.filter(function (row) { return rank[row[0]] < (rank[role] || 0); });
  };

  /* ---- buttons: hold the footprint through loading and confirmed success ---- */
  var successTimers = new WeakMap(), buttonStatus;
  SylonUI.beginButton = function (button) {
    if (button.disabled || button.getAttribute('aria-disabled') === 'true' || button.getAttribute('aria-busy') === 'true') return null;
    for (const child of Array.from(button.childNodes)) {
      if (child.nodeType !== Node.TEXT_NODE || !child.textContent.trim()) continue;
      const label = document.createElement('span');
      label.className = 'sylon-btn__label';
      child.replaceWith(label);
      label.append(child);
    }
    clearTimeout(successTimers.get(button));
    button.removeAttribute('data-sylon-success');
    button.setAttribute('aria-busy', 'true');
    if (!buttonStatus) {
      buttonStatus = document.createElement('div');
      buttonStatus.className = 'sylon-sr';
      buttonStatus.setAttribute('role', 'status');
      document.body.append(buttonStatus);
    }
    var finished = false;
    return function (successMessage) {
      if (finished) return;
      finished = true;
      button.removeAttribute('aria-busy');
      if (!successMessage) return;
      button.setAttribute('data-sylon-success', 'shown');
      buttonStatus.replaceChildren(successMessage);
      var styles = getComputedStyle(button);
      var duration = parseFloat(styles.getPropertyValue('--dur-success-hold'));
      var exitDuration = parseFloat(styles.getPropertyValue('--dur-base-out'));
      function reset() {
        button.removeAttribute('data-sylon-success');
        successTimers.delete(button);
      }
      successTimers.set(button, setTimeout(function () {
        if (reduce()) { reset(); return; }
        button.setAttribute('data-sylon-success', 'closing');
        successTimers.set(button, setTimeout(reset, exitDuration));
      }, duration));
      return new Promise(function (resolve) { setTimeout(resolve, duration); });
    };
  };

  SylonUI.pulse = function (el) { el.classList.remove('sylon-pulse'); void el.offsetWidth; el.classList.add('sylon-pulse'); el.addEventListener('animationend', function h() { el.classList.remove('sylon-pulse'); el.removeEventListener('animationend', h); }); };

  SylonUI.init = function (scope) {
    scope = scope || document;
    scope.querySelectorAll('[data-sylon-seg]').forEach(SylonUI.seg);
    scope.querySelectorAll('.sylon-switch').forEach(SylonUI.switch);
    scope.querySelectorAll('[data-sylon-menu]').forEach(SylonUI.menu);
    scope.querySelectorAll('.sylon-sheet').forEach(SylonUI.sheet);
  };
  initTheme();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { SylonUI.init(); }); else SylonUI.init();
})();
