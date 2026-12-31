/* Le ruban de Popmix : chaque pochette est une tranche de la bande. Plus la soirée monte, plus elle ondule. */
window.Ruban = (() => {
  const { bor, lis, esc } = Mouv, A = {};
  // Une ambiance n'a pas de pochette : on lui dessine une affiche avec sa photo et son nom.
  const PH = ['v_il', 'v_nu', 'v_tr', 'v_voit', 'ill', 'nuit'], cache = {};
  function affiche(v, i) {
    const cle = v.label; if (cache[cle]) return cache[cle];
    const cv = document.createElement('canvas'); cv.width = cv.height = 560; const g = cv.getContext('2d'), im = new Image(); cache[cle] = cv; cv.pret = false;
    const tracer = () => { g.fillStyle = '#1F140D'; g.fillRect(0, 0, 560, 560); if (im.naturalWidth) { const s = Math.max(560 / im.naturalWidth, 560 / im.naturalHeight), w = im.naturalWidth * s, h = im.naturalHeight * s; g.drawImage(im, (560 - w) * (i < 6 ? .5 : .9), (560 - h) / 2, w, h); }
      if (i % 3 === 1) { g.globalCompositeOperation = 'multiply'; g.fillStyle = '#FF6A1A'; g.fillRect(0, 0, 560, 560); g.globalCompositeOperation = 'source-over'; }
      g.fillStyle = 'rgba(18,10,5,.42)'; g.fillRect(0, 0, 560, 560); g.fillStyle = '#fff'; const mots = v.label.toUpperCase().split(' '); const L = []; let l = ''; g.font = '400 110px Anton, Impact, sans-serif';
      for (const m of mots) { if (l && g.measureText(l + ' ' + m).width > 490) { L.push(l); l = m; } else l = l ? l + ' ' + m : m; } L.push(l);
      const px = Math.min(110, 110 * 490 / Math.max(...L.map((x) => g.measureText(x).width))); g.font = `400 ${px}px Anton, Impact, sans-serif`; L.forEach((x, k) => g.fillText(x, 34, 520 - (L.length - 1 - k) * px * 1.04)); cv.pret = true; };
    im.onload = tracer; im.src = '/img/' + PH[i % 6] + '.webp'; document.fonts.load('400 100px Anton').then(tracer); return cv;
  }
  function pochette(u) { if (cache[u]) return cache[u]; const im = new Image(); im.decoding = 'async'; cache[u] = im; if (u) im.src = u; return im; }
  const html = () => '<div class="rb-mot" aria-hidden="true"><span></span></div><canvas aria-hidden="true"></canvas><div class="mv-sur rb-bas"><div aria-live="polite"></div><div class="rb-bt"></div></div>';
  function init(c) { c.cv = c.q('canvas'); c.g = c.cv.getContext('2d'); c.mt = c.q('.rb-mot span'); c.bas = c.q('.rb-bas'); c.ph = 0; c.vit = 0; c.tw = 0; c.st.insertBefore(c.sc, c.bas); }
  function surK(c, k) { const it = c.items[k]; if (!it) return; c.bas.firstElementChild.innerHTML = (it.sur ? `<p class="rb-sur">${esc(it.sur)}</p>` : '') + `<h2>${esc(it.titre)}</h2><p>${esc(it.sous)}</p>`; c.bas.lastElementChild.innerHTML = it.boutons; if (c.mt.textContent !== it.mot) { c.mt.textContent = it.mot; c.tw = 0; } }
  function frame(c, s, v, dt, t) {
    const W = c.W, H = c.H, R = Math.min(W > 900 ? 1.5 : 2, devicePixelRatio || 1), g = c.g, D = c.D, I = c.items, n = I.length;
    if (c.cv.width !== Math.round(W * R) || c.cv.height !== Math.round(H * R)) { c.cv.width = Math.round(W * R); c.cv.height = Math.round(H * R); }
    g.setTransform(R, 0, 0, R, 0, 0); g.clearRect(0, 0, W, H); g.imageSmoothingQuality = 'medium';
    const mot = D ? Math.min(H * .3, 230) : Math.min(H * .2, 150), tete = c.cv.previousElementSibling.offsetTop, bas = c.bas.offsetHeight + (D ? 34 : 20);
    const libre = H - bas - tete, CH = Math.min(D ? 300 : 250, libre * (D ? .62 : .6)), CW = CH, CY = tete + libre * (D ? .56 : .56), cx = W / 2, PS = D ? 168 : 120;
    c.vit += (Math.min(1, Math.abs(v) * 1.1) - c.vit) * (1 - Math.exp(-dt * 4));
    const en = (u) => { const i = Math.max(0, Math.min(n - 1.001, u)), a = Math.floor(i), b = Math.min(n - 1, a + 1); return I[a].e + (I[b].e - I[a].e) * lis(i - a); }, E = n > 1 ? en(s) : I[0].e;
    if (!c.calme) c.ph += dt * (.5 + E * .7 + c.vit * 2.4);
    const A0 = (D ? 74 : 54) * (.35 + E * .9) + c.vit * (D ? 60 : 40), pas = D ? 3 : 2;
    const pro = (x) => [lis(bor((Math.abs(x - cx) - CW * .5) / (CW * .95))), (x - cx) / PS - s * 2.2 + c.ph], dens = (a, f) => (1 + a * (.35 + .95 * (1 + Math.sin(f)) * .5 * (.6 + E * .8))) / CW;
    const col = (x, u) => { const [a, f] = pro(x), id = Math.round(u); if (id >= 0 && id < n) { const l = u - id + .5, im = I[id].image(); const iw = im.naturalWidth || (im.pret ? im.width : 0), prof = Math.cos(f) * a, h = CH * (1 - a * .2 + prof * .22 * (.5 + E * .6)), y = CY + Math.sin(f * .5 + .6) * A0 * a - (n > 1 ? en(u) - E : 0) * (D ? 190 : 140) * a, d = dens(a, f);
        if (iw) { const ih = im.naturalHeight || im.height; g.drawImage(im, Math.min(iw - 2, Math.max(0, l * iw)), 0, Math.max(1, d * pas * iw), ih, x, y - h / 2, pas + .7, h); } else { g.fillStyle = id % 2 ? '#2E2118' : '#4A382C'; g.fillRect(x, y - h / 2, pas + .7, h); }
        const om = a * bor(.42 - prof * .5); if (om > .02) { g.fillStyle = `rgba(14,8,4,${om.toFixed(2)})`; g.fillRect(x, y - h / 2, pas + .7, h); } const lu = a * bor(prof - .55) * .5; if (lu > .02) { g.fillStyle = `rgba(255,240,225,${lu.toFixed(2)})`; g.fillRect(x, y - h / 2, pas + .7, h); }
        if (l < .012 || l > .988) { g.fillStyle = '#120A05'; g.fillRect(x, y - h / 2 - 1, pas, h + 2); } return d; } return dens(a, f); };
    let u = s; for (let x = cx; x <= W + 4; x += pas) u += col(x, u) * pas; u = s; for (let x = cx - pas; x >= -4; x -= pas) { u -= dens(...pro(x)) * pas; col(x, u); }
    for (let k = c.k - 3; k <= c.k + 4; k++) if (I[k]) I[k].image();
    if (!c.tw) c.tw = c.mt.offsetWidth; const e = Math.min(mot / 96, (W - (D ? 80 : 36)) / Math.max(1, c.tw)); c.mt.style.transform = `translate(${(W - c.tw * e) / 2}px,${(-(E - .5) * 20).toFixed(1)}px) scale(${e.toFixed(4)})`;
  }
  function pose(el, items, k = 0, nom) { let c = A[el.id]; if (c) c.fin(); el.classList.add('ruban');
    c = A[el.id] = Mouv.scene(el, { axe: 'x', n: items.length, nom, pas: (z) => z.D ? 320 : 250, html, init: (z) => { z.items = items; init(z); }, frame, surK, depart: k }); if (k) c.sc.scrollLeft = k * c.pas; return c; }
  return { pose, affiche, pochette, A };
})();
