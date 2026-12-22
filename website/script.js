(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Starfield: white dots with a few purple ones, slowly twinkling. */
  var cv = document.getElementById('stars');
  var ctx = cv.getContext('2d');
  var stars = [], W, H, dpr;
  function size() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var n = Math.round(W * H / 5200);
    stars = [];
    for (var i = 0; i < n; i++) {
      stars.push({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.1 + 0.2,
        a: Math.random() * 0.5 + 0.15, s: Math.random() * 0.02 + 0.004, p: Math.random() * 6.28,
        c: Math.random() < 0.06 ? '167,139,250' : '255,255,255' });
    }
  }
  function draw(t) {
    ctx.clearRect(0, 0, W, H);
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      var a = reduce ? s.a : s.a * (0.6 + 0.4 * Math.sin(s.p + t * s.s * 0.06));
      ctx.fillStyle = 'rgba(' + s.c + ',' + a.toFixed(3) + ')';
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.283); ctx.fill();
    }
    if (!reduce) requestAnimationFrame(draw);
  }
  size(); requestAnimationFrame(draw);
  var rt; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { size(); if (reduce) draw(0); }, 150); });

  /* Count numbers up when they come into view. */
  function countUp(el) {
    var to = +el.getAttribute('data-to');
    if (reduce || to === 0) { el.textContent = to; return; }
    var start = null, dur = 1200;
    function step(ts) {
      if (!start) start = ts;
      var p = Math.min((ts - start) / dur, 1), e = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(to * e).toLocaleString();
      if (p < 1) requestAnimationFrame(step);
    }
    el.textContent = '0'; requestAnimationFrame(step);
  }

  /* Reveal on scroll. */
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target;
        el.classList.add('in');
        el.querySelectorAll && el.querySelectorAll('.count').forEach(countUp);
        if (el.classList.contains('count')) countUp(el);
        io.unobserve(el);
      });
    }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
    document.querySelectorAll('.reveal').forEach(function (el, i) {
      var sib = el.parentElement ? Array.prototype.indexOf.call(el.parentElement.children, el) : 0;
      el.style.transitionDelay = Math.min(sib, 6) * 60 + 'ms';
      io.observe(el);
    });
  } else {
    document.querySelectorAll('.reveal').forEach(function (el) { el.classList.add('in'); });
  }

  /* Real-app showcase: sidebar hotspots and tabs swap the screen. */
  var screens = document.querySelectorAll('.screen');
  var tabs = document.querySelectorAll('.tab');
  var tabBar = document.querySelector('.tabs'), tabPill = document.querySelector('.tab-pill');
  var current = 'overview', userPicked = false;
  function movePill() {
    var t = tabBar && tabBar.querySelector('.tab.on');
    if (!t || !tabPill) return;
    tabPill.style.width = t.offsetWidth + 'px';
    tabPill.style.height = t.offsetHeight + 'px';
    tabPill.style.transform = 'translate(' + t.offsetLeft + 'px,' + t.offsetTop + 'px)';
    if (tabBar.scrollWidth > tabBar.clientWidth) {
      tabBar.scrollTo({ left: t.offsetLeft - (tabBar.clientWidth - t.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' });
    }
  }
  /* Screens other than the first are fetched only when they are about to be shown. */
  function load(img) {
    if (!img.hasAttribute('data-src')) return img.complete ? Promise.resolve() : new Promise(function (done) { img.onload = img.onerror = done; });
    return new Promise(function (done) {
      img.onload = img.onerror = done;
      img.srcset = img.getAttribute('data-srcset');
      img.src = img.getAttribute('data-src');
      img.removeAttribute('data-src');
    });
  }
  function show(view) {
    current = view;
    tabs.forEach(function (t) { var on = t.getAttribute('data-view') === view; t.classList.toggle('on', on); t.setAttribute('aria-pressed', on); });
    movePill();
    screens.forEach(function (s) {
      if (s.getAttribute('data-view') !== view) return;
      load(s).then(function () {
        if (current !== view) return;
        screens.forEach(function (o) { o.classList.toggle('on', o === s); });
      });
    });
  }
  if (tabPill) {
    tabPill.style.transition = 'none'; movePill();
    void tabPill.offsetWidth; tabPill.style.transition = '';
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(movePill);
    window.addEventListener('resize', movePill);
  }
  /* A soft pill follows the mouse; clicking turns that tab purple. */
  var tabHover = document.querySelector('.tab-hover');
  if (tabHover && tabBar) {
    tabs.forEach(function (t) {
      t.addEventListener('mouseenter', function () {
        var fresh = !tabHover.classList.contains('show');
        if (fresh) tabHover.style.transition = 'none';
        tabHover.style.width = t.offsetWidth + 'px';
        tabHover.style.height = t.offsetHeight + 'px';
        tabHover.style.transform = 'translate(' + t.offsetLeft + 'px,' + t.offsetTop + 'px)';
        if (fresh) { void tabHover.offsetWidth; tabHover.style.transition = ''; }
        tabHover.classList.add('show');
      });
    });
    tabBar.addEventListener('mouseleave', function () { tabHover.classList.remove('show'); });
  }
  document.querySelectorAll('.hot, .tab').forEach(function (b) {
    b.addEventListener('click', function () { userPicked = true; show(b.getAttribute('data-view')); });
  });
  /* The tour moves through the screens until someone picks one, pauses it, or is pointing or tabbing at it.
     It does not start for anyone who has asked for less motion. */
  var order = Array.prototype.map.call(tabs, function (t) { return t.getAttribute('data-view'); });
  var showcase = document.querySelector('.showcase'), play = document.querySelector('.play');
  var hovering = false, focused = false, paused = false, seen = true;
  if (showcase) {
    showcase.addEventListener('mouseenter', function () { hovering = true; });
    showcase.addEventListener('mouseleave', function () { hovering = false; });
    showcase.addEventListener('focusin', function (e) { focused = e.target !== play; });
    showcase.addEventListener('focusout', function () { focused = false; });
    if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { seen = e[0].isIntersecting; }).observe(showcase);
  }
  if (!reduce && order.length) {
    if (play) {
      play.hidden = false;
      play.addEventListener('click', function () {
        paused = !(paused || userPicked); userPicked = false;
        play.textContent = paused ? 'Play the tour' : 'Pause the tour';
      });
    }
    /* It begins once the visitor scrolls, clicks or presses a key, so a slow phone is not fetching the next
       picture while the page is still arriving. */
    var starts = ['scroll', 'pointerdown', 'keydown'];
    var begin = function () {
      starts.forEach(function (name) { window.removeEventListener(name, begin); });
      setInterval(function () {
        if (paused || userPicked || hovering || focused || !seen || document.hidden) return;
        show(order[(order.indexOf(current) + 1) % order.length]);
      }, 5000);
    };
    starts.forEach(function (name) { window.addEventListener(name, begin, { passive: true }); });
  }
  document.querySelectorAll('.hot, .tab').forEach(function (b) {
    b.addEventListener('click', function () { if (play) play.textContent = 'Play the tour'; });
  });

  /* The small-screen menu closes once a link or the rest of the page is chosen, or on Escape. */
  var menu = document.querySelector('.menu');
  if (menu) {
    document.addEventListener('click', function (e) { if (menu.open && (!menu.contains(e.target) || e.target.closest('a'))) menu.open = false; });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
  }

  /* How it works: highlight the step in view and swap the panel. */
  var steps = document.querySelectorAll('.step');
  var scenes = document.querySelectorAll('.scene');
  var pill = document.querySelector('.stage-pill');
  function activate(n) {
    steps.forEach(function (s, i) { s.classList.toggle('active', i === n); });
    scenes.forEach(function (s, i) { s.classList.toggle('on', i === n); });
    if (pill) pill.textContent = 'Step ' + (n + 1) + ' of ' + steps.length;
  }
  activate(0);
  /* On big screens the block is pinned: how far you've scrolled through it picks the step. */
  var pin = document.querySelector('.how-pin');
  var pinned = window.matchMedia('(min-width: 1001px) and (min-height: 640px)');
  function pinRange() {
    var r = pin.getBoundingClientRect();
    return { top: r.top + window.scrollY, span: Math.max(1, r.height - window.innerHeight), r: r };
  }
  function onScroll() {
    if (pin && pinned.matches) {
      var pr = pinRange(), p = Math.min(Math.max(-pr.r.top / pr.span, 0), 0.999);
      activate(Math.floor(p * steps.length));
      return;
    }
    var mid = window.innerHeight * 0.5, best = 0, bestD = Infinity;
    steps.forEach(function (s, i) {
      var r = s.getBoundingClientRect(), c = r.top + r.height / 2, d = Math.abs(c - mid);
      if (d < bestD) { bestD = d; best = i; }
    });
    activate(best);
  }
  steps.forEach(function (s, i) {
    s.addEventListener('click', function () {
      if (!pin || !pinned.matches) return;
      var pr = pinRange();
      window.scrollTo({ top: pr.top + (i + 0.5) / steps.length * pr.span, behavior: reduce ? 'auto' : 'smooth' });
    });
  });
  var ticking = false;
  window.addEventListener('scroll', function () {
    if (ticking) return; ticking = true;
    requestAnimationFrame(function () { onScroll(); ticking = false; });
  }, { passive: true });

  /* Install step: a download that takes about two minutes, then starts again. */
  var dl = document.querySelector('.dl');
  if (dl) {
    var dlBar = dl.querySelector('.dl-bar i'), dlGot = dl.querySelector('.dl-got'), dlLeft = dl.querySelector('.dl-left');
    var TOTAL = 117.6, RATE = 0.85, mb = TOTAL * (0.04 + Math.random() * 0.06), doneFor = 0;
    var paint = function () {
      var secs = (TOTAL - mb) / RATE;
      dlBar.style.width = (mb / TOTAL * 100).toFixed(2) + '%';
      dlGot.textContent = mb.toFixed(1);
      if (mb >= TOTAL) dlLeft.textContent = 'Done';
      else if (secs >= 90) dlLeft.textContent = Math.round(secs / 60) + ' mins left';
      else if (secs >= 60) dlLeft.textContent = '1 min left';
      else dlLeft.textContent = Math.max(1, Math.round(secs / 5) * 5) + ' secs left';
    };
    paint();
    if (!reduce) setInterval(function () {
      if (document.hidden) return;
      if (mb >= TOTAL) {
        if (++doneFor < 4) return;
        mb = 0; doneFor = 0; dlBar.style.transition = 'none'; paint();
        void dlBar.offsetWidth; dlBar.style.transition = '';
        return;
      }
      mb = Math.min(TOTAL, mb + RATE * (0.75 + Math.random() * 0.5));
      paint();
    }, 1000);
  }

  /* Show the latest release number; the page holds the last known one. */
  var ver = document.querySelectorAll('[data-version]');
  if (ver.length && window.fetch) {
    fetch('https://api.github.com/repos/saxmansavill-rgb/sylon-app/releases/latest')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var m = d && /^v?(\d+\.\d+\.\d+)$/.exec(d.tag_name || '');
        if (m) ver.forEach(function (el) { el.textContent = m[1]; });
      })
      .catch(function () {});
  }
})();
