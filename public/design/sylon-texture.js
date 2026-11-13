/* Draw the 404 lettering over the signature CSS grain. */
(function () {
  'use strict';
  var CAP = 1.5;

  function blank(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; }

  /* ASCII: the text (default "404") drawn in monospace characters, with a light scatter of dots around it. */
  function ascii(ctx, W, H, dpr, cv) {
    var tokens = getComputedStyle(cv);
    var white = tokens.getPropertyValue('--mellow-white').trim();
    var orange = tokens.getPropertyValue('--burnt-orange').trim();
    var light = tokens.getPropertyValue('--ember-light').trim();
    var shadow = tokens.getPropertyValue('--grain-base-mid').trim();
    var txt = (cv.getAttribute('data-sylon-text') || '404').slice(0, 12), size = +cv.getAttribute('data-sylon-size') || (cv.clientWidth < 600 ? 7 : 12);
    var ch = size * dpr, cw = ch * 0.62, cols = Math.ceil(W / cw), rows = Math.ceil(H / ch), set = ' .,:;-=+*x#%@';
    var off = blank(cols, rows), o = off.getContext('2d'), fam = '"Plus Jakarta Sans", system-ui, sans-serif';
    o.fillStyle = white; o.textAlign = 'center'; o.textBaseline = 'middle';
    var fs = rows * 0.8; o.font = '800 ' + Math.round(fs) + 'px ' + fam;
    var mw = o.measureText(txt).width / 0.62; if (mw > cols * 0.9) { fs *= cols * 0.9 / mw; o.font = '800 ' + Math.round(fs) + 'px ' + fam; }
    o.save(); o.scale(1 / 0.62, 1); o.fillText(txt, cols / 2 * 0.62, rows * 0.54); o.restore();
    var cover = o.getImageData(0, 0, cols, rows).data;
    ctx.font = '600 ' + Math.round(ch * 0.92) + 'px ui-monospace, "SF Mono", Menlo, Consolas, monospace'; ctx.textBaseline = 'top';
    for (var y = 0; y < rows; y++) for (var x = 0; x < cols; x++) {
      var a = cover[(y * cols + x) * 4 + 3] / 255;
      if (a > 0.08) {
        var g = a * (0.55 + 0.45 * (1 - y / rows)) * (0.75 + 0.25 * Math.sin(x * 0.21 + y * 0.13)), b = 0.25 + 0.75 * g;
        var k = Math.min(set.length - 1, Math.floor((0.3 + 0.7 * g) * set.length)); if (set[k] === ' ') continue;
        ctx.fillStyle = b > 0.7 ? white : b > 0.35 ? light : orange; ctx.fillText(set[k], x * cw, y * ch);
      } else if (((x * 7 + y * 13) % 31) === 0) { ctx.fillStyle = shadow; ctx.fillText('.', x * cw, y * ch); }
    }
  }

  function draw(cv) {
    var dpr = Math.min(CAP, window.devicePixelRatio || 1);
    var width = Math.round(cv.clientWidth * dpr), height = Math.round(cv.clientHeight * dpr);
    if (!width || !height || (cv.width === width && cv.height === height && cv.hasAttribute('data-sylon-drawn'))) return;
    var ctx = cv.getContext('2d');
    if (!ctx) return;
    cv.width = width;
    cv.height = height;
    ascii(ctx, width, height, dpr, cv);
    cv.setAttribute('data-sylon-drawn', 'ascii');
  }

  function start() {
    var canvas = document.querySelector('canvas[data-sylon-texture="ascii"]');
    if (!canvas) return;
    var fonts = document.fonts ? document.fonts.load('800 40px "Plus Jakarta Sans"').catch(function () {}) : Promise.resolve();
    fonts.then(function () {
      draw(canvas);
      if (window.ResizeObserver) new ResizeObserver(function () { draw(canvas); }).observe(canvas);
      else window.addEventListener('resize', function () { draw(canvas); });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
