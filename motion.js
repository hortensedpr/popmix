/* Popmix · animations (Web Animations API) : chaque écran arrive en cascade, les pochettes glissent dans les carrousels,
   les boutons choisis rebondissent, les pochettes s'inclinent sous la souris, les boutons principaux sont aimantés.
   Rien ne touche au code de l'appli : on observe simplement l'écran qui devient actif. Coupé si l'appareil demande moins d'animations. */
(function () {
  'use strict';
  var reduce = matchMedia('(prefers-reduced-motion: reduce)'), fine = matchMedia('(pointer: fine)');
  var EASE = 'cubic-bezier(.16,1,.3,1)', SPRING = 'cubic-bezier(.2,1.35,.4,1)';
  function rise(el, d, dist) {
    el.animate([{ opacity: 0, transform: 'translateY(' + (dist || 18) + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 650, delay: d, easing: EASE, fill: 'backwards' });
  }
  function enterView(v) {
    if (reduce.matches) return;
    var kids = Array.prototype.slice.call(v.children).filter(function (k) { return !k.hidden && k.offsetParent !== null; });
    kids.forEach(function (k, i) {
      if (k.classList.contains('party-card')) {
        k.animate([{ opacity: 0, transform: 'translateY(28px) rotate(-2deg) scale(.98)' }, { opacity: 1, transform: 'none' }], { duration: 800, delay: i * 70, easing: SPRING, fill: 'backwards' });
        k.querySelectorAll('.picks button, .seg button').forEach(function (b, j) { b.animate([{ opacity: 0, transform: 'scale(.85)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: 250 + i * 70 + j * 22, easing: SPRING, fill: 'backwards' }); });
      } else rise(k, Math.min(i * 70, 500));
    });
  }
  // un écran devient actif → cascade
  var views = document.querySelectorAll('main .view');
  var mo = new MutationObserver(function (list) {
    list.forEach(function (m) { if (m.target.classList.contains('active') && !(m.oldValue || '').includes('active')) enterView(m.target); });
  });
  views.forEach(function (v) { mo.observe(v, { attributes: true, attributeFilter: ['class'], attributeOldValue: true }); });
  addEventListener('DOMContentLoaded', function () { var a = document.querySelector('main .view.active'); if (a) enterView(a); });
  if (document.readyState !== 'loading') { var a0 = document.querySelector('main .view.active'); if (a0) enterView(a0); }
  // pochettes et lignes ajoutées plus tard (carrousels, résultats, file d'attente) → glissent en place
  var seen = new WeakSet();
  new MutationObserver(function (list) {
    if (reduce.matches) return;
    var n = 0;
    list.forEach(function (m) {
      m.addedNodes.forEach(function (node) {
        if (node.nodeType !== 1) return;
        var items = node.matches('.tile, .tr, .qi, .ri, .sc, .row-h') ? [node] : Array.prototype.slice.call(node.querySelectorAll('.tile, .tr, .qi, .ri, .sc, .row-h, .ph-h'));
        items.slice(0, 40).forEach(function (el) {
          if (seen.has(el)) return; seen.add(el);
          var horiz = el.classList.contains('tile');
          el.animate([{ opacity: 0, transform: horiz ? 'translateX(30px) rotate(2deg)' : 'translateY(12px)' }, { opacity: 1, transform: 'none' }], { duration: 600, delay: Math.min(n++ * 35, 600), easing: EASE, fill: 'backwards' });
        });
      });
    });
  }).observe(document.querySelector('main'), { childList: true, subtree: true });
  // rebond quand on choisit une option
  document.addEventListener('click', function (e) {
    if (reduce.matches) return;
    var b = e.target.closest && e.target.closest('.picks button, .seg button, .chip-btn, .vibe, .buzz, .choice');
    if (b) b.animate([{ transform: 'scale(.9)' }, { transform: 'scale(1.05)' }, { transform: 'none' }], { duration: 380, easing: SPRING });
  });
  // pochettes qui s'inclinent sous la souris, boutons principaux aimantés
  document.addEventListener('pointermove', function (e) {
    if (reduce.matches || !fine.matches || !e.target.closest) return;
    var t = e.target.closest('.tile, .vibe'), b = e.target.closest('.btn.big, .play-big, #spConnectGo');
    var el = t || b; if (!el) return;
    var r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
    el.style.transition = 'transform .15s ' + EASE;
    el.style.transform = t ? 'perspective(600px) rotateY(' + (x * 14).toFixed(1) + 'deg) rotateX(' + (-y * 14).toFixed(1) + 'deg) translateY(-4px)' : 'translate(' + (x * 12).toFixed(1) + 'px,' + (y * 10).toFixed(1) + 'px)';
  }, { passive: true });
  document.addEventListener('pointerout', function (e) {
    var el = e.target.closest && e.target.closest('.tile, .vibe, .btn.big, .play-big, #spConnectGo');
    if (!el || el.contains(e.relatedTarget)) return;
    el.style.transition = 'transform .6s ' + SPRING; el.style.transform = '';
  });
})();
