/* Popmix · la platine : un vinyle géant qui tourne à 33 tours ; on l'attrape pour le scratcher (il suit le doigt, puis reprend sa vitesse),
   le bras se pose quand on arrive. Coupé si l'appareil demande moins d'animations. */
(function () {
  'use strict';
  var v = document.getElementById('vinyl'); if (!v) return;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var ang = 0, speed = reduce ? 0 : 1.98, vel = speed, drag = null, last = performance.now();
  function center() { var r = v.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  function at(e) { var c = center(); return Math.atan2(e.clientY - c.y, e.clientX - c.x) * 180 / Math.PI; }
  v.addEventListener('pointerdown', function (e) { drag = { a: at(e), base: ang, t: performance.now() }; v.setPointerCapture(e.pointerId); v.classList.add('grab'); });
  v.addEventListener('pointermove', function (e) {
    if (!drag) return; var a = at(e), d = a - drag.a; if (d > 180) d -= 360; if (d < -180) d += 360;
    var now = performance.now(); vel = d / Math.max(8, now - drag.t) * 16; drag.a = a; drag.t = now; ang += d;
    v.style.setProperty('--blur', Math.min(6, Math.abs(vel) * .4).toFixed(1) + 'px');
  });
  var up = function () { drag = null; v.classList.remove('grab'); };
  v.addEventListener('pointerup', up); v.addEventListener('pointercancel', up);
  (function tick(now) {
    var dt = Math.min(48, now - last); last = now;
    if (!drag) { vel += (speed - vel) * .04; ang += vel * dt / 16; v.style.setProperty('--blur', '0px'); }
    v.style.transform = 'rotate(' + ang.toFixed(2) + 'deg)';
    requestAnimationFrame(tick);
  })(performance.now());
})();
