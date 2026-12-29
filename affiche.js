/* Popmix · l'affiche : le titre remplit l'affiche, et le passage d'un morceau à l'autre la découpe en bandes.
   Pendant une vraie transition du DJ, la découpe suit la musique ; le curseur permet de regarder dessous, et de lancer le passage. */
(function () {
  'use strict';
  var N = 14, reduce = matchMedia('(prefers-reduced-motion: reduce)'), $ = function (s) { return document.querySelector(s); };
  var cv = document.createElement('canvas').getContext('2d');
  function clean(t) {
    var c = String(t || '').replace(/\s*[([].*?[)\]]/g, '').replace(/\s+[-–]\s+.*(remaster|version|edit|mix|live|radio|feat).*$/i, '').trim() || String(t || '');
    var w = c.toUpperCase().split(/\s+/); return w.length > 10 ? w.slice(0, 10).join(' ') + '…' : w.join(' ');
  }
  // Coupe le titre en 1 à 4 lignes : on garde la coupe où les lettres sont le moins déformées
  function mesure(txt, W, H) {
    var words = clean(txt).split(' '), best = null; cv.font = '400 100px Anton, Impact, sans-serif';
    function essaie(ls) {
      var gap = 14, lh = (H - gap * (ls.length - 1)) / ls.length, cost = 0;
      var out = ls.map(function (l) {
        var m = cv.measureText(l), a = m.actualBoundingBoxAscent, d = Math.max(0, m.actualBoundingBoxDescent), sx = W / Math.max(1, m.width), sy = lh / (a + d), r = sy / sx;
        cost += Math.abs(Math.log(r / 1.35)); if (r > 2.7) sy = sx * 2.7; if (r < .6) sx = sy / .6;
        return { l: l, sx: sx, sy: sy, a: a, h: sy * (a + d) };
      });
      cost = cost / ls.length; if (!best || cost < best.cost) best = { cost: cost, out: out, gap: gap };
    }
    (function coupe(from, ls) {
      if (from === words.length) return essaie(ls);
      if (ls.length === 4) return;
      for (var i = from + 1; i <= words.length; i++) coupe(i, ls.concat(words.slice(from, i).join(' ')));
    })(0, []);
    return best;
  }
  function Affiche(el, haut, bas) {
    var self = this, feuilles = [[], []], bandes = [], W = 0, H = 0; this.t = ['', '']; this.p = -1; this.side = 0;
    for (var k = 0; k < N; k++) {
      var b = document.createElement('div'); b.className = 'bande'; b.style.top = (k * 100 / N) + '%'; b.style.height = 'calc(' + (100 / N) + '% + 1px)';
      [1, 0].forEach(function (s) { var f = document.createElement('div'); f.className = 'feuille s' + s; b.appendChild(f); feuilles[s].push(f); });
      el.appendChild(b); bandes.push(b);
    }
    this.titre = function (s, t) { if (this.t[s] !== t) { this.t[s] = t; this.pose(s); } };
    this.pose = function (s) {
      if (!W) return; var x = W > 700 ? 36 : 24, h = H - haut() - bas(), m = mesure(this.t[s], W - 2 * x, h), tot = m.out.reduce(function (n, l) { return n + l.h; }, 0) + m.gap * (m.out.length - 1), y = haut() + Math.max(0, (h - tot) / 2);
      var html = m.out.map(function (l) {
        // la ligne de base d'une boîte de 100px en interligne 1 : mesurée une fois par police
        var o = '<span style="transform:translate(' + x + 'px,' + (y - (base() - l.a) * l.sy).toFixed(1) + 'px) scale(' + l.sx.toFixed(4) + ',' + l.sy.toFixed(4) + ')">' + l.l.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</span>'; y += l.h + m.gap; return o;
      }).join('');
      feuilles[s].forEach(function (f, k) { f.style.height = H + 'px'; f.style.top = (-k * H / N) + 'px'; f.innerHTML = html; });
    };
    // p : 0 = le morceau en cours, 1 = le suivant ; side : la photo du morceau en cours
    this.coupe = function (p, side) {
      if (Math.abs(p - this.p) < .0005 && side === this.side) return; this.p = p; this.side = side;
      for (var k = 0; k < N; k++) {
        var q = Math.min(1, Math.max(0, p * 5 - k / N * 4)); q = q * q * (3 - 2 * q); var d = k % 2 ? 1 : -1;
        feuilles[side][k].style.transform = 'translateX(' + (d * q * 100).toFixed(2) + '%)'; feuilles[1 - side][k].style.transform = 'translateX(' + (-d * (1 - q) * 100).toFixed(2) + '%)';
      }
    };
    this.refait = function () { W = el.clientWidth; H = el.clientHeight; if (W) { self.pose(0); self.pose(1); } };
    new ResizeObserver(this.refait).observe(el); this.coupe(0, 0);
  }
  var B0 = 0;
  function base() {
    if (B0) return B0; var d = document.createElement('div'); d.style.cssText = 'position:absolute;visibility:hidden;font:400 100px/1 Anton,Impact,sans-serif;white-space:pre'; d.innerHTML = 'H<i style="display:inline-block;width:1px;height:0"></i>';
    document.body.appendChild(d); B0 = d.lastChild.getBoundingClientRect().bottom - d.getBoundingClientRect().top; d.remove(); return B0;
  }
  var desk = matchMedia('(min-width:1024px)'), haut = function () { return desk.matches ? 32 : 68; };

  /* accueil : on glisse sur l'affiche pour passer de l'une à l'autre */
  var hEl = $('#affHome'), home = new Affiche(hEl, haut, function () { return 26; }), hp = 0, but = 0, prise = null;
  home.titre(0, 'Pop mix'); home.titre(1, 'Ce soir');
  if (!reduce.matches) { hp = 1; setTimeout(function () { but = 0; }, 0); }
  hEl.addEventListener('pointerdown', function (e) { prise = { x: e.clientX, p: hp }; });
  addEventListener('pointermove', function (e) { if (prise) { hp = but = Math.min(1, Math.max(0, prise.p + Math.abs(e.clientX - prise.x) * (prise.p > .5 ? -1 : 1) / (hEl.clientWidth * .7))); } });
  var lache = function () { if (prise) { but = hp > .5 ? 1 : 0; prise = null; } };
  addEventListener('pointerup', lache); addEventListener('pointercancel', lache);

  /* en cours */
  var now = new Affiche($('#affNow'), haut, function () { return 74; }), fader = $('#fader'), side = 0, cur = null, main = 0, tenu = false, attend = 0, anim = null, vu = null;
  var nom = function (t) { return t ? t.title : 'Prêt à jouer'; };
  fader.addEventListener('input', function () { tenu = true; main = fader.value / 100; });
  fader.addEventListener('change', function () { tenu = false; if (main > .65 && mix.on && !mix.trans && mix.queue[0]) { attend = performance.now() + 7000; skipNow(); } });
  function pas(dt) {
    var nx = mix.queue[0] || null, p;
    if (mix.trans) {
      var tr = mix.trans; if (cur !== tr.from) { cur = tr.from; } nx = tr.to; vu = nx; anim = null;
      var T = tr.switchAt - Math.min(tr.D / 2, 1), v = Math.min(1, Math.max(0, (ctx.currentTime - T) / Math.max(tr.D, .7))); p = Math.max(v, tenu ? 0 : Math.min(main, .999) * (1 - v) + v); tenu = false;
    } else {
      if (mix.cur !== cur) {
        if (vu && mix.cur === vu) { side = 1 - side; cur = mix.cur; main = 0; attend = 0; }       // le DJ vient de passer au suivant
        else if (cur && mix.cur && !reduce.matches) { if (!anim || anim.to !== mix.cur) anim = { to: mix.cur, t: 0, d: main }; }
        else { cur = mix.cur; main = 0; }
        vu = null;
      }
      if (anim) { nx = anim.to; anim.t += dt / 900; p = Math.min(1, anim.d + (1 - anim.d) * anim.t); if (anim.t >= 1) { cur = anim.to; side = 1 - side; anim = null; main = 0; attend = 0; p = 0; nx = mix.queue[0] || null; } }
      else { if (!tenu && performance.now() > attend) main = main < .004 ? 0 : main * Math.pow(.86, dt / 16); p = main; }
    }
    now.titre(side, nom(cur)); now.titre(1 - side, nx ? nx.title : 'À suivre'); now.coupe(p, side);
    if (!tenu) fader.value = Math.round(p * 100);
    fader.disabled = !nx || !mix.on;
    if (mix.trans && mix.cur === mix.trans.to) nx = mix.queue[0] || null;
    txt('#nxTitle', nx ? nx.title : 'Rien en file'); txt('#nxArtist', nx ? nx.artist : '');
    txt('#mBpm', $('#djBpm').textContent);
  }
  function txt(s, v) { var e = $(s); if (e.textContent !== v) e.textContent = v; }
  var av = performance.now();
  (function boucle(t) {
    var dt = Math.min(60, t - av); av = t;
    if (!document.hidden) {
      if ($('#view-home').classList.contains('active')) { if (!prise && Math.abs(but - hp) > .001) hp += (but - hp) * (1 - Math.pow(.95, dt / 16)); else if (!prise) hp = but; home.coupe(hp, 0); }
      else if ($('#view-now').classList.contains('active')) pas(dt);
    }
    requestAnimationFrame(boucle);
  })(av);
  document.fonts.load('400 100px Anton').then(function () { B0 = 0; home.refait(); now.refait(); });
})();
