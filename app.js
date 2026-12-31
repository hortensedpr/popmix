/* Popmix : DJ virtuel, blind test et karaoké. Tout tourne dans le navigateur avec la Web Audio API. */
'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const ICON = {
  pause: '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M5 5v14l9-7zM15 5h3v14h-3z"/></svg>',
};
async function api(path) {
  const r = await fetch(path);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Erreur ' + r.status);
  return j;
}
const store = {
  get(k, d) { try { const v = localStorage.getItem('popmix.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('popmix.' + k, JSON.stringify(v)); } catch {} },
};
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200); }

/* ---------------- Réglages ---------------- */
const settings = Object.assign({ engine: 'sp', duration: 8, style: 'auto', tempoSync: true, maxShift: 8, onBeat: true, volume: 90 }, store.get('settings', {}));
const STYLES = { fondu: 'Fondu enchaîné', filtre: 'Filtre', basses: 'Échange de basses', echo: 'Écho', coupe: 'Coupe nette', frein: 'Frein vinyle' };

/* ---------------- Moteur audio ---------------- */
let ctx, master, analyser;
function ensureCtx() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'playback' });
    master = ctx.createGain();
    master.gain.value = settings.volume / 100;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -8; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    analyser = ctx.createAnalyser(); analyser.fftSize = 256; analyser.smoothingTimeConstant = 0.8;
    master.connect(comp); comp.connect(analyser); analyser.connect(ctx.destination);
  }
  if (ctx.state === 'suspended' && !mix.paused) ctx.resume();
  try { spx.sdk?.activateElement?.(); } catch {}
  return ctx;
}

const loading = new Map();
function loadBuffer(t) {
  if (t.buffer) return Promise.resolve(t.buffer);
  if (loading.has(t.id)) return loading.get(t.id);
  const p = (async () => {
    ensureCtx();
    let ab;
    if (t.file) ab = await t.file.arrayBuffer();
    else {
      let r = await fetch('/api/audio?url=' + encodeURIComponent(t.preview));
      if (!r.ok && t.dzId) { // extrait expiré : on redemande un lien neuf
        const fresh = await api('/api/track?id=' + t.dzId);
        t.preview = fresh.preview;
        r = await fetch('/api/audio?url=' + encodeURIComponent(t.preview));
      }
      if (!r.ok) throw new Error('Extrait indisponible');
      ab = await r.arrayBuffer();
    }
    const buf = await new Promise((ok, ko) => ctx.decodeAudioData(ab, ok, ko));
    Object.assign(t, analyze(buf, t.dzBpm || 0));
    t.buffer = buf;
    return buf;
  })();
  loading.set(t.id, p);
  p.catch(() => loading.delete(t.id));
  return p;
}

// Analyse : tempo (autocorrélation de l'enveloppe des basses), position des temps, énergie.
function analyze(buf, hint) {
  const sr = buf.sampleRate, n = Math.min(buf.length, sr * 90);
  const c0 = buf.getChannelData(0), c1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : c0;
  const hop = Math.round(sr / 100), hr = sr / hop, frames = Math.floor(n / hop);
  const env = new Float32Array(frames);
  const a = Math.exp((-2 * Math.PI * 150) / sr);
  let lp = 0, tot = 0;
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * hop, e = i + hop; i < e; i++) { const x = (c0[i] + c1[i]) * 0.5; lp = (1 - a) * x + a * lp; s += lp * lp; tot += x * x; }
    env[f] = Math.sqrt(s / hop);
  }
  const on = new Float32Array(frames);
  for (let f = 1; f < frames; f++) { const d = env[f] - env[f - 1]; on[f] = d > 0 ? d : 0; }
  // Densité rythmique : nombre d'attaques nettes par seconde (un morceau calme en a peu)
  let onMean = 0; for (let f = 0; f < frames; f++) onMean += on[f]; onMean /= frames || 1;
  let hits = 0; for (let f = 1; f < frames - 1; f++) if (on[f] > onMean * 3 && on[f] >= on[f - 1] && on[f] > on[f + 1]) hits++;
  const dens = Math.round(Math.min(1, hits / (frames / hr) / 6) * 100) / 100;
  const minL = Math.floor((60 * hr) / 185), maxL = Math.ceil((60 * hr) / 68), sc = [];
  let bestL = minL, best = -1;
  for (let L = minL; L <= maxL; L++) {
    let s = 0;
    for (let f = L; f < frames; f++) s += on[f] * on[f - L];
    const bpm = (60 * hr) / L;
    s *= 1 - Math.min(Math.abs(bpm - 120) / 260, 0.3);
    sc[L] = s;
    if (s > best) { best = s; bestL = L; }
  }
  let mean = 0, cnt = 0;
  for (let k = minL; k <= maxL; k++) if (sc[k] > 0) { mean += sc[k]; cnt++; }
  const peak = cnt ? best / (mean / cnt) : 1;
  let L = bestL;
  const y0 = sc[L - 1] || 0, y1 = sc[L], y2 = sc[L + 1] || 0, den = y0 - 2 * y1 + y2;
  if (den) L += (0.5 * (y0 - y2)) / den;
  let bpm = (60 * hr) / L;
  if (hint > 40) for (const m of [1, 2, 0.5]) if (Math.abs(hint * m - bpm) / bpm < 0.04) { bpm = hint * m; break; }
  while (bpm < 78) bpm *= 2;
  while (bpm > 170) bpm /= 2;
  // Phase des temps : enveloppe fine (2,5 ms) sur les 30 premières secondes.
  const fh = Math.round(sr / 400), fr = sr / fh, fAll = Math.floor(Math.min(buf.length, sr * 600) / fh), ff = Math.min(fAll, Math.floor((sr * 30) / fh)), fo = new Float32Array(fAll);
  let lp2 = 0, prev = 0;
  for (let f = 0; f < fAll; f++) {
    let s = 0;
    for (let i = f * fh, e = i + fh; i < e; i++) { const x = (c0[i] + c1[i]) * 0.5; lp2 = (1 - a) * x + a * lp2; s += lp2 * lp2; }
    const v = Math.sqrt(s / fh); fo[f] = v > prev ? v - prev : 0; prev = v;
  }
  // Affinage conjoint du tempo (±2 %) et de la phase par peigne.
  let off = 0, bs = -1, fine = bpm;
  for (let st = -40; st <= 40; st++) {
    const b = bpm * (1 + st / 2000), per = (60 * fr) / b;
    for (let o = 0; o < per; o++) {
      let s = 0;
      for (let t = o; t < ff - 1; t += per) { const k = Math.round(t); s += fo[k] + fo[k + 1]; }
      if (s > bs) { bs = s; off = o; fine = b; }
    }
  }
  bpm = fine;
  const key = detectKey(c0, c1, sr, Math.min(buf.length, sr * 45));
  return { ...key, dens, bpm: Math.round(bpm * 100) / 100, beatOffset: Math.max(0, off / fr - 0.004), energy: Math.min(1, Math.sqrt(tot / n) * 4), analyzed: true, env: fo, envRate: fr, bpmConf: Math.max(0, Math.min(1, (peak - 1) / 1.5)) };
}

// Tonalité : chromagramme (FFT) comparé aux profils de Krumhansl, puis code Camelot (8A, 11B…) utilisé par les DJ.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nc = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nc;
      }
    }
  }
}
const KMAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KMIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NOTE = ['Do', 'Do#', 'Ré', 'Mi♭', 'Mi', 'Fa', 'Fa#', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
function detectKey(c0, c1, sr, n) {
  const N = 8192, hop = N * 2, re = new Float64Array(N), im = new Float64Array(N), chroma = new Float64Array(12);
  const binPc = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) { const f = (k * sr) / N; if (f < 60 || f > 2000) continue; binPc[k] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12; }
  const kHi = Math.round((2500 * N) / sr);
  let hiE = 0, allE = 0;
  for (let st = 0; st + N < n; st += hop) {
    for (let i = 0; i < N; i++) { re[i] = (c0[st + i] + c1[st + i]) * 0.5 * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; }
    fft(re, im);
    let tot = 0; const fr = new Float64Array(12);
    for (let k = 1; k < N / 2; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      allE += m; if (k >= kHi) hiE += m;
      if (binPc[k] >= 0) { fr[binPc[k]] += m; tot += m; }
    }
    if (tot > 0) for (let q = 0; q < 12; q++) chroma[q] += fr[q] / tot;
  }
  const bright = allE ? Math.round(Math.min(1, (hiE / allE) * 2.5) * 100) / 100 : 0.5;
  const corr = (prof, r) => { let mx = 0, my = 0; for (let i = 0; i < 12; i++) { mx += chroma[(i + r) % 12]; my += prof[i]; } mx /= 12; my /= 12; let a = 0, b = 0, c = 0; for (let i = 0; i < 12; i++) { const x = chroma[(i + r) % 12] - mx, y = prof[i] - my; a += x * y; b += x * x; c += y * y; } return b && c ? a / Math.sqrt(b * c) : 0; };
  let best = -2, second = -2, pc = 0, minor = false;
  for (let r = 0; r < 12; r++) for (const [prof, mi] of [[KMAJ, false], [KMIN, true]]) { const v = corr(prof, r); if (v > best) { second = best; best = v; pc = r; minor = mi; } else if (v > second) second = v; }
  if (best <= 0) return { camelot: '', keyName: '', keyConf: 0, bright };
  const num = ((((minor ? pc + 3 : pc) * 7) % 12) + 7) % 12 + 1;
  return { camelot: num + (minor ? 'A' : 'B'), keyName: NOTE[pc] + (minor ? ' mineur' : ' majeur'), keyConf: Math.max(0, Math.min(1, (best - second) * 6)), bright };
}
// Compatibilité harmonique (roue Camelot) : 1 = même tonalité, 0,8 = voisine, 0 = dissonant
function keyCompat(a, b) {
  if (!a.camelot || !b.camelot) return 0.4;
  const na = parseInt(a.camelot), nb = parseInt(b.camelot), la = a.camelot.slice(-1), lb = b.camelot.slice(-1);
  const d = Math.min((na - nb + 12) % 12, (nb - na + 12) % 12);
  if (d === 0 && la === lb) return 1;
  if (d === 0 || (d === 1 && la === lb)) return 0.85;
  if (d === 2 && la === lb) return 0.35;
  if (d === 1) return 0.25;
  return 0;
}

// Analyse en arrière-plan (tempo réel + tonalité) des titres de la file et des soirées, gardée en mémoire.
const feat = store.get('feat2', {});
let featSave = 0;
const featCtx = () => (window._fctx ||= new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 44100));
function applyFeat(t, f) { if (f && !f.miss) Object.assign(t, { bpm: f.bpm, camelot: f.camelot, keyName: f.keyName, keyConf: f.keyConf, bpmConf: f.bpmConf, bright: f.bright, dens: f.dens, energy: t.energy ?? f.energy, analyzed: t.analyzed || false, featDone: true }); return t; }
// L'extrait vient directement de Deezer (plus rapide) ; le relais de l'appli prend la suite si ce chemin est fermé.
async function getClip(url) {
  try { const r = await fetch(url, { referrerPolicy: 'no-referrer' }); if (r.ok || r.status === 403) return r; } catch {} // 403 : lien expiré, l'appelant en redemande un
  return fetch('/api/audio?url=' + encodeURIComponent(url));
}
async function analyzeTrack(t) {
  if (t.buffer) return t;
  const k = tkey(t);
  if (feat[k]) return applyFeat(t, feat[k]);
  try {
    if (!t.preview && !t.file) await toDeezer(t);
    let ab;
    if (t.file) ab = await t.file.arrayBuffer();
    else {
      let r = await getClip(t.preview);
      if (!r.ok && t.dzId) { const fresh = await api('/api/track?id=' + t.dzId); t.preview = fresh.preview; r = await getClip(t.preview); }
      if (!r.ok) throw new Error('extrait');
      ab = await r.arrayBuffer();
    }
    const buf = await new Promise((ok, ko) => featCtx().decodeAudioData(ab, ok, ko));
    const a = analyze(buf, t.dzBpm || 0);
    feat[k] = { bpm: a.bpm, camelot: a.camelot, keyName: a.keyName, keyConf: Math.round(a.keyConf * 100) / 100, bpmConf: Math.round(a.bpmConf * 100) / 100, energy: Math.round(a.energy * 100) / 100, bright: a.bright, dens: a.dens };
  } catch { feat[k] = { miss: true }; }
  clearTimeout(featSave); featSave = setTimeout(() => { const ks = Object.keys(feat); if (ks.length > 3000) ks.slice(0, ks.length - 3000).forEach((x) => delete feat[x]); store.set('feat2', feat); }, 800);
  return applyFeat(t, feat[k]);
}
// « Ce qui va ensemble » : morceaux que les auditeurs de ListenBrainz écoutent à la suite, tags de genre et d'ambiance.
const vibe = store.get('vibe2', {});
const nkey = (a, t) => {
  const n = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const art = n(a).split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\bwith\b|\bet\b)\s*/)[0].replace(/[^a-z0-9]+/g, ' ').trim();
  return art + '|' + n(t).replace(/\s*[([].*?[)\]]/g, '').replace(/\s+-\s+.*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
};
const tnk = (t) => (t._nk ||= nkey(t.artistMain || t.artist, t.title));
function applyVibe(t) {
  const v = vibe[tkey(t)];
  if (!v || v.miss) return t;
  t.mbid = v.mbid; t.tags = v.tags;
  if (!t.simMap) { t.simMap = new Map(); const mx = v.sim?.[0]?.[2] || 1; (v.sim || []).forEach(([ti, ar, sc]) => t.simMap.set(nkey(ar, ti), sc / mx)); }
  return t;
}
async function vibeAll(list, onStep) {
  const stale = (v) => !v || (v.miss && Date.now() - (v.at || 0) > 864e5); // un échec est retenté le lendemain
  const todo = [...new Set(list.filter((t) => t && !t.file && stale(vibe[tkey(t)])))];
  for (let i = 0; i < todo.length; i += 40) {
    const chunk = todo.slice(i, i + 40);
    try {
      const r = await fetch('/api/vibe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: chunk.map((t) => ({ k: tkey(t), isrc: t.isrc || '', artist: t.artistMain || t.artist, title: t.title })) }) });
      if (!r.ok) throw new Error();
      const j = await r.json();
      for (const t of chunk) { const o = j.out?.[tkey(t)]; vibe[tkey(t)] = o ? { ...o, sim: (o.sim || []).slice(0, 20) } : { miss: true, at: Date.now() }; }
    } catch {}
    onStep?.(Math.min(i + 40, todo.length), todo.length);
  }
  const ks = Object.keys(vibe); if (ks.length > 900) ks.slice(0, ks.length - 900).forEach((x) => delete vibe[x]);
  store.set('vibe2', vibe);
  list.forEach((t) => t && applyVibe(t));
  return list;
}
// Les morceaux que les gens écoutent juste avant ou après (0 à 1)
function together(a, b) { return Math.max(a.simMap?.get(tnk(b)) || 0, b.simMap?.get(tnk(a)) || 0); }
const MOODS = {
  fete: /party|dance|club|banger|energetic|upbeat|hype|edm|festival|disco|funky|groovy/,
  calme: /chill|ambient|mellow|relax|downtempo|lounge|calm|soft|acoustic|lo-?fi|dreamy|atmospheric/,
  sombre: /sad|melanchol|dark|emotional|depress|moody|gloomy|introspective|heartbreak/,
  joyeux: /happy|feel ?good|fun|summer|sunny|uplifting|cheerful|joy/,
  sensuel: /love|romantic|sensual|sexy|slow jam|r&b|rnb/,
  dur: /aggressive|hard|heavy|angry|drill|trap|metal|punk/,
};
function moodTags(t) {
  if (t._mood !== undefined) return t._mood;
  if (!t.tags) return (t._mood = null);
  const m = {}; let any = 0;
  for (const [g, w] of Object.entries(t.tags)) for (const [k, re] of Object.entries(MOODS)) if (re.test(g)) { m[k] = (m[k] || 0) + w; any = 1; }
  return (t._mood = any ? m : null);
}
function tagCos(a, b) {
  if (!a.tags || !b.tags) return null;
  let x = 0, na = 0, nb = 0;
  for (const [g, w] of Object.entries(a.tags)) { na += w * w; if (b.tags[g]) x += w * b.tags[g]; }
  for (const w of Object.values(b.tags)) nb += w * w;
  return na && nb ? x / Math.sqrt(na * nb) : 0;
}
// Écart d'ambiance (0 = même ambiance, 1 = très différente) : son (aigus, densité, majeur/mineur, volume) et tags d'humeur
function moodGap(a, b) {
  let g = 0, n = 0;
  if (a.bright != null && b.bright != null) { g += Math.abs(a.bright - b.bright) * 1.2; n += 1.2; }
  if (a.dens != null && b.dens != null) { g += Math.abs(a.dens - b.dens); n += 1; }
  if (a.camelot && b.camelot && (a.keyConf ?? 0.5) > 0.2 && (b.keyConf ?? 0.5) > 0.2) { g += (a.camelot.slice(-1) !== b.camelot.slice(-1) ? 0.6 : 0) * 0.8; n += 0.8; }
  const ma = moodTags(a), mb = moodTags(b);
  if (ma && mb) {
    const keys = new Set([...Object.keys(ma), ...Object.keys(mb)]), sa = Object.values(ma).reduce((x, y) => x + y, 0), sb = Object.values(mb).reduce((x, y) => x + y, 0);
    let d = 0; for (const k of keys) d += Math.abs((ma[k] || 0) / sa - (mb[k] || 0) / sb);
    g += (d / 2) * 2; n += 2;
  }
  return n ? g / n : 0.3;
}
// Score global « ces deux titres vont ensemble » (le tempo est géré à part)
// Familles musicales : déduites des tags ListenBrainz, sinon du genre Spotify ou Deezer
const FAM = {
  rap: /\brap\b|hip.?hop|trap|drill|grime|boom bap/,
  rnb: /r&b|rnb|neo.?soul|contemporary r/,
  electro: /house|techno|edm|electro(?!pop)|\bdance\b|trance|dubstep|drum and bass|garage|big room|club/,
  pop: /\bpop\b|dance-pop|synth.?pop|electropop|teen pop/,
  chanson: /chanson|vari[eé]t|french pop|nouvelle sc|pop fran/,
  rock: /rock|indie|alternative|punk|metal|grunge/,
  latin: /latin|reggaeton|afro|dancehall|reggae|kompa|zouk|amapiano|baile|salsa|bachata/,
  groove: /funk|disco|jazz|\bsoul\b|motown|boogie/,
};
const FAM_OK = { // proximité entre familles (1 = même famille, 0 = rien à voir)
  'pop|electro': 0.6, 'pop|rnb': 0.6, 'pop|chanson': 0.7, 'pop|latin': 0.5, 'pop|rock': 0.45, 'pop|groove': 0.55, 'pop|rap': 0.5,
  'rap|rnb': 0.75, 'rap|latin': 0.6, 'rap|electro': 0.25, 'rap|chanson': 0.25, 'rap|rock': 0.1, 'rap|groove': 0.35,
  'rnb|groove': 0.7, 'rnb|latin': 0.55, 'rnb|electro': 0.35, 'rnb|chanson': 0.3, 'rnb|rock': 0.15,
  'electro|groove': 0.55, 'electro|latin': 0.45, 'electro|chanson': 0.25, 'electro|rock': 0.25,
  'chanson|rock': 0.45, 'chanson|groove': 0.35, 'chanson|latin': 0.3, 'rock|groove': 0.4, 'rock|latin': 0.1, 'latin|groove': 0.5,
};
function famOf(t) {
  if (t._fam !== undefined) return t._fam;
  const sc = {};
  const add = (txt, w) => { txt = String(txt || '').toLowerCase(); for (const [f, re] of Object.entries(FAM)) if (re.test(txt)) sc[f] = (sc[f] || 0) + w; };
  for (const [g, w] of Object.entries(t.tags || {})) add(g, w);
  String(t.genre || '').split(',').forEach((g, i) => add(g, i === 0 ? 0.6 : 0.3));
  if (sc.chanson) sc.pop = (sc.pop || 0) * 0.5; // la chanson française est souvent aussi taguée « pop »
  const best = Object.entries(sc).sort((a, b) => b[1] - a[1])[0];
  return (t._fam = best ? best[0] : null);
}
function famCompat(a, b) {
  const fa = famOf(a), fb = famOf(b);
  if (!fa || !fb) return 0.55;
  if (fa === fb) return 1;
  return FAM_OK[fa + '|' + fb] ?? FAM_OK[fb + '|' + fa] ?? 0.2;
}
function fit(a, b) {
  const tc = tagCos(a, b);
  return together(a, b) * 3 + (tc == null ? 0.5 : tc) * 2 - moodGap(a, b) * 3 + keyCompat(a, b) * 1.5 + (famCompat(a, b) - 0.6) * 5;
}
// Candidats issus des écoutes partagées : les morceaux que les gens écoutent avec ce titre
function lbCandidates(seed, n = 15) {
  const v = vibe[tkey(seed)];
  return (v?.sim || []).slice(0, n).map(([title, artist]) => ({ id: 'lb:' + nkey(artist, title), title, artist, artistMain: String(artist).split(/\s*(?:,|&| feat\.? | ft\.? )\s*/i)[0], cover: '', src: 'lb' })).filter(allowed);
}
async function analyzeAll(list, onStep) {
  let done = 0;
  await mapLimit(list, 4, async (t) => { await analyzeTrack(t); onStep?.(++done, list.length); });
  return list;
}
// Même travail, mais en temps limité : d'abord les titres choisis (must), puis les titres de rechange (extra).
// On rend la main quand les titres choisis et « wait » (les ambiances) sont prêts et que « soft » ms sont passées,
// au plus tard à « late » ms si les titres choisis sont prêts, et à « hard » ms dans tous les cas.
// Les titres de rechange restants finissent en arrière-plan : ils servent à remplacer un son.
function analyzeSoon(must, extra, { wait, soft = 7000, late = 11000, hard = 18000, onStep } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now(), rest = [...extra];
    let ready = 0, waited = !wait, over = false;
    const check = () => {
      const dt = Date.now() - t0;
      if (over || !(dt >= hard || (ready >= must.length && (dt >= late || (waited && (dt >= soft || !rest.length)))))) return;
      over = true; clearInterval(iv); resolve();
      setTimeout(() => mapLimit(rest.splice(0), 2, analyzeTrack).catch(() => {}), 1500);
    };
    const iv = setInterval(check, 200);
    wait?.then(() => { waited = true; });
    mapLimit(must, 6, async (t) => { await analyzeTrack(t); ready++; if (!over) onStep?.(ready, must.length); })
      .then(() => mapLimit(Array(6).fill(0), 6, async () => { while (!over && rest.length) await analyzeTrack(rest.shift()); }));
  });
}
// Ordre harmonique : le tempo avance par petits pas (dans le sens voulu) et chaque titre est dans une tonalité compatible avec le précédent.
function harmonicOrder(list, { start = null, dir = 1, strict = false } = {}) {
  const left = list.filter((t) => t.bpm), noBpm = list.filter((t) => !t.bpm);
  const fold = (b, ref) => { let x = b; if (ref) { while (x > ref * 1.4) x /= 2; while (x < ref / 1.4) x *= 2; } return x; };
  left.sort((a, b) => a.bpm - b.bpm);
  if (dir < 0) left.reverse();
  const out = [];
  let cur = start;
  if (!cur && left.length) { cur = left.shift(); out.push(cur); }
  while (left.length) {
    const ref = cur?.bpm || left[0].bpm;
    // Prochains candidats : les plus proches en tempo, dans le sens de la phase
    const cands = left.map((t, i) => ({ t, i, b: fold(t.bpm, ref) }))
      .map((c) => ({ ...c, gap: Math.abs(c.b / ref - 1), back: dir * (c.b - ref) < -ref * 0.02 }))
      .sort((a, b) => (a.back - b.back) || (a.gap - b.gap)).slice(0, 5);
    let best = cands[0], bv = -1e9;
    for (const c of cands) {
      const v = (cur ? keyCompat(cur, c.t) * 2.2 : 0) - c.gap * 25 - (c.back ? 2 : 0) + (c.t.pref || 0) * 0.05 - (cur && artistOf(cur) === artistOf(c.t) ? 1 : 0);
      if (v > bv) { bv = v; best = c; }
    }
    if (strict && cur && best.gap > 0.12) break;
    left.splice(best.i, 1); out.push(best.t); cur = best.t;
  }
  if (strict) return out;
  // Réparation : un titre qui fait reculer le tempo est réinséré là où il dérange le moins
  const cost = (a, b) => (a && b ? tempoGap(a, b) * 25 + (dir * (b.bpm - a.bpm) < -a.bpm * 0.02 ? 2 : 0) - keyCompat(a, b) * 2.2 : 0);
  for (let pass = 0; pass < 2; pass++) for (let i = 1; i < out.length; i++) {
    if (dir * (out[i].bpm - out[i - 1].bpm) >= -out[i - 1].bpm * 0.03 && tempoGap(out[i - 1], out[i]) < 0.08) continue;
    const [t] = out.splice(i, 1);
    let bj = i, bc = Infinity;
    for (let j = 0; j <= out.length; j++) { const c = cost(out[j - 1], t) + cost(t, out[j]) - cost(out[j - 1], out[j]); if (c < bc) { bc = c; bj = j; } }
    out.splice(bj, 0, t);
  }
  return [...out, ...noBpm];
}
function family(g = '') {
  g = g.toLowerCase();
  if (/dance|électro|electro|house|techno|edm/.test(g)) return 'électro';
  if (/rap|hip|trap|drill/.test(g)) return 'rap';
  if (/r&b|soul|funk|disco/.test(g)) return 'groove';
  if (/rock|metal|alternati|indie/.test(g)) return 'rock';
  if (/jazz|classi|blues|ambient/.test(g)) return 'calme';
  if (/reggae|latin|afro|dancehall|reggaeton|brési|kompa/.test(g)) return 'latin';
  if (/pop|variét|chanson|french/.test(g)) return 'pop';
  return g ? 'autre' : '';
}
function tempoRatio(a, b) {
  if (!a.bpm || !b.bpm) return 1;
  const target = a.bpm * (a.rate || 1);
  let r = target / b.bpm;
  for (const m of [2, 0.5]) { const r2 = (target * m) / b.bpm; if (Math.abs(r2 - 1) < Math.abs(r - 1)) r = r2; }
  return r;
}
// Choix automatique du style selon l'écart de tempo, les genres et ce que tu as aimé.
function autoStyle(a, b) {
  const fa = family(a.genre) || 'autre', fb = family(b.genre) || 'autre';
  const diff = Math.abs(tempoRatio(a, b) - 1);
  const p = { fondu: 1, filtre: 1, basses: 1, echo: 0.9, coupe: 0.5, frein: 0.35 };
  if (diff < 0.04) { p.basses += 1.2; p.filtre += 0.6; }
  else if (diff < 0.08) { p.filtre += 0.8; p.fondu += 0.5; }
  else { p.echo += 1.2; p.coupe += 0.8; p.frein += 0.6; p.basses -= 0.9; }
  if (fa === 'électro' && fb === 'électro') { p.basses += 0.8; p.filtre += 0.4; }
  if (fa === 'rap' || fb === 'rap') { p.coupe += 0.6; p.echo += 0.4; }
  if (fa !== fb) { p.echo += 0.4; p.filtre += 0.3; }
  if (fa === 'calme' || fb === 'calme') { p.fondu += 1; p.frein -= 1; p.coupe -= 0.5; }
  const learn = store.get('learn', {}), k = fa + '>' + fb;
  let bestS = 'fondu', bv = -1e9;
  for (const s in p) { const v = p[s] + (learn[k]?.[s] || 0) * 0.6 + (learn['*']?.[s] || 0) * 0.25; if (v > bv) { bv = v; bestS = s; } }
  return bestS;
}

/* Une platine = une source + filtre + égaliseur des basses + volume. La position est suivie même quand le tempo varie. */
function makeDeck(t, when, offset, rate) {
  const src = ctx.createBufferSource();
  src.buffer = t.buffer;
  src.playbackRate.value = rate;
  const filter = ctx.createBiquadFilter(); filter.type = 'allpass';
  const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 180; low.gain.value = 0;
  const gain = ctx.createGain(); gain.gain.value = 0;
  src.connect(filter); filter.connect(low); low.connect(gain); gain.connect(master);
  src.start(when, Math.max(0, offset));
  return { track: t, src, filter, low, gain, extra: [], seg: { t0: when, p0: offset, r0: rate, r1: rate, t1: when } };
}
function rateAt(d, t) { const s = d.seg; if (t >= s.t1) return s.r1; if (t <= s.t0) return s.r0; return s.r0 + ((s.r1 - s.r0) * (t - s.t0)) / (s.t1 - s.t0); }
function deckPos(d, t = ctx.currentTime) {
  const s = d.seg;
  if (t <= s.t0) return s.p0;
  const T = s.t1 - s.t0;
  if (T <= 0 || t >= s.t1) return s.p0 + (T > 0 ? ((s.r0 + s.r1) / 2) * T : 0) + s.r1 * (t - Math.max(s.t1, s.t0));
  const u = t - s.t0;
  return s.p0 + s.r0 * u + ((s.r1 - s.r0) * u * u) / (2 * T);
}
function timeAtPos(d, p) {
  const s = d.seg, pe = deckPos(d, s.t1);
  if (p >= pe) return s.t1 + (p - pe) / s.r1;
  let lo = s.t0, hi = s.t1;
  for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (deckPos(d, m) < p) lo = m; else hi = m; }
  return lo;
}
function rampRate(d, r1, dur) {
  const t0 = ctx.currentTime, p0 = deckPos(d, t0), r0 = rateAt(d, t0);
  d.seg = { t0, p0, r0, r1, t1: t0 + dur };
  const pr = d.src.playbackRate;
  pr.cancelScheduledValues(t0); pr.setValueAtTime(r0, t0); pr.linearRampToValueAtTime(r1, t0 + dur);
}
function stopDeck(d) {
  if (!d) return;
  try { d.src.stop(); } catch {}
  setTimeout(() => { for (const n of [d.src, d.filter, d.low, d.gain, ...d.extra]) try { n.disconnect(); } catch {} }, 300);
}
function fade(p, t, dur, dir) {
  const N = 48, c = new Float32Array(N);
  for (let i = 0; i < N; i++) { const x = i / (N - 1); c[i] = dir > 0 ? Math.sin((x * Math.PI) / 2) : Math.cos((x * Math.PI) / 2); }
  p.cancelScheduledValues(t);
  p.setValueCurveAtTime(c, t, Math.max(0.03, dur));
}

// Les six styles de transition, programmés à l'échantillon près.
function automate(style, A, B, T, D, bp, bStart) {
  const now = ctx.currentTime, ag = A.gain.gain, bg = B.gain.gain;
  ag.cancelScheduledValues(now); ag.setValueAtTime(ag.value || 1, now);
  switch (style) {
    case 'fondu':
      fade(ag, T, D, -1); fade(bg, bStart, D, 1); break;
    case 'filtre':
      A.filter.frequency.value = 20; A.filter.type = 'highpass';
      A.filter.frequency.setValueAtTime(20, T); A.filter.frequency.exponentialRampToValueAtTime(2400, T + D);
      B.filter.frequency.value = 280; B.filter.type = 'lowpass';
      B.filter.frequency.setValueAtTime(280, T); B.filter.frequency.exponentialRampToValueAtTime(19000, T + D);
      fade(ag, T, D, -1); fade(bg, bStart, D * 0.7, 1); break;
    case 'basses': {
      const h = T + D / 2;
      B.low.gain.setValueAtTime(-30, now); B.low.gain.setValueAtTime(-30, h); B.low.gain.linearRampToValueAtTime(0, h + 0.08);
      A.low.gain.setValueAtTime(0, h); A.low.gain.linearRampToValueAtTime(-30, h + 0.08);
      bg.setValueAtTime(0, bStart); bg.linearRampToValueAtTime(1, h);
      ag.setValueAtTime(1, h); ag.linearRampToValueAtTime(0, T + D);
      break;
    }
    case 'echo': {
      const send = ctx.createGain(), delay = ctx.createDelay(4), fb = ctx.createGain(), wet = ctx.createGain();
      delay.delayTime.value = Math.min(3.5, bp * 0.75); fb.gain.value = 0.5; send.gain.value = 0; wet.gain.value = 0.85;
      A.low.connect(send); send.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(master);
      const cut = T + bp * 2;
      send.gain.setValueAtTime(0, T); send.gain.linearRampToValueAtTime(1, T + 0.05); send.gain.setValueAtTime(1, cut); send.gain.linearRampToValueAtTime(0, cut + 0.05);
      ag.setValueAtTime(1, cut); ag.linearRampToValueAtTime(0, cut + 0.08);
      wet.gain.setValueAtTime(0.85, cut); wet.gain.linearRampToValueAtTime(0, T + D + 2.5);
      fade(bg, cut, Math.max(0.5, T + D - cut), 1);
      A.extra.push(send, delay, fb, wet);
      break;
    }
    case 'coupe':
      ag.setValueAtTime(1, T); ag.linearRampToValueAtTime(0, T + 0.04);
      bg.setValueAtTime(0, bStart); bg.linearRampToValueAtTime(1, bStart + 0.03); break;
    case 'frein': {
      const pr = A.src.playbackRate, r0 = rateAt(A, T);
      pr.cancelScheduledValues(now); pr.setValueAtTime(r0, T); pr.linearRampToValueAtTime(0.05, T + 0.9);
      ag.setValueAtTime(1, T); ag.linearRampToValueAtTime(0, T + 0.9);
      bg.setValueAtTime(0, bStart); bg.linearRampToValueAtTime(1, bStart + 0.05); break;
    }
  }
}

/* ---------------- Spotify (titres entiers via ton compte Premium) ---------------- */
const SP_SCOPES = 'user-read-private user-top-read user-library-read playlist-read-private playlist-read-collaborative user-read-playback-state user-modify-playback-state user-read-currently-playing streaming playlist-modify-private playlist-modify-public user-library-modify';
const SP_REDIRECT = location.origin + '/';
const SP = { me: null, playlists: [], top: [], topArtists: [], saved: [], loaded: false };
const spx = { poll: null, dev: null, devName: '', queued: null, pos: 0, dur: 0, at: 0, playing: false, busy: false, sdk: null, sdkId: null, sdkReady: false, sdkLoading: false };
const spOK = () => !!store.get('spTok', null) && !!store.get('spCid', '');
const engine = () => (settings.engine === 'dj' || !spOK() ? 'dj' : 'sp');
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function spLogin() {
  const cid = (store.get('spCid', '') || '').trim();
  if (!/^[0-9a-f]{32}$/i.test(cid)) { showView('settings'); return toast('Colle d’abord ton Client ID Spotify (32 caractères)'); }
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const chal = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  store.set('pkce', verifier);
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({ client_id: cid, response_type: 'code', redirect_uri: SP_REDIRECT, code_challenge_method: 'S256', code_challenge: chal, scope: SP_SCOPES });
}
function spSave(j) {
  const old = store.get('spTok', null);
  store.set('spTok', { access: j.access_token, refresh: j.refresh_token || old?.refresh, scope: j.scope || old?.scope || '', exp: Date.now() + ((j.expires_in || 3600) - 90) * 1000 });
}
async function spTokenCall(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: store.get('spCid', ''), ...params }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || 'Connexion Spotify refusée');
  return j;
}
async function spHandleRedirect() {
  const p = new URLSearchParams(location.search);
  if (!p.get('code') && !p.get('error')) return false;
  history.replaceState(null, '', '/');
  if (p.get('error')) { toast('Connexion Spotify annulée'); return false; }
  try {
    spSave(await spTokenCall({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: SP_REDIRECT, code_verifier: store.get('pkce', '') }));
    toast('Spotify connecté !');
    return true;
  } catch (e) { toast(e.message); return false; }
}
let spRefreshing = null;
async function spAccess() {
  const t = store.get('spTok', null);
  if (!t) return null;
  if (Date.now() < t.exp) return t.access;
  spRefreshing = spRefreshing || spTokenCall({ grant_type: 'refresh_token', refresh_token: t.refresh }).then(spSave).catch(() => { store.set('spTok', null); toast('Reconnecte Spotify dans Réglages'); }).finally(() => { spRefreshing = null; });
  await spRefreshing;
  return store.get('spTok', null)?.access || null;
}
async function sp(path, { method = 'GET', body } = {}) {
  const a = await spAccess();
  if (!a) throw Object.assign(new Error('Spotify n’est pas connecté'), { status: 401 });
  const r = await fetch('https://api.spotify.com/v1' + path, { method, headers: { Authorization: 'Bearer ' + a, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204 || r.status === 202) return null;
  const txt = await r.text();
  let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
  if (!r.ok) {
    let m = j?.error?.message || 'Spotify ' + r.status;
    if (j?.error?.reason === 'PREMIUM_REQUIRED') m = 'Spotify Premium est nécessaire pour la lecture';
    if (j?.error?.reason === 'NO_ACTIVE_DEVICE') m = 'Ouvre l’appli Spotify sur ton téléphone (lance un son puis mets pause), puis réessaie';
    throw Object.assign(new Error(m), { status: r.status, reason: j?.error?.reason });
  }
  return j;
}
const spImg = (imgs = []) => (imgs[1] || imgs[0] || {}).url || '';
const spTrack = (t) => (t && t.uri && t.type !== 'episode' && t.id ? { id: 'sp:' + t.id, spId: t.id, spUri: t.uri, title: t.name, artist: (t.artists || []).map((a) => a.name).join(', '), artistMain: t.artists?.[0]?.name || '', cover: spImg(t.album?.images), duration: Math.round((t.duration_ms || 0) / 1000), isrc: t.external_ids?.isrc || '' } : null);
const settled = (r) => (r.status === 'fulfilled' ? r.value : null);
async function spLoadLibrary() {
  if (!spOK()) return;
  const [me, pl, ta, tt, sv] = await Promise.allSettled([
    sp('/me'), sp('/me/playlists?limit=50'), sp('/me/top/artists?limit=12&time_range=short_term'),
    sp('/me/top/tracks?limit=50&time_range=short_term'), sp('/me/tracks?limit=50'),
  ]);
  if (me.status === 'rejected' && me.reason?.status === 401) return;
  SP.me = settled(me);
  SP.playlists = (settled(pl)?.items || []).filter((x) => x && x.id);
  SP.topArtists = (settled(ta)?.items || []).filter((x) => x && x.name);
  SP.top = (settled(tt)?.items || []).map(spTrack).filter(Boolean);
  SP.saved = (settled(sv)?.items || []).map((x) => spTrack(x.track || x.item)).filter(Boolean);
  if (!SP.topArtists.length) { // pas encore de top : on prend les artistes de tes titres likés
    const seen = new Set();
    SP.topArtists = [...SP.top, ...SP.saved].map((t) => t.artistMain).filter((n) => n && !seen.has(n) && seen.add(n)).slice(0, 10).map((name) => ({ name, images: [] }));
  }
  SP.loaded = true;
  renderHome(); renderBtSources(); kkRenderSuggest(); renderSpPanel();
}
async function spPaged(first, max, pick) {
  const out = [];
  let url = first;
  while (url && out.length < max) {
    const j = await sp(url.replace('https://api.spotify.com/v1', ''));
    out.push(...(j?.items || []).map(pick).filter(Boolean));
    url = j?.next;
  }
  return out.slice(0, max);
}
const spLiked = () => spPaged('/me/tracks?limit=50', 250, (x) => spTrack(x.track || x.item));
async function spPlaylistTracks(id) {
  try { return await spPaged(`/playlists/${id}/items?limit=100`, 400, (x) => spTrack(x.item || x.track)); }
  catch (e) {
    if (e.status === 403 || e.status === 404) throw new Error('Spotify ne donne pas accès au contenu de cette playlist (souvent : playlists éditoriales Spotify). Tes propres playlists marchent.');
    throw e;
  }
}
const tasteTracks = () => [...likes, ...SP.top, ...SP.saved].filter(allowed);

// Correspondances entre catalogues : Deezer sert à l’analyse (tempo, genre) et aux extraits, Spotify à la lecture complète.
const dzCache = new Map(), spCache = new Map();
const cleanQ0 = (x = '') => x.replace(/\s*[\(\[].*?[\)\]]/g, '').replace(/\s+-\s+.*$/, '').replace(/["']/g, '').trim();
const cleanQ = cleanQ0;
// Tes goûts : « J'aime » (gardé ici et ajouté à tes titres likés Spotify) et « J'aime pas » (le son ne repasse plus jamais).
const tkey = (t) => cleanQ(t.artistMain || t.artist || '').toLowerCase() + '|' + cleanQ(t.title || '').toLowerCase();
const bans = new Set(store.get('bans', []));
const likes = store.get('likes', []);
const allowed = (t) => !!t && !bans.has(tkey(t));
const isLiked = (t) => !!t && likes.some((x) => tkey(x) === tkey(t));
const artistOf = (t) => (t.artistMain || t.artist || '').toLowerCase();
function artistScore(t) { // + si tu as liké cet artiste, − si tu as rejeté plusieurs de ses titres
  const a = artistOf(t); if (!a) return 0;
  let s = likes.some((x) => artistOf(x) === a) ? 0.8 : 0;
  if (SP.topArtists.some((x) => x.name.toLowerCase() === a)) s += 0.5;
  for (const k of bans) if (k.startsWith(cleanQ(a) + '|')) s -= 0.7;
  return s;
}
async function likeTrack(t) {
  if (!t) return;
  if (isLiked(t)) { likes.splice(likes.findIndex((x) => tkey(x) === tkey(t)), 1); store.set('likes', likes); toast('Retiré de tes coups de cœur Popmix'); return renderRate(); }
  const { id, title, artist, artistMain, cover, duration, isrc, spUri, spId, dzId, preview, artistId } = t;
  likes.unshift({ id, title, artist, artistMain, cover, duration, isrc, spUri, spId, dzId, preview, artistId });
  if (likes.length > 400) likes.length = 400;
  store.set('likes', likes); renderRate();
  if (spOK() && /user-library-modify/.test(store.get('spTok', null)?.scope || '')) {
    try { await toSpotify(t); if (t.spUri) { await sp('/me/library?uris=' + encodeURIComponent(t.spUri), { method: 'PUT' }); return toast('♥ Ajouté à tes titres likés Spotify'); } } catch {}
  }
  toast(spOK() ? '♥ Noté ! (reconnecte Spotify dans Réglages pour l’ajouter aussi à tes titres likés)' : '♥ Noté : Popmix t’en proposera plus dans ce style');
}
function banTrack(t) {
  if (!t) return;
  bans.add(tkey(t)); store.set('bans', [...bans].slice(-2000));
  const i = likes.findIndex((x) => tkey(x) === tkey(t)); if (i >= 0) { likes.splice(i, 1); store.set('likes', likes); }
  mix.queue = mix.queue.filter(allowed); renderQueue();
  toast(`« ${t.title} » ne repassera plus`);
  if (mix.on && mix.cur && tkey(mix.cur) === tkey(t)) skipNow();
}
function renderRate() { const b = $('#likeBtn'); if (b) { const on = isLiked(mix.cur); b.setAttribute('aria-pressed', on); b.textContent = on ? '♥ Tu aimes' : '♥ J’aime'; } }
async function toDeezer(t) {
  if (t.preview || t.file) return t;
  const q = `${cleanQ(t.artistMain || t.artist)} ${cleanQ(t.title)}`;
  const key = t.isrc || q.toLowerCase();
  let d = dzCache.get(key);
  if (!d) { d = await api('/api/track?' + new URLSearchParams(t.isrc ? { isrc: t.isrc, q } : { q })); dzCache.set(key, d); }
  Object.assign(t, { dzId: d.dzId, preview: d.preview, artistId: d.artistId, genre: t.genre || d.genre, metaDone: true, cover: t.cover || d.cover });
  if (d.bpm) t.dzBpm = d.bpm;
  return t;
}
async function toSpotify(t) {
  if (t.spUri || !spOK()) return t;
  const key = (t.artist + '|' + t.title).toLowerCase();
  if (!spCache.has(key)) {
    let it = null;
    if (t.isrc) it = (await sp('/search?type=track&limit=1&q=' + encodeURIComponent('isrc:' + t.isrc)).catch(() => null))?.tracks?.items?.[0] || null;
    if (!it) for (const q of [`track:${cleanQ(t.title)} artist:${cleanQ(t.artistMain || t.artist)}`, `${cleanQ(t.artistMain || t.artist)} ${cleanQ(t.title)}`]) {
      const j = await sp('/search?type=track&limit=1&q=' + encodeURIComponent(q)).catch(() => null);
      it = j?.tracks?.items?.[0]; if (it) break;
    }
    spCache.set(key, it ? { spUri: it.uri, spId: it.id, isrc: it.external_ids?.isrc || '' } : null);
  }
  const c = spCache.get(key);
  if (c) Object.assign(t, { spUri: c.spUri, spId: c.spId, isrc: t.isrc || c.isrc });
  return t;
}

// Créer une playlist dans le compte Spotify (pour faire passer une liste sur une autre enceinte, en titres entiers).
const spCanWrite = () => /playlist-modify-private/.test(store.get('spTok', null)?.scope || '');
function spLoginThen(resume) { store.set('resume', resume); spLogin(); }
async function mapLimit(list, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; await fn(list[k], k); } })); }
async function spMakePlaylist(name, desc, tracks, onStep) {
  if (!spOK()) throw new Error('Connecte d’abord Spotify dans Réglages');
  if (!spCanWrite()) throw Object.assign(new Error('Spotify doit autoriser Popmix à créer des playlists'), { scope: true });
  let done = 0;
  await mapLimit(tracks, 3, async (t) => { await toSpotify(t).catch(() => {}); onStep?.(++done, tracks.length); });
  const uris = tracks.map((t) => t.spUri).filter(Boolean);
  if (!uris.length) throw new Error('Aucun de ces titres n’a été trouvé sur Spotify');
  const pl = await sp('/me/playlists', { method: 'POST', body: { name, description: desc, public: false } });
  for (let i = 0; i < uris.length; i += 100) await sp(`/playlists/${pl.id}/items`, { method: 'POST', body: { uris: uris.slice(i, i + 100) } });
  return { url: pl.external_urls?.spotify || 'https://open.spotify.com/playlist/' + pl.id, missing: tracks.length - uris.length, count: uris.length };
}
// Bouton « Créer la playlist Spotify » commun à la soirée et au blind test
async function spPlaylistButton(btn, name, desc, tracks, resume) {
  if (!spOK()) { toast('Connecte Spotify dans Réglages pour créer la playlist'); return showView('settings'); }
  if (!spCanWrite()) { if (confirm('Spotify doit autoriser Popmix à créer des playlists dans ton compte. Te reconnecter maintenant ? (ta liste est gardée)')) spLoginThen(resume); return; }
  const label = btn.textContent; btn.disabled = true;
  try {
    const r = await spMakePlaylist(name, desc, tracks, (d, n) => (btn.textContent = `Recherche sur Spotify… ${d}/${n}`));
    btn.outerHTML = `<a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">Ouvrir dans Spotify</a>`;
    toast(`Playlist « ${name} » créée : ${r.count} titres` + (r.missing ? ` (${r.missing} introuvables sur Spotify)` : ''));
  } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = label; }
}
const fmtTime = (m) => { m = ((Math.round(m) % 1440) + 1440) % 1440; return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
async function shareOrCopy(title, text) {
  if (navigator.share) { try { await navigator.share({ title, text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Liste copiée'); } catch { toast('Copie impossible sur ce navigateur'); }
}

// Lecteur Spotify : Popmix garde la file et l’ordre, et n’envoie à Spotify que le titre suivant, juste avant la fin du titre en cours.
function spLoadSdk() {
  if (!spOK() || spx.sdkLoading || /iPhone|iPad|iPod/.test(navigator.userAgent)) return;
  spx.sdkLoading = true;
  window.onSpotifyWebPlaybackSDKReady = () => {
    const pl = new window.Spotify.Player({ name: 'Popmix', getOAuthToken: (cb) => spAccess().then((a) => a && cb(a)), volume: 0.9 });
    pl.addListener('ready', ({ device_id }) => { spx.sdkId = device_id; spx.sdkReady = true; });
    pl.addListener('not_ready', () => { spx.sdkReady = false; });
    pl.addListener('account_error', () => toast('Spotify Premium est nécessaire pour la lecture'));
    pl.connect(); spx.sdk = pl;
  };
  const sc = document.createElement('script'); sc.src = 'https://sdk.scdn.co/spotify-player.js'; sc.async = true; document.head.appendChild(sc);
}
async function spDevice() {
  const d = (await sp('/me/player/devices'))?.devices || [];
  const pick = d.find((x) => x.is_active) || (spx.sdkReady && d.find((x) => x.id === spx.sdkId)) || d.find((x) => x.type === 'Smartphone') || d.find((x) => x.type === 'Computer') || d[0];
  if (!pick) throw Object.assign(new Error('Ouvre l’appli Spotify sur ton téléphone (lance un son puis mets pause), puis réessaie'), { code: 'device' });
  spx.dev = pick.id; spx.devName = pick.name;
  return pick.id;
}
async function spPlayNow(t) {
  await toSpotify(t);
  if (!t.spUri) throw Object.assign(new Error(`« ${t.title} » est introuvable sur Spotify, je passe`), { code: 'missing' });
  const dev = await spDevice();
  await sp('/me/player/play?device_id=' + encodeURIComponent(dev), { method: 'PUT', body: { uris: [t.spUri] } });
  mix.on = true; mix.eng = 'sp'; mix.paused = false;
  Object.assign(spx, { playing: true, pos: 0, dur: t.duration || 0, at: performance.now() });
  setCurSp(t);
  if (!spx.poll) spx.poll = setInterval(spTick, 2500);
  setTimeout(spTick, 1200);
}
async function spStart() {
  mix.eng = 'sp'; showLive();
  while (mix.queue.length) {
    const t = mix.queue.shift();
    try { await spPlayNow(t); return; }
    catch (e) {
      toast(e.message);
      if (e.code !== 'missing') { mix.queue.unshift(t); mix.on = false; renderMix(); return; }
    }
  }
  renderMix();
}
function setCurSp(t) {
  mix.deck = null; mix.cur = t; mix.history.push(t);
  if (mix.history.length > 200) mix.history.shift();
  refill(); prefetch(); renderMix();
}
async function spQueueNext() {
  while (mix.queue.length) {
    const t = mix.queue[0];
    await toSpotify(t).catch(() => {});
    if (t.spUri) {
      await sp('/me/player/queue?uri=' + encodeURIComponent(t.spUri) + (spx.dev ? '&device_id=' + encodeURIComponent(spx.dev) : ''), { method: 'POST' });
      spx.queued = t; renderQueue(); return;
    }
    mix.queue.shift();
  }
}
async function spTick() {
  if (!mix.on || mix.eng !== 'sp' || spx.busy) return;
  spx.busy = true;
  try {
    const s = await sp('/me/player');
    if (!s || !s.item) { spx.playing = false; mix.paused = true; renderControls(); return; }
    Object.assign(spx, { playing: s.is_playing, pos: (s.progress_ms || 0) / 1000, dur: (s.item.duration_ms || 0) / 1000, at: performance.now() });
    if (s.device?.id) { spx.dev = s.device.id; spx.devName = s.device.name; }
    mix.paused = !s.is_playing;
    if (mix.cur?.spUri !== s.item.uri) {
      const q = spx.queued;
      if (q && q.spUri === s.item.uri) { spx.queued = null; mix.queue = mix.queue.filter((x) => x !== q); setCurSp(q); }
      else { const t = spTrack(s.item); if (t) setCurSp(t); }
    }
    if (!spx.queued && mix.queue.length && spx.dur - spx.pos < 30) await spQueueNext();
    renderControls(); renderEngine();
  } catch (e) { if (e.status === 401) toast(e.message); }
  finally { spx.busy = false; }
}
async function spSkip() {
  try {
    if (!spx.queued) await spQueueNext();
    if (!spx.queued) return toast('Plus rien en file : pop up un son');
    await sp('/me/player/next' + (spx.dev ? '?device_id=' + encodeURIComponent(spx.dev) : ''), { method: 'POST' });
    setTimeout(spTick, 800);
  } catch (e) { toast(e.message); }
}
async function spTogglePause() {
  try {
    await sp(mix.paused ? '/me/player/play' : '/me/player/pause', { method: 'PUT' });
    mix.paused = !mix.paused; spx.playing = !mix.paused; spx.at = performance.now();
    renderControls();
  } catch (e) { toast(e.message); }
}
function spStop() {
  sp('/me/player/pause', { method: 'PUT' }).catch(() => {});
  clearInterval(spx.poll); spx.poll = null; spx.queued = null;
  if (mix.cur && !mix.queue.includes(mix.cur)) mix.queue.unshift(mix.cur);
  mix.history = mix.history.filter((x) => x !== mix.cur);
  mix.on = false; mix.cur = null; mix.paused = false;
  renderMix();
}

/* ---------------- Mix ---------------- */
const mix = { pitch: 1, fx: { filt: 0, bass: 0 }, eng: 'dj', cur: null, deck: null, queue: [], history: [], on: false, paused: false, trans: null, tick: null, refilling: false, seed: null };

async function meta(t) {
  if (!t.dzId || t.metaDone) return t;
  t.metaDone = true;
  try {
    const j = await api('/api/track?id=' + t.dzId);
    t.genre = j.genre || t.genre || '';
    if (j.bpm) { t.dzBpm = j.bpm; if (!t.analyzed) t.bpm = j.bpm; }
    if (j.preview) t.preview = j.preview;
  } catch {}
  return t;
}
function prefetch() {
  if (engine() === 'sp' && (mix.eng === 'sp' || !mix.on)) { mix.queue.slice(0, 3).forEach((t) => toSpotify(t).catch(() => {})); return; }
  // On analyse d'avance les 8 prochains titres : Popmix peut ainsi choisir celui dont le tempo colle le mieux.
  for (const t of mix.queue.slice(0, 8)) toDeezer(t).then(() => meta(t)).then(() => loadBuffer(t)).then(renderQueue).catch(() => {});
}
// Écart de tempo entre deux titres (en tenant compte du double / de la moitié : 70 et 140 BPM vont ensemble).
function tempoGap(a, b, rA = 1) { return a.bpm && b.bpm ? Math.abs(tempoRatio({ bpm: a.bpm, rate: rA }, b) - 1) : 1; }
// Juste avant une transition : parmi les prochains titres déjà analysés, on fait passer en premier celui
// dont le tempo est le plus proche du titre en cours. Un son que tu as choisi toi-même (pop up) garde sa place.
function pickNextByTempo(d) {
  const q = mix.queue, cur = d.track;
  if (!q.length || q[0].user || !cur.bpm) return;
  const r = rateAt(d, ctx.currentTime);
  let bi = -1, bg = Infinity;
  for (let i = 0; i < Math.min(8, q.length); i++) {
    const t = q[i];
    if (t.user) break; // on ne passe jamais devant un son choisi par toi
    if (!t.buffer || !t.bpm) continue;
    const g = tempoGap(cur, t, r) - fit(cur, t) * 0.02 + i * 0.004; // tempo d'abord, puis ce qui va le mieux ensemble ; à égalité, l'ordre prévu
    if (g < bg) { bg = g; bi = i; }
  }
  if (bi > 0) { const [t] = q.splice(bi, 1); q.unshift(t); renderQueue(); }
}
async function nextLoadable() {
  while (mix.queue.length) {
    const t = mix.queue[0];
    try { await toDeezer(t); await meta(t); await loadBuffer(t); return t; }
    catch { mix.queue.shift(); toast(`« ${t.title} » est indisponible, je passe au suivant`); renderQueue(); }
  }
  return null;
}
async function startMix() {
  ensureCtx();
  if (mix.on) return;
  if (engine() === 'sp') return spStart();
  mix.on = true; mix.paused = false; mix.eng = 'dj';
  showLive();
  const t = await nextLoadable();
  if (!t) { mix.on = false; renderMix(); return; }
  mix.queue.shift();
  const when = ctx.currentTime + 0.08;
  const d = makeDeck(t, when, t.beatOffset || 0, mix.pitch);
  d.gain.gain.setValueAtTime(0, when); d.gain.gain.linearRampToValueAtTime(1, when + 0.4);
  setCurrent(d);
  if (!mix.tick) mix.tick = setInterval(tick, 100);
  drawViz();
}
function hardStart(t) {
  stopDeck(mix.deck);
  const when = ctx.currentTime + 0.05;
  const d = makeDeck(t, when, t.beatOffset || 0, mix.pitch);
  d.gain.gain.setValueAtTime(0, when); d.gain.gain.linearRampToValueAtTime(1, when + 0.05);
  setCurrent(d);
}
function setCurrent(d) {
  mix.deck = d; mix.cur = d.track;
  if (mix.fx.filt || mix.fx.bass) { mix.fx = { filt: 0, bass: 0 }; syncDjInputs(); }
  mix.history.push(d.track);
  if (mix.history.length > 200) mix.history.shift();
  refill(); prefetch(); renderMix();
}
function snapBar(t, pos) {
  if (!t.bpm) return pos;
  const bar = (60 / t.bpm) * 4, k = Math.floor((pos - t.beatOffset) / bar), p = t.beatOffset + k * bar;
  return p > t.beatOffset + bar ? p : pos;
}
function tick() {
  if (!mix.on || !mix.deck || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  updateBar();
  const tr = mix.trans;
  if (tr) {
    if (!tr.switched && now >= tr.switchAt) { tr.switched = true; setCurrent(tr.B); }
    if (now >= tr.endAt) {
      stopDeck(tr.A); mix.trans = null;
      // Retour en douceur au tempo d'origine, seulement s'il a le temps de finir avant la transition suivante
      if (tr.rate !== mix.pitch && mix.deck === tr.B) {
        const room = (tr.B.track.buffer.duration - deckPos(tr.B)) / rateAt(tr.B, now) - settings.duration - 4;
        if (room > 10) rampRate(tr.B, mix.pitch, Math.min(12, room - 4));
      }
      $('#transLive').hidden = true;
      askFeedback(tr); renderQueue();
    }
    return;
  }
  const d = mix.deck, t = d.track, L = t.buffer.duration, next = mix.queue[0];
  const r = rateAt(d, now);
  // Deux titres qui vont vraiment ensemble (même tonalité ou voisine, tempo proche, même ambiance) : long mélange façon mashup
  const mash = !!(next && t.bpm && next.bpm && keyCompat(t, next) >= 0.85 && tempoGap(t, next) <= 0.06 && moodGap(t, next) < 0.35);
  const D = mash ? Math.min(16, L * 0.35, Math.max(settings.duration, (60 / t.bpm) * 32)) : settings.duration;
  let startPos = L - (t.file ? 4 : 0.6) - D * r;
  if (settings.onBeat) startPos = snapBar(t, startPos);
  const T = timeAtPos(d, startPos);
  if (!d.picked && T - now < 6) { d.picked = true; pickNextByTempo(d); return; }
  if (next && next.buffer && T - now < 1.6) {
    const Ts = Math.max(T, now + 0.15), remain = (L - deckPos(d, Ts)) / r - 0.2;
    return doTransition(next, Ts, Math.max(0.5, Math.min(D, remain)));
  }
  if (deckPos(d, now) >= L - 0.05 && !d.ending) {
    d.ending = true;
    if (next) nextLoadable().then((n) => { if (n && !mix.trans && mix.deck === d) { mix.queue.shift(); hardStart(n); } });
    else { stopDeck(d); mix.on = false; mix.deck = null; mix.cur = null; renderMix(); toast('La file est vide : pop up un son pour relancer'); }
  }
}
// Calage réel des beats : on compare les attaques des deux extraits sur la zone de mélange
// et on choisit le point de départ et la vitesse exacte du suivant qui les superposent le mieux.
function envAt(t, p) { const e = t.env; if (!e) return 0; const x = p * t.envRate, i = Math.floor(x); if (i < 0 || i + 1 >= e.length) return 0; const f = x - i; return e[i] * (1 - f) + e[i + 1] * f; }
function alignB(A, B, pA, rA, rr, W) {
  const beatB = 60 / B.bpm, step = 1 / 200, N = Math.floor(W / step);
  const ea = new Float32Array(N);
  let sa = 0;
  for (let k = 0; k < N; k++) { ea[k] = envAt(A, pA + k * step * rA); sa += ea[k]; }
  if (sa <= 0) return null;
  let best = -1, bo = B.beatOffset || 0, br = rr, second = -1;
  const o0 = Math.max(0, (B.beatOffset || 0) - beatB / 2);
  for (let dr = -10; dr <= 10; dr++) {
    const r = rr * (1 + dr / 1000);
    for (let o = o0; o < o0 + beatB; o += 0.0025) {
      let s = 0;
      for (let k = 0; k < N; k++) s += ea[k] * envAt(B, o + k * step * r);
      if (s > best) { second = best; best = s; bo = o; br = r; }
    }
  }
  return { off: bo, rate: br, score: best };
}
function doTransition(next, T, forcedD) {
  const A = mix.deck, cur = A.track, rA = rateAt(A, T);
  mix.queue.shift();
  let rate = mix.pitch, synced = false, startOff = next.beatOffset || 0;
  const sure = (cur.bpmConf ?? 1) >= 0.25 && (next.bpmConf ?? 1) >= 0.25;
  if (settings.tempoSync && cur.bpm && next.bpm && sure) {
    const rr = tempoRatio({ bpm: cur.bpm, rate: rA }, next);
    if (Math.abs(rr - 1) <= Math.max(settings.maxShift, 12) / 100) {
      const W = Math.min(forcedD ?? settings.duration, 8, (cur.buffer.duration - deckPos(A, T)) / rA - 0.2);
      const al = W > 1 && cur.env && next.env ? alignB(cur, next, deckPos(A, T), rA, rr, W) : null;
      rate = al ? al.rate : rr; startOff = al ? al.off : startOff; synced = true;
    }
  }
  // Tempos impossibles à caler : pas de long mélange qui « boite », un enchaînement court sur le temps
  let style = settings.style === 'auto' ? autoStyle({ ...cur, rate: rA }, next) : settings.style;
  if (!synced && ['fondu', 'filtre', 'basses'].includes(style)) style = settings.style === 'auto' ? 'echo' : style;
  let D = forcedD ?? settings.duration;
  const bp = cur.bpm ? 60 / (cur.bpm * rA) : 0.5;
  if (!synced) D = style === 'echo' ? Math.min(D, bp * 2 + 1.5) : ['fondu', 'filtre', 'basses'].includes(style) ? Math.min(D, 1.5) : D;
  const mash = synced && keyCompat(cur, next) >= 0.85 && moodGap(cur, next) < 0.35;
  if (synced) D = Math.min(D, bp * (mash ? 32 : 16), mash ? cur.buffer.duration * 0.35 : 99); // 4 mesures (8 en mashup, sans dépasser un tiers de l'extrait)
  if (mash && settings.style === 'auto' && D > 6) style = 'basses';
  let bStart = T;
  if (style === 'frein') bStart = T + 0.9;
  if (style === 'coupe') D = 0.15;
  if (style === 'echo') D = Math.max(D, bp * 2 + 1);
  if (style === 'frein') D = 1;
  const B = makeDeck(next, bStart, startOff, rate);
  automate(style, A, B, T, D, bp, bStart);
  mix.trans = { A, B, style, from: cur, to: next, D, rate, synced, switchAt: T + Math.min(D / 2, 1), endAt: T + D + (style === 'echo' ? 3 : 0.25) };
  const tl = $('#transLive');
  tl.hidden = false;
  tl.textContent = `Transition « ${STYLES[style]} » · ${style === 'coupe' ? 'sur le temps' : Math.round(D) + ' s'}${synced ? ` · beats calés à ${Math.round(next.bpm * rate)} BPM` : ' · tempos trop différents, enchaînement court'}${mash ? ' · mashup (tonalités et ambiances accordées)' : ''}`;
  renderQueue();
}
async function skipNow() {
  if (mix.on && mix.eng === 'sp') return spSkip();
  if (!mix.on || mix.trans || !mix.deck) return;
  const next = await nextLoadable();
  if (!next || mix.trans) return;
  const d = mix.deck, t = d.track, now = ctx.currentTime;
  let T = now + 0.2;
  if (t.bpm && settings.onBeat) {
    const bar = (60 / t.bpm) * 4, pos = deckPos(d, now + 0.35);
    const p = t.beatOffset + Math.ceil((pos - t.beatOffset) / bar) * bar;
    if (p < t.buffer.duration - 1) T = timeAtPos(d, p);
  }
  const remain = (t.buffer.duration - deckPos(d, T)) / rateAt(d, T) - 0.3;
  doTransition(next, T, Math.max(1, Math.min(settings.duration, remain)));
}
function stopMix() {
  if (!mix.on) return;
  if (mix.eng === 'sp') return spStop();
  if (mix.trans) { stopDeck(mix.trans.A); stopDeck(mix.trans.B); mix.queue.unshift(mix.trans.to); mix.trans = null; }
  else if (mix.deck) stopDeck(mix.deck);
  if (mix.cur && !mix.queue.includes(mix.cur)) mix.queue.unshift(mix.cur);
  mix.history = mix.history.filter((x) => x !== mix.cur);
  mix.on = false; mix.deck = null; mix.cur = null;
  if (mix.paused) { mix.paused = false; ctx.resume(); }
  renderMix();
}
function togglePause() {
  if (!mix.on) return mix.queue.length ? startMix() : null;
  if (mix.eng === 'sp') return spTogglePause();
  mix.paused = !mix.paused;
  mix.paused ? ctx.suspend() : ctx.resume();
  renderControls();
}

// Réadaptation : quand un son arrive, on va chercher des titres dans la même veine et on réordonne toute la suite.
function sim(a, b) {
  let s = 0;
  if (a.bpm && b.bpm) s += Math.max(-2, 1 - Math.abs(tempoRatio(a, b) - 1) / 0.06) * 3; else s -= 0.5;
  s += keyCompat(a, b) * 2;
  if (a.genre && b.genre && family(a.genre) === family(b.genre)) s += 1;
  if (a.artistId && a.artistId === b.artistId) s -= 1.2;
  if (a.energy != null && b.energy != null) s -= Math.abs(a.energy - b.energy) * 0.8;
  return s + Math.min(b.rank || 0, 1e6) / 1e6 * 0.3 + artistScore(b);
}
function chainOrder(seed, pool) {
  const out = [], left = [...pool];
  let cur = seed;
  while (left.length) {
    let bi = 0, bv = -1e9;
    left.forEach((x, i) => { const v = sim(cur, x); if (v > bv) { bv = v; bi = i; } });
    cur = left.splice(bi, 1)[0]; out.push(cur);
  }
  return out;
}
async function radioFor(seed) {
  if (!seed.artistId && !seed.file) await toDeezer(seed).catch(() => {});
  const q = seed.artistId ? 'artist=' + seed.artistId : 'name=' + encodeURIComponent(seed.artistMain || seed.artist);
  return (await api('/api/radio?' + q)).tracks;
}
function lockedHead() { return mix.eng === 'sp' && mix.on && spx.queued && mix.queue[0] === spx.queued ? [spx.queued] : []; }
const users0 = () => mix.queue.filter((x) => x.user);
// Garde les titres dont le tempo est proche (±6 %, élargi si besoin), puis les enchaîne harmoniquement.
function pickInTempo(anchor, pool) {
  const seen = new Set(), uniq = pool.filter((t) => { const k = tkey(t); return allowed(t) && !seen.has(k) && seen.add(k); });
  if (!anchor.bpm) return chainOrder(anchor, uniq);
  let lim = 0.06, near = [];
  for (; lim <= 0.12; lim += 0.02) { near = uniq.filter((t) => t.bpm && tempoGap(anchor, t) <= lim); if (near.length >= 8) break; }
  const ordered = [];
  let cur = anchor, left = [...near];
  while (left.length) {
    let bi = 0, bv = -1e9;
    left.forEach((x, i) => { const v = fit(cur, x) - tempoGap(cur, x) * 30 + artistScore(x) * 0.6 - (artistOf(cur) === artistOf(x) ? 1.5 : 0) + (x.rank || 0) / 4e6; if (v > bv) { bv = v; bi = i; } });
    cur = left.splice(bi, 1)[0]; ordered.push(cur);
  }
  return ordered;
}
async function adaptAround(seed) {
  try {
    const anchor = users0().at(-1) || seed;
    await toDeezer(anchor).catch(() => {}); await vibeAll([anchor]);
    const tracks = (await radioFor(seed).catch(() => [])).filter(allowed);
    const known = new Set([...mix.history, ...mix.queue].map(tkey));
    const lb = lbCandidates(anchor, 16).filter((x) => !known.has(tkey(x)));
    const fresh = shuffle(tracks.filter((x) => !known.has(tkey(x)))).slice(0, 14);
    const taste = shuffle(tasteTracks().filter((x) => !known.has(tkey(x)))).slice(0, 10);
    await analyzeAll([anchor, ...lb, ...fresh, ...taste]);
    await vibeAll([...lb, ...fresh, ...taste]);
    const lock = lockedHead();
    const rest0 = mix.queue.filter((x) => !lock.includes(x));
    const users = rest0.filter((x) => x.user), rest = rest0.filter((x) => !x.user);
    const ordered = pickInTempo(anchor, [...lb, ...fresh, ...taste, ...rest]).slice(0, 60);
    mix.queue = [...lock, ...users, ...ordered];
    renderQueue(); prefetch();
    toast(`Suite réadaptée autour de ${seed.artistMain || seed.artist} : ${ordered.length} titres`);
  } catch { toast('Je garde la suite actuelle (suggestions indisponibles)'); }
}
async function refill() {
  if (mix.refilling || mix.queue.length >= 5) return;
  const seed = mix.seed || mix.cur;
  if (!seed || seed.file) return;
  mix.refilling = true;
  try {
    const anchor = mix.queue.at(-1) || mix.cur || seed;
    await toDeezer(anchor).catch(() => {}); await vibeAll([anchor]);
    const tracks = (await radioFor(seed).catch(() => [])).filter(allowed);
    const known = new Set([...mix.history, ...mix.queue].map(tkey));
    const lb = lbCandidates(anchor, 14).filter((x) => !known.has(tkey(x)));
    const fresh = shuffle(tracks.filter((x) => !known.has(tkey(x)))).slice(0, 12);
    const taste = shuffle(tasteTracks().filter((x) => !known.has(tkey(x)))).slice(0, 8);
    await analyzeAll([anchor, ...lb, ...fresh, ...taste]);
    await vibeAll([...lb, ...fresh, ...taste]);
    mix.queue.push(...pickInTempo(anchor, [...lb, ...fresh, ...taste]));
    renderQueue(); prefetch();
  } catch {}
  mix.refilling = false;
}
async function popUp(t, now) {
  ensureCtx();
  closeSheet();
  t = { ...t, user: true };
  mix.queue = mix.queue.filter((x) => x.id !== t.id);
  const lock = lockedHead().length;
  const lastUser = mix.queue.reduce((i, x, k) => (x.user && k >= lock ? k : i), lock - 1);
  mix.queue.splice(now ? lock : lastUser + 1, 0, t);
  mix.seed = t;
  renderQueue();
  toast(`« ${t.title} » arrive ${now ? 'maintenant' : 'juste après'}`);
  adaptAround(t);
  if (engine() === 'sp' && (mix.eng === 'sp' || !mix.on)) {
    if (now || !mix.on) {
      mix.queue = mix.queue.filter((x) => x !== t);
      try { await spPlayNow(t); } catch (e) { toast(e.message); }
    } else prefetch();
    return;
  }
  const ready = toDeezer(t).then(() => meta(t)).then(() => loadBuffer(t)).catch(() => null);
  if (!mix.on) { await ready; startMix(); }
  else if (now) { await ready; if (mix.queue[0] !== t) { mix.queue = [t, ...mix.queue.filter((x) => x !== t)]; } skipNow(); }
}
// Joue une liste (playlist, mix, ambiance) à partir de son premier titre.
async function playList(tracks, label, opts = {}) {
  ensureCtx();
  if (!tracks.length) return toast('Rien à jouer ici');
  stopMix();
  const ok = tracks.length > 1 ? tracks.filter(allowed) : tracks;
  if (!ok.length) return toast('Tous ces titres sont dans tes « J’aime pas »');
  const list = (opts.shuffle ? shuffle(ok) : ok).slice(0, 300).map((x) => ({ ...x, user: false }));
  mix.queue = list; mix.seed = list[0];
  toast(`${label} : ${list.length} titres`);
  renderMix();
  await startMix();
}
// Une source = un classement Deezer (g) ou des playlists thématiques (q).
const fetchSource = (s) => api(s.q ? '/api/chart?q=' + encodeURIComponent(s.q) : '/api/chart?genre=' + (s.g || 0));
async function startVibe(v) {
  try { const { tracks } = await fetchSource(v); playList(tracks, v.label, { shuffle: true }); }
  catch (e) { toast('Impossible de charger cette ambiance : ' + e.message); }
}

/* ---------------- Table DJ : tempo, filtre, basses, écho, style et durée des transitions ---------------- */
function applyFx(d = mix.deck) {
  if (!d || !ctx) return;
  const t = ctx.currentTime, v = mix.fx.filt, f = d.filter;
  if (Math.abs(v) < 3) f.type = 'allpass';
  else if (v < 0) { f.type = 'lowpass'; f.Q.value = 0.9; f.frequency.setTargetAtTime(150 * Math.pow(130, (100 + v) / 100), t, 0.03); }
  else { f.type = 'highpass'; f.Q.value = 0.9; f.frequency.setTargetAtTime(30 * Math.pow(80, v / 100), t, 0.03); }
  d.low.gain.setTargetAtTime(mix.fx.bass, t, 0.03);
}
function djEcho() {
  const d = mix.deck; if (!d || mix.eng !== 'dj') return;
  const t = ctx.currentTime, bpm = d.track.bpm ? d.track.bpm * rateAt(d, t) : 120, bp = 60 / bpm;
  const send = ctx.createGain(), delay = ctx.createDelay(4), fb = ctx.createGain(), wet = ctx.createGain();
  delay.delayTime.value = Math.min(3.5, bp * 0.75); fb.gain.value = 0.45; wet.gain.value = 0.7;
  d.low.connect(send); send.connect(delay); delay.connect(fb); fb.connect(delay); delay.connect(wet); wet.connect(master);
  const off = t + bp * 2;
  send.gain.setValueAtTime(0, t); send.gain.linearRampToValueAtTime(1, t + 0.03); send.gain.setValueAtTime(1, off); send.gain.linearRampToValueAtTime(0, off + 0.05);
  wet.gain.setValueAtTime(0.7, off); wet.gain.linearRampToValueAtTime(0, off + 3);
  setTimeout(() => [send, delay, fb, wet].forEach((n) => { try { n.disconnect(); } catch {} }), (bp * 2 + 3.5) * 1000);
}
function syncDjInputs() {
  if (!$('#djPitch')) return;
  const pv = Math.round((mix.pitch - 1) * 200) / 2;
  $('#djPitch').value = pv; $('#djPitchOut').textContent = (pv > 0 ? '+' : '') + String(pv).replace('.', ',') + ' %';
  $('#djFilt').value = mix.fx.filt; $('#djFiltOut').textContent = Math.abs(mix.fx.filt) < 3 ? 'neutre' : mix.fx.filt < 0 ? 'graves seuls ' + -mix.fx.filt + ' %' : 'aigus seuls ' + mix.fx.filt + ' %';
  $('#djBass').value = mix.fx.bass; $('#djBassOut').textContent = (mix.fx.bass > 0 ? '+' : '') + mix.fx.bass + ' dB';
  $('#djDur').value = settings.duration; $('#djDurOut').textContent = settings.duration + ' s';
  $('#djSync').setAttribute('aria-pressed', settings.tempoSync); $('#djBeat').setAttribute('aria-pressed', settings.onBeat);
  $('#djStyle').innerHTML = [['auto', 'Auto'], ...Object.entries(STYLES)].map(([k, v]) => `<button data-v="${k}" class="${settings.style === k ? 'on' : ''}">${v}</button>`).join('');
}
function renderDjMode() {
  const sp = mix.on ? mix.eng === 'sp' : engine() === 'sp';
  $('#djNote').hidden = !sp; $('#djCtl').classList.toggle('off', sp); $('#transBox').classList.toggle('off', sp);
}
function renderDjLive() {
  if (!$('#djBpm') || document.hidden || $('#view-now').offsetParent === null) return;
  const d = mix.deck, dj = mix.on && mix.eng === 'dj' && d;
  const r = dj ? rateAt(d, ctx.currentTime) : 1;
  const cur = mix.cur, nx = mix.queue[0];
  $('#djBpm').textContent = cur?.bpm ? Math.round(cur.bpm * r) : '–';
  $('#djNextBpm').textContent = nx?.bpm ? Math.round(nx.bpm) : '–';
  let left = '–';
  if (dj && !mix.trans && d.track.buffer) { const sec = Math.max(0, (d.track.buffer.duration - deckPos(d)) / r - settings.duration); left = Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0'); }
  else if (mix.trans) left = 'en cours';
  else if (mix.on && mix.eng === 'sp' && spx.dur) { const sec = Math.max(0, spx.dur - curPos()?.p || 0); left = Math.floor(sec / 60) + ':' + String(Math.floor(sec % 60)).padStart(2, '0'); }
  $('#djLeft').textContent = left;
}
setInterval(renderDjLive, 250);

/* ---------------- Rendu du mix ---------------- */
function chipsFor(t) {
  const c = [];
  if (t.bpm) c.push(`<span class="chip">${Math.round(t.bpm)} BPM${t.analyzed ? '' : ' ?'}</span>`);
  if (t.camelot) c.push(`<span class="chip" title="${esc(t.keyName || '')}">${t.camelot}</span>`);
  const f = family(t.genre);
  if (t.genre) c.push(`<span class="chip vio">${esc(t.genre)}</span>`);
  else if (f) c.push(`<span class="chip vio">${esc(f)}</span>`);
  if (t.file) c.push('<span class="chip acc">titre complet</span>');
  return c.join('');
}
function showLive() { $('#mixEmpty').hidden = true; $('#mixLive').hidden = false; }
const CLEAR = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>');
const BLANK = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#2b2540"/></svg>');
function renderMix() {
  const live = mix.on || mix.queue.length;
  $('#mixEmpty').hidden = !!live; $('#mixLive').hidden = !live;
  const t = mix.cur;
  $('#nowCover').src = t?.cover || BLANK;
  $('#nowTitle').textContent = t ? t.title : 'Prêt à jouer';
  $('#nowArtist').textContent = t ? t.artist : `${mix.queue.length} titre(s) en file`;
  const rate = mix.eng === 'dj' && mix.deck ? rateAt(mix.deck, ctx.currentTime) : 1;
  $('#nowChips').innerHTML = t ? chipsFor(t) + (rate !== 1 && t.bpm ? `<span class="chip acc">joué à ${Math.round(t.bpm * rate)} BPM</span>` : '') + (mix.eng === 'sp' ? '<span class="chip acc">titre entier</span>' : '') : '';
  $('.deck').classList.toggle('sp', mix.eng === 'sp');
  renderControls(); renderQueue(); renderEngine(); renderRate(); renderDjMode();
}
function renderControls() {
  const playing = mix.on && !mix.paused;
  $('#playBtn').innerHTML = playing ? ICON.pause : ICON.play;
  $('#playBtn').setAttribute('aria-label', playing ? 'Pause' : 'Lecture');
  $('#nowState').textContent = mix.cur ? (mix.paused ? 'En pause' : mix.eng === 'sp' ? 'Sur Spotify' + (spx.devName ? ' · ' + spx.devName : '') : 'En cours') : 'À l’arrêt';
  const m = $('#mini'), t = mix.cur;
  m.hidden = !t;
  if (t) {
    $('#miniCover').src = t.cover || BLANK; $('#miniTitle').textContent = t.title; $('#miniArtist').textContent = t.artist;
    $('#miniPlay').innerHTML = playing ? ICON.pause : ICON.play;
  }
}
function renderEngine() {
  const ok = spOK();
  document.querySelectorAll('#engineSeg button').forEach((b) => { b.classList.toggle('on', b.dataset.v === engine()); if (b.dataset.v === 'sp') b.disabled = !ok; });
  $('#engineNote').textContent = engine() === 'sp'
    ? 'Titres entiers joués par Spotify' + (spx.devName ? ` (sur « ${spx.devName} »)` : '') + '. Popmix choisit l’ordre ; le fondu entre deux titres se règle dans Spotify › Réglages › Lecture.'
    : ok ? 'Popmix mixe lui-même des extraits de 30 s : tempo calé, transitions au choix.' : 'Des extraits de 30 s, mixés par Popmix : tempo calé, transitions au choix.';
}
function renderQueue() {
  const q = mix.queue, ol = $('#queue');
  const n = q[0], lock = lockedHead();
  if (n && mix.cur && mix.eng === 'dj') {
    const ready = n.analyzed && mix.cur.analyzed;
    $('#nextTrans').textContent = ready ? `Prochaine transition : ${STYLES[settings.style === 'auto' ? autoStyle(mix.cur, n) : settings.style]}` : 'Analyse du prochain titre…';
  } else $('#nextTrans').textContent = q.length ? `${q.length} titres` : '';
  ol.innerHTML = q.slice(0, 40).map((t, i) => {
    const locked = lock.includes(t);
    return `
    <li class="qi ${t.user ? 'user' : ''} ${locked ? 'queued' : ''}">
      <img src="${esc(t.cover)}" alt="" loading="lazy">
      <div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}</span><div class="meta">${chipsFor(t)}</div></div>
      <div class="act">${locked ? '' : `
        ${i > lock.length ? `<button data-up="${i}" aria-label="Monter">↑</button>` : ''}
        <button data-rm="${i}" aria-label="Retirer">✕</button>`}
      </div>
    </li>`; }).join('') || '<p class="muted small">Rien en file pour l’instant. Pop up un son !</p>';
}
function curPos() {
  if (!mix.on || !mix.cur) return null;
  if (mix.eng === 'sp') return { p: spx.pos + (spx.playing ? (performance.now() - spx.at) / 1000 : 0), d: spx.dur || mix.cur.duration || 1 };
  const d = mix.deck; return d ? { p: deckPos(d), d: d.track.buffer.duration } : null;
}
function updateBar() {
  const c = curPos(), w = c ? Math.min(100, (c.p / c.d) * 100) + '%' : '0%';
  $('#nowBar').style.width = w; $('#miniBar').style.width = w;
}
(function uiLoop() { requestAnimationFrame(uiLoop); if (!document.hidden) updateBar(); })();
let vizOn = false;
function drawViz() {
  if (vizOn) return;
  vizOn = true;
  const cv = $('#viz'), g = cv.getContext('2d'), data = new Uint8Array(analyser.frequencyBinCount);
  const loop = () => {
    requestAnimationFrame(loop);
    if (document.hidden || cv.offsetParent === null || mix.eng !== 'dj') return;
    const w = (cv.width = cv.clientWidth * devicePixelRatio), h = (cv.height = cv.clientHeight * devicePixelRatio);
    analyser.getByteFrequencyData(data);
    const n = 48, bw = w / n;
    const grad = g.createLinearGradient(0, 0, w, 0); grad.addColorStop(0, '#FFFFFF'); grad.addColorStop(1, '#FFFFFF');
    g.fillStyle = grad;
    for (let i = 0; i < n; i++) { const v = data[Math.floor((i / n) * data.length * 0.8)] / 255; const bh = v * v * h; g.fillRect(i * bw + 1, h - bh, bw - 2, bh); }
  };
  loop();
}

/* ---------------- Retours sur les transitions ---------------- */
let fbT;
function askFeedback(tr) {
  const el = $('#feedback');
  el.hidden = false;
  el.innerHTML = `<p>Comment était le passage « ${STYLES[tr.style]} » de <strong>${esc(tr.from.title)}</strong> à <strong>${esc(tr.to.title)}</strong> ?</p>
    <div class="row"><button class="btn ghost" data-fb="1">Réussi</button><button class="btn ghost" data-fb="-1">Raté</button><button class="link" data-fb="c">Suggérer…</button></div>`;
  el.onclick = (e) => {
    const v = e.target.dataset.fb;
    if (!v) return;
    if (v === 'c') {
      el.innerHTML = `<p>Ton idée pour ce passage :</p><textarea rows="2" id="fbC" placeholder="Plus long, avec un filtre…"></textarea><div class="row" style="margin-top:8px"><button class="btn ghost" data-fb="1">Réussi + envoyer</button><button class="btn ghost" data-fb="-1">Raté + envoyer</button></div>`;
      clearTimeout(fbT); return;
    }
    saveFeedback(tr, +v, $('#fbC')?.value || '');
    el.innerHTML = '<p>Merci, le DJ s’en souviendra.</p>';
    clearTimeout(fbT); fbT = setTimeout(() => (el.hidden = true), 1800);
  };
  clearTimeout(fbT); fbT = setTimeout(() => (el.hidden = true), 25000);
}
function saveFeedback(tr, rating, comment) {
  const list = store.get('feedback', []);
  list.unshift({ date: new Date().toISOString(), style: tr.style, from: `${tr.from.artist} – ${tr.from.title}`, to: `${tr.to.artist} – ${tr.to.title}`,
    genres: `${family(tr.from.genre) || '?'} > ${family(tr.to.genre) || '?'}`, bpm: [tr.from.bpm, tr.to.bpm], duration: Math.round(tr.D * 10) / 10, rating, comment });
  store.set('feedback', list.slice(0, 300));
  const learn = store.get('learn', {}), k = (family(tr.from.genre) || 'autre') + '>' + (family(tr.to.genre) || 'autre');
  for (const key of [k, '*']) { learn[key] = learn[key] || {}; learn[key][tr.style] = Math.max(-3, Math.min(3, (learn[key][tr.style] || 0) + rating * 0.5)); }
  store.set('learn', learn);
  renderFeedback();
}
function renderFeedback() {
  const list = store.get('feedback', []);
  const by = {};
  for (const f of list) { if (!f.style) continue; by[f.style] = by[f.style] || { n: 0, ok: 0 }; by[f.style].n++; if (f.rating > 0) by[f.style].ok++; }
  $('#fbStats').innerHTML = Object.keys(STYLES).map((s) => { const b = by[s]; const pct = b ? Math.round((b.ok / b.n) * 100) : 0;
    return `<div class="stat"><span>${STYLES[s]}</span><div class="bar"><div style="width:${pct}%"></div></div><span class="muted small">${b ? pct + ' % · ' + b.n : '—'}</span></div>`; }).join('');
  $('#fbList').innerHTML = list.slice(0, 20).map((f) => `<li>${f.idea ? `<strong>Idée</strong> · ${esc(f.idea)}` : `<strong>${f.rating > 0 ? 'Réussi' : 'Raté'}</strong> · ${STYLES[f.style]} · ${esc(f.from)} → ${esc(f.to)}${f.comment ? `<br><span class="muted">« ${esc(f.comment)} »</span>` : ''}`}</li>`).join('');
}

/* ---------------- Recherche et pop-up ---------------- */
function resultsHTML(tracks, actions) {
  if (!tracks.length) return '<p class="muted small">Aucun résultat.</p>';
  return tracks.map((t, i) => `<div class="ri"><img src="${esc(t.cover)}" alt="" loading="lazy"><div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}</span></div><div class="act">${actions.map((a) => `<button class="${a.pri ? 'pri' : ''}" data-i="${i}" data-a="${a.id}">${a.label}</button>`).join('')}</div></div>`).join('');
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
let popTracks = [];
function openSheet() { $('#sheet').hidden = false; setTimeout(() => $('#popQuery').focus(), 60); ensureCtx(); }
function closeSheet() { $('#sheet').hidden = true; }
const doPopSearch = debounce(async (q) => {
  if (q.length < 2) return;
  $('#popResults').innerHTML = '<div class="spinner"></div>';
  try {
    popTracks = await searchTracks(q);
    $('#popResults').innerHTML = resultsHTML(popTracks, [{ id: 'now', label: 'Maintenant', pri: true }, { id: 'next', label: 'Ensuite' }]);
  } catch (e) { $('#popResults').innerHTML = `<p class="muted small">${esc(e.message)}</p>`; }
}, 350);

/* ---------------- Imports ---------------- */
async function importPlaylist() {
  const url = $('#plUrl').value.trim();
  if (!url) return toast('Colle d’abord un lien de playlist');
  ensureCtx();
  $('#plImport').disabled = true;
  try {
    const spm = url.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\/([A-Za-z0-9]+)/);
    const { tracks, source } = spm && spOK() ? { tracks: await spPlaylistTracks(spm[1]), source: 'Spotify' } : await api('/api/playlist?url=' + encodeURIComponent(url));
    if (!tracks.length) throw new Error('Playlist vide ou privée');
    $('#plUrl').value = '';
    if (!mix.on) { playList(tracks, 'Playlist ' + source); }
    else {
      const known = new Set(mix.queue.map((x) => x.id));
      mix.queue.push(...tracks.filter((t) => !known.has(t.id)));
      toast(`${tracks.length} titres ajoutés depuis ${source}`);
      renderMix(); prefetch();
    }
  } catch (e) { toast(e.message); }
  $('#plImport').disabled = false;
}
function fileTrack(f, i) {
  const base = f.name.replace(/\.[^.]+$/, '').replace(/^\d+[\s._-]+/, '');
  const [artist, ...rest] = base.split(/\s+-\s+/);
  return { id: 'file' + i + base, title: rest.length ? rest.join(' - ') : base, artist: rest.length ? artist : 'Mon fichier', cover: '', file: f, user: true };
}
async function addFiles(list) {
  ensureCtx();
  const ts = [...list].map((f, i) => fileTrack(f, Date.now() + i));
  mix.queue.push(...ts);
  toast(`${ts.length} fichier(s) ajoutés, analyse du tempo en cours`);
  renderMix();
  if (!mix.on) startMix(); else prefetch();
}

/* ---------------- Blind test (mode animateur : une seule personne pilote) ---------------- */
const SOURCES = [
  { id: 'top', label: 'Top France du moment', g: 0 },
  { id: 'soiree', label: 'Tubes de soirée', q: 'tubes soirée' },
  { id: '80', label: 'Années 80', q: 'hits années 80' },
  { id: '90', label: 'Années 90', q: 'hits années 90' },
  { id: '2000', label: 'Années 2000', q: 'hits années 2000' },
  { id: '2010', label: 'Années 2010', q: 'hits années 2010' },
  { id: 'rapfr', label: 'Rap français', g: 116 },
  { id: 'varfr', label: 'Chanson française culte', q: 'chanson française incontournables' },
  { id: 'dessins', label: 'Génériques de dessins animés', q: 'génériques dessins animés' },
  { id: 'films', label: 'Musiques de films', q: 'musiques de films cultes' },
  { id: 'mix', label: 'Les sons déjà passés ce soir', mix: true },
];
const SP_SOURCES = [
  { id: 'sp-liked', label: 'Mes titres likés (Spotify)', sp: 'liked' },
  { id: 'sp-top', label: 'Mon top du moment (Spotify)', sp: 'top' },
  { id: 'sp-artists', label: 'Mes artistes et artistes proches', sp: 'artists' },
];
function renderBtSources() {
  const sel = $('#btSource'), cur = sel.value;
  const all = spOK() ? [...SP_SOURCES, ...SOURCES] : SOURCES;
  sel.innerHTML = all.map((x) => `<option value="${x.id}">${x.label}</option>`).join('');
  if (all.some((x) => x.id === cur)) sel.value = cur;
}
async function spSourceTracks(kind) {
  if (kind === 'liked') return spLiked();
  if (kind === 'top') return SP.top.length ? SP.top : spLiked();
  const arts = shuffle(SP.topArtists).slice(0, 5);
  const lists = await Promise.allSettled(arts.map((a) => api('/api/radio?name=' + encodeURIComponent(a.name))));
  return lists.flatMap((r) => (r.status === 'fulfilled' ? r.value.tracks.slice(0, 25) : []));
}
const bt = { where: 'here', ext: false, list: [], srcLabel: '', mode: 'titre', total: 10, dur: 15, round: 0, pool: [], used: new Set(), log: [], q: null, src: null, gain: null, timers: [] };
function btStop() {
  bt.timers.forEach(clearTimeout); bt.timers = [];
  if (bt.src) { const s = bt.src, g = bt.gain; try { g.gain.setTargetAtTime(0, ctx.currentTime, 0.08); s.stop(ctx.currentTime + 0.4); } catch {} bt.src = null; }
}
function btPlay(from, dur) {
  btStop();
  const t = bt.q.t, src = ctx.createBufferSource(), g = ctx.createGain();
  src.buffer = t.buffer; src.connect(g); g.connect(master);
  g.gain.setValueAtTime(0, ctx.currentTime); g.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.15);
  src.start(ctx.currentTime + 0.05, from);
  bt.src = src; bt.gain = g;
  if (dur) {
    const end = ctx.currentTime + 0.05 + dur;
    g.gain.setValueAtTime(1, end - 0.4); g.gain.linearRampToValueAtTime(0, end); src.stop(end + 0.05);
    const bar = document.querySelector('.timer div');
    if (bar) { bar.style.animation = 'none'; void bar.offsetWidth; bar.style.animation = ''; bar.style.animationDuration = dur + 's'; }
  }
}
async function btLoadPool(s) {
  if (s.mix) return [...mix.history, ...mix.queue].filter((t, i, a) => (t.preview || t.file) && a.findIndex((x) => x.id === t.id) === i);
  if (s.sp) return spSourceTracks(s.sp);
  return (await fetchSource(s)).tracks;
}
// Liste à faire passer sur une autre enceinte (titres entiers) : des titres connus, variés, un seul par artiste.
async function btBuildList() {
  btStop();
  const s = [...SP_SOURCES, ...SOURCES].find((x) => x.id === $('#btSource').value) || SOURCES[0];
  const g = $('#btGame');
  $('#btSetup').hidden = true; g.hidden = false;
  g.innerHTML = '<div class="spinner"></div><p class="muted" style="text-align:center">Je choisis les musiques…</p>';
  try {
    const pool = dedupe(await btLoadPool(s)); // dedupe retire aussi tes « J'aime pas »
    if (pool.length < 5) throw new Error('Pas assez de musiques dans cette source : choisis-en une autre');
    const ranked = pool.some((t) => t.rank) ? [...pool].sort((a, b) => (b.rank || 0) - (a.rank || 0)).slice(0, Math.max(bt.total * 3, 40)) : pool;
    const seenA = new Set(), list = [];
    for (const t of shuffle(ranked)) { const a = (t.artistMain || t.artist).toLowerCase(); if (seenA.has(a)) continue; seenA.add(a); list.push(t); if (list.length >= bt.total) break; }
    bt.pool = pool; bt.list = list; bt.srcLabel = s.label.replace(/ \(Spotify\)$/, '');
    store.set('btList', { list, label: bt.srcLabel });
    btListScreen();
  } catch (e) { toast(e.message); btQuit(); }
}
function btListScreen() {
  bt.ext = false;
  $('#btSetup').hidden = true; $('#btGame').hidden = false;
  $('#btGame').innerHTML = `<div class="bt-top"><strong>${esc(bt.srcLabel)} · ${bt.list.length} titres</strong><button class="link" id="btQuitBtn">Retour</button></div>
    <p class="muted small">Fais passer ces titres en entier sur ton enceinte, dans cet ordre. Popmix t’aide ensuite à animer : réponse et score.</p>
    <div class="party-actions">
      <button class="btn" id="btHost">Animer la partie</button>
      <button class="btn ghost" id="btSpList">Créer la playlist Spotify</button>
      <button class="btn ghost" id="btCopy">Copier ou partager la liste</button>
      <button class="btn ghost" id="btNewList">Autre liste</button>
    </div>
    <label class="check"><input type="checkbox" id="btShowAns"> Afficher les réponses</label>
    <ol class="bt-list spoil">${bt.list.map((t, i) => `<li><span class="n">${i + 1}</span><img src="${esc(t.cover)}" alt=""><div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}</span></div><button class="add" data-btswap="${i}" aria-label="Remplacer">↻</button></li>`).join('')}</ol>`;
}
function btSwap(i) {
  const used = new Set(bt.list.map((t) => (t.artistMain || t.artist).toLowerCase()));
  const alt = shuffle(bt.pool).find((t) => !used.has((t.artistMain || t.artist).toLowerCase()));
  if (!alt) return toast('Plus de titre de rechange dans cette source');
  bt.list[i] = alt; store.set('btList', { list: bt.list, label: bt.srcLabel });
  const show = $('#btShowAns').checked; btListScreen(); $('#btShowAns').checked = show; $('.bt-list').classList.toggle('spoil', !show);
}
function btHostStart() { bt.ext = true; bt.total = bt.list.length; bt.round = 0; bt.used = new Set(); bt.log = []; btRound(); }
async function btStart() {
  if (bt.where === 'ext') return btBuildList();
  ensureCtx(); stopMix();
  bt.ext = false;
  const s = [...SP_SOURCES, ...SOURCES].find((x) => x.id === $('#btSource').value) || SOURCES[0];
  const g = $('#btGame');
  $('#btSetup').hidden = true; g.hidden = false;
  g.innerHTML = '<div class="spinner"></div><p class="muted" style="text-align:center">Je prépare les musiques…</p>';
  try {
    bt.pool = await btLoadPool(s);
    if (bt.pool.length < 5) throw new Error('Pas assez de musiques dans cette source : choisis-en une autre');
  } catch (e) { toast(e.message); return btQuit(); }
  bt.round = 0; bt.used = new Set(); bt.log = [];
  btRound();
}
function btQuit() { btStop(); $('#btSetup').hidden = false; $('#btGame').hidden = true; }
function btHead() { return `<div class="bt-top"><strong>Manche ${bt.round}/${bt.total}</strong><span class="muted small">${bt.log.filter((x) => x.ok).length} trouvé(s)</span><button class="link" id="btQuitBtn">Arrêter</button></div>`; }
async function btRound() {
  btStop();
  bt.round++;
  if (bt.round > bt.total) return btEnd();
  const ask = bt.mode === 'mixte' ? 'Le titre et l’artiste ?' : bt.mode === 'artiste' ? 'Qui chante ?' : 'Quel est le titre ?';
  const g = $('#btGame');
  if (bt.ext) {
    const t = bt.list[bt.round - 1];
    if (!t) return btEnd();
    bt.q = { t, ask, revealed: false };
    g.innerHTML = btHead() + `<div class="disc"></div><p class="eyebrow" style="text-align:center">Titre n° ${bt.round} sur l’enceinte</p><h2 style="text-align:center">${ask}</h2>
      <p class="muted small" style="text-align:center">Lance le titre n° ${bt.round} sur ton enceinte. Les joueurs répondent à voix haute, toi tu révèles.</p>
      <div class="host"><button class="btn grow" id="btReveal">Révéler la réponse</button></div>`;
    return;
  }
  const cands = bt.pool.filter((x) => !bt.used.has(x.id));
  if (!cands.length) return btEnd();
  const t = cands[Math.floor(Math.random() * cands.length)];
  bt.used.add(t.id);
  bt.q = { t, ask, revealed: false };
  g.innerHTML = btHead() + '<div class="spinner"></div>';
  try { await toDeezer(t); await loadBuffer(t); } catch { bt.round--; return btRound(); }
  bt.q.off = Math.max(0, Math.min(t.file ? 45 : 3, t.buffer.duration - bt.dur - 1));
  g.innerHTML = btHead() + `
    <div class="timer"><div style="animation-duration:${bt.dur}s"></div></div>
    <div class="disc"></div>
    <h2 style="text-align:center">${ask}</h2>
    <p class="muted small" style="text-align:center">Les joueurs répondent à voix haute. Toi, tu pilotes.</p>
    <div class="host">
      <button class="btn ghost grow" id="btReplay">Réécouter</button>
      <button class="btn grow" id="btReveal">Révéler la réponse</button>
    </div>`;
  btPlay(bt.q.off, bt.dur);
}
function btReveal() {
  const q = bt.q; if (!q || q.revealed) return;
  q.revealed = true;
  if (!bt.ext) btPlay(q.off, 0); // on laisse jouer le morceau pendant la révélation
  const t = q.t;
  $('#btGame').innerHTML = btHead() + `
    <div class="reveal"><img src="${esc(t.cover)}" alt=""><h2>${esc(t.title)}</h2><p class="muted">${esc(t.artist)}</p></div>
    <p style="text-align:center" class="muted small">Quelqu’un a trouvé ?</p>
    <div class="host"><button class="btn ghost grow" data-found="0">Personne</button><button class="btn grow" data-found="1">Trouvé</button></div>
    ${bt.ext ? '' : '<button class="link" id="btAddMix" style="display:block;margin:14px auto 0">Ajouter ce son à la soirée</button>'}`;
}
function btScore(ok) {
  bt.log.push({ t: bt.q.t, ok });
  btRound();
}
function btEnd() {
  btStop();
  const n = bt.log.filter((x) => x.ok).length;
  $('#btGame').innerHTML = `<p class="eyebrow" style="text-align:center">Fin de partie</p><div class="podium">${n} / ${bt.log.length} trouvés</div>
    <ul class="bt-recap">${bt.log.map((x) => `<li><span>${x.ok ? '✓' : '✕'}</span><img src="${esc(x.t.cover)}" alt=""><div><strong>${esc(x.t.title)}</strong><span class="muted small">${esc(x.t.artist)}</span></div></li>`).join('')}</ul>
    <div class="host"><button class="btn ghost grow" id="btBack">Changer les règles</button><button class="btn grow" id="btAgain">${bt.ext ? 'Nouvelle liste' : 'Rejouer'}</button></div>`;
}

/* ---------------- Karaoké ---------------- */
const kk = { ext: !!store.get('kkExt', false), queue: [], t: null, src: null, nodes: null, lines: [], plain: '', offset: null, playing: false, startCtx: 0, startPos: 0, pos: 0, vocal: false, raf: 0 };
let kkTracks = [];
const kkSearch = debounce(async (q) => {
  if (q.length < 2) return;
  $('#kkResults').innerHTML = '<div class="spinner"></div>';
  try { kkTracks = (await api('/api/search?q=' + encodeURIComponent(q))).tracks; $('#kkResults').innerHTML = resultsHTML(kkTracks, [{ id: 'sing', label: 'Chanter', pri: true }, { id: 'add', label: '+ File' }]); }
  catch (e) { $('#kkResults').innerHTML = `<p class="muted small">${esc(e.message)}</p>`; }
}, 350);
function kkRenderQueue() {
  const q = kk.queue;
  $('#kkQueue').innerHTML = q.length ? `<h3>File karaoké</h3>` + q.map((t, i) => `<div class="ri"><img src="${esc(t.cover)}" alt=""><div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}</span></div><div class="act">${i === 0 ? '<button class="pri" data-kq="go">Lancer</button>' : ''}<button data-kq="${i}">✕</button></div></div>`).join('') : '';
  const n = q[0];
  $('#kkNextInfo').textContent = n ? `À suivre : ${n.title} (${n.artist})` : 'File vide : ajoute des titres avec « + File »';
  $('#kkNext').disabled = !n;
}
let kkSug = [], kkIdeas = null;
async function kkRenderSuggest() {
  if (kkIdeas == null) { kkIdeas = []; fetchSource({ q: 'karaoké incontournables' }).then((j) => { kkIdeas = shuffle(j.tracks.filter(allowed)).slice(0, 20); kkRenderSuggest(); }).catch(() => {}); }
  const mine = SP.top.slice(0, 8);
  kkSug = [...mine, ...kkIdeas];
  const row = (t, i) => `<div class="ri"><img src="${esc(t.cover)}" alt="" loading="lazy"><div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}</span></div><div class="act"><button class="pri" data-ks="${i}" data-a="sing">Chanter</button><button data-ks="${i}" data-a="add">+ File</button></div></div>`;
  $('#kkSuggest').innerHTML = (mine.length ? '<h3>Tes titres du moment</h3>' + mine.map(row).join('') : '') + (kkIdeas.length ? '<h3>Des classiques à chanter</h3>' + kkIdeas.map((t, i) => row(t, i + mine.length)).join('') : '');
}
function kkWhere(v) {
  kk.ext = v === 'ext'; store.set('kkExt', kk.ext);
  $('#kkWhere').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === v));
  $('#kkWhereHint').textContent = kk.ext ? 'La chanson passe en entier sur ton enceinte (Spotify ou autre) ; Popmix affiche les paroles. Tu touches ▶ quand elle démarre.' : 'Extrait de 30 s joué par Popmix, avec option voix réduites.';
}
function kkNext() { const n = kk.queue.shift(); kkRenderQueue(); if (n) kkLoad(n); }
function parseLRC(s) {
  const out = [];
  for (const line of s.split('\n')) {
    const tags = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of tags) out.push({ t: +m[1] * 60 + +m[2], text });
  }
  return out.filter((l) => l.text).sort((a, b) => a.t - b.t);
}
async function kkLoad(t) {
  ensureCtx(); stopMix(); kkStop();
  kk.t = t; kk.lines = []; kk.plain = ''; kk.pos = 0; kk.offset = t.file ? 0 : null; kkLast = -1;
  $('#kkPick').hidden = true; $('#kkStage').hidden = false; kkRenderQueue();
  $('#kkCover').src = t.cover || ''; $('#kkTitle').textContent = t.title; $('#kkArtist').textContent = t.artist;
  $('#kkLyrics').innerHTML = '<div class="spinner"></div>';
  $('#kkHint').textContent = '';
  if (kk.ext) {
    kk.offset = 0;
    $('#kkVocal').hidden = true;
    const ly = await api(`/api/lyrics?artist=${encodeURIComponent(t.artistMain || t.artist)}&title=${encodeURIComponent(t.title)}&duration=${Math.round(t.duration || 0)}`).catch(() => null);
    if (kk.t !== t) return;
    if (ly?.synced) kk.lines = parseLRC(ly.synced); else if (ly?.plain) kk.plain = ly.plain;
    kkRenderLyrics();
    $('#kkPlay').innerHTML = ICON.play;
    return;
  }
  $('#kkVocal').hidden = false;
  try {
    await toDeezer(t);
    const [, ly] = await Promise.all([loadBuffer(t), api(`/api/lyrics?artist=${encodeURIComponent(t.artist)}&title=${encodeURIComponent(t.title)}&duration=${Math.round(t.file ? 0 : t.duration)}`).catch(() => null)]);
    if (ly?.synced) kk.lines = parseLRC(ly.synced);
    else if (ly?.plain) kk.plain = ly.plain;
  } catch (e) { $('#kkLyrics').innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
  $('#kkVocal').disabled = t.buffer.numberOfChannels < 2;
  kkRenderLyrics(); kkPlay(0);
}
function kkRenderLyrics() {
  const box = $('#kkLyrics');
  if (kk.lines.length) box.innerHTML = kk.lines.map((l, i) => `<div class="ly" data-ly="${i}">${esc(l.text)}</div>`).join('');
  else if (kk.plain) box.innerHTML = kk.plain.split('\n').map((l) => `<div class="ly plain">${esc(l) || '&nbsp;'}</div>`).join('');
  else box.innerHTML = '<p class="muted" style="text-align:center">Pas de paroles trouvées pour ce titre. La musique est là, à toi d’improviser !</p>';
  kkHint();
}
function kkHint() {
  const h = $('#kkHint');
  if (!kk.lines.length) h.textContent = kk.plain ? 'Paroles non synchronisées pour ce titre.' : '';
  else if (kk.offset == null) h.textContent = (kk.ext ? '' : 'Extrait de 30 s : ') + 'touche la ligne que tu entends chanter pour caler les paroles.';
  else if (kk.ext && !kk.playing && !kk.pos) h.textContent = `Lance « ${kk.t.title} » sur ton enceinte et touche ▶ au tout début de la chanson. Décalé ? Touche la ligne qu’on entend.`;
  else h.textContent = '';
}
function kkGraph() {
  const b = kk.t.buffer, src = ctx.createBufferSource();
  src.buffer = b;
  const norm = ctx.createGain(), cut = ctx.createGain(), bassG = ctx.createGain(), out = ctx.createGain();
  src.connect(norm); norm.connect(out);
  if (b.numberOfChannels > 1) {
    // Réduction de la voix : on soustrait le canal droit du gauche (la voix, souvent au centre, s'annule) et on garde les basses.
    const sp = ctx.createChannelSplitter(2), inv = ctx.createGain(), diff = ctx.createGain(), bass = ctx.createBiquadFilter();
    inv.gain.value = -1; bass.type = 'lowpass'; bass.frequency.value = 200;
    src.connect(sp); sp.connect(diff, 0); sp.connect(inv, 1); inv.connect(diff); diff.connect(cut); cut.connect(out);
    src.connect(bass); bass.connect(bassG); bassG.connect(out);
  }
  out.connect(master);
  return { src, norm, cut, bassG, out };
}
function kkApplyVocal() {
  const n = kk.nodes; if (!n) return;
  const t = ctx.currentTime;
  n.norm.gain.setTargetAtTime(kk.vocal ? 0 : 1, t, 0.05);
  n.cut.gain.setTargetAtTime(kk.vocal ? 1 : 0, t, 0.05);
  n.bassG.gain.setTargetAtTime(kk.vocal ? 0.9 : 0, t, 0.05);
  $('#kkVocal').setAttribute('aria-pressed', kk.vocal);
}
const kkNow = () => (kk.ext ? performance.now() / 1000 : ctx.currentTime);
function kkPlay(from) {
  kkStop();
  if (kk.ext) {
    kk.startCtx = kkNow(); kk.startPos = from; kk.playing = true;
    $('#kkPlay').innerHTML = ICON.pause; kkHint();
    cancelAnimationFrame(kk.raf); kkLoop();
    return;
  }
  ensureCtx();
  if (from >= kk.t.buffer.duration - 0.2) from = 0;
  kk.nodes = kkGraph();
  kkApplyVocal();
  kk.nodes.src.start(0, from);
  kk.startCtx = ctx.currentTime; kk.startPos = from; kk.playing = true;
  kk.nodes.src.onended = () => { if (kk.playing && kkPos() >= kk.t.buffer.duration - 0.3) { kk.playing = false; kk.pos = 0; $('#kkPlay').innerHTML = ICON.play; if (kk.queue.length) toast('Fini ! « Suivant » lance ' + kk.queue[0].title); } };
  $('#kkPlay').innerHTML = ICON.pause;
  cancelAnimationFrame(kk.raf); kkLoop();
}
function kkStop() {
  if (kk.ext && kk.playing) kk.pos = kkPos();
  if (kk.nodes) { kk.pos = kkPos(); try { kk.nodes.src.onended = null; kk.nodes.src.stop(); } catch {} setTimeout(((n) => () => { try { n.out.disconnect(); } catch {} })(kk.nodes), 100); }
  kk.nodes = null; kk.playing = false; cancelAnimationFrame(kk.raf);
  $('#kkPlay').innerHTML = ICON.play;
}
function kkPos() { return kk.playing ? kk.startPos + kkNow() - kk.startCtx : kk.pos; }
let kkLast = -1;
function kkLoop() {
  kk.raf = requestAnimationFrame(kkLoop);
  if (!kk.lines.length || kk.offset == null) return;
  const lt = kkPos() + kk.offset;
  let i = -1;
  for (let k = 0; k < kk.lines.length; k++) { if (kk.lines[k].t <= lt) i = k; else break; }
  const els = $('#kkLyrics').children;
  if (i !== kkLast) {
    for (let k = 0; k < els.length; k++) { els[k].classList.toggle('on', k === i); els[k].classList.toggle('past', k < i); }
    if (els[i]) els[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
    kkLast = i;
  }
  if (els[i]) {
    const a = kk.lines[i].t, b = kk.lines[i + 1]?.t ?? a + 4;
    els[i].style.setProperty('--p', Math.min(1, (lt - a) / Math.max(0.5, b - a)).toFixed(3));
  }
}

/* ---------------- Accueil, recherche et listes (façon Spotify) ---------------- */
const VIBES = [
  { label: 'Top France', g: 0, c: ['#ff5c7a', '#ff9a5a'] }, { label: 'Tubes de soirée', q: 'tubes soirée', c: ['#8b6cff', '#4cc9f0'] },
  { label: 'Rap français', g: 116, c: ['#f72585', '#7209b7'] }, { label: 'Années 2000', q: 'hits années 2000', c: ['#ffb547', '#ff5c7a'] },
  { label: 'Dance & électro', g: 113, c: ['#4361ee', '#3ddc97'] }, { label: 'Afro & latino', q: 'afro latino hits', c: ['#b5179e', '#ff8fab'] },
  { label: 'Chanson française', q: 'chanson française incontournables', c: ['#3a86ff', '#ff006e'] }, { label: 'Pop', g: 132, c: ['#6a4c93', '#1982c4'] },
  { label: 'Années 90', q: 'hits années 90', c: ['#00b4d8', '#7209b7'] }, { label: 'Années 80', q: 'hits années 80', c: ['#ff006e', '#fb5607'] },
  { label: 'R&B', g: 165, c: ['#9d4edd', '#ff8fab'] }, { label: 'Rock', g: 152, c: ['#495057', '#e63946'] },
];
const items = []; // registre des cartes affichées : chaque carte ouvre une liste
function reg(it) { items.push(it); return items.length - 1; }
const gen = (label, c) => `<div class="gen" style="--c1:${c[0]};--c2:${c[1]}">${esc(label)}</div>`;
function tile(it, round) {
  const i = reg(it);
  const pic = it.cover ? `<img src="${esc(it.cover)}" alt="" loading="lazy">` : gen(it.title, it.c || ['#8b6cff', '#ff5c7a']);
  return `<button class="tile ${round ? 'round' : ''}" data-it="${i}">${pic}<strong>${esc(it.title)}</strong>${it.sub ? `<span>${esc(it.sub)}</span>` : ''}</button>`;
}
function rowHTML(title, tiles, sub = '') { return tiles.length ? `<div class="row-h"><h2>${title}</h2>${sub ? `<small>${sub}</small>` : ''}</div><div class="carousel">${tiles.join('')}</div>` : ''; }
function artistMixItem(a) {
  return { kind: 'Mix', title: 'Mix ' + a.name, sub: `${a.name} et des artistes proches`, cover: spImg(a.images), load: async () => {
    const mine = tasteTracks().filter((t) => t.artist.toLowerCase().includes(a.name.toLowerCase()));
    const { tracks } = await api('/api/radio?name=' + encodeURIComponent(a.name));
    return dedupe([...mine.slice(0, 5), ...tracks]);
  } };
}
function dedupe(list) { const seen = new Set(); return list.filter(allowed).filter((t) => { const k = (t.artistMain || t.artist).toLowerCase() + '|' + cleanQ(t.title).toLowerCase(); return !seen.has(k) && seen.add(k); }); }
async function discoverTracks() {
  const mineArtists = new Set([...SP.topArtists.map((a) => a.name.toLowerCase()), ...tasteTracks().map((t) => (t.artistMain || '').toLowerCase())]);
  const lists = await Promise.allSettled(shuffle(SP.topArtists).slice(0, 5).map((a) => api('/api/radio?name=' + encodeURIComponent(a.name))));
  const all = lists.flatMap((r) => (r.status === 'fulfilled' ? r.value.tracks : []));
  return shuffle(dedupe(all.filter((t) => !mineArtists.has(t.artist.toLowerCase())))).slice(0, 80);
}
async function momentTracks() {
  const lists = await Promise.allSettled(SP.topArtists.slice(0, 3).map((a) => api('/api/radio?name=' + encodeURIComponent(a.name))));
  const radio = lists.flatMap((r) => (r.status === 'fulfilled' ? r.value.tracks.slice(0, 15) : []));
  return dedupe(shuffle([...SP.top.slice(0, 30), ...radio]));
}
function renderHome() {
  items.length = 0;
  const h = new Date().getHours();
  const name = (SP.me?.display_name || '').split(' ')[0];
  $('#hello').textContent = (h < 5 ? 'Bonne nuit' : h < 12 ? 'Bonjour' : h < 18 ? 'Bon après-midi' : 'Bonsoir') + (name ? ' ' + name : '');
  const ok = spOK();
  // Sans accès développeur Spotify, rien n'y renvoie : la liaison reste rangée dans Réglages.
  const cid = !!store.get('spCid', '');
  document.body.classList.toggle('no-sp', !ok);
  $('#spConnectCard').hidden = ok || !cid;
  $('#homeVibes').innerHTML = VIBES.slice(0, 6).map((v, i) => `<button class="vibe" data-vibe="${i}" style="--c1:${v.c[0]};--c2:${v.c[1]}">${esc(v.label)}</button>`).join('');
  rubanAccueil();
  $('label[for=plUrl]').textContent = ok ? 'Lien de playlist Deezer ou Spotify' : 'Lien de playlist Deezer';
  $('#pMineWrap').hidden = !ok;
  const arts = SP.topArtists.slice(0, 4).map((a) => a.name);
  $('#pTaste').textContent = ok && arts.length ? `Tes goûts du moment : ${arts.join(', ')}${likes.length ? ` · ${likes.length} coup(s) de cœur Popmix` : ''}${bans.size ? ` · ${bans.size} son(s) écarté(s)` : ''}` : (ok ? '' : 'Popmix choisit des tubes connus dans le style demandé.');
  const saved = store.get('parties', []);
  $('#homeRows').innerHTML = saved.length ? '<div class="row-h"><h2>Tes soirées préparées</h2></div><div class="saved-parties">' + saved.map((x, i) =>
    `<button class="sp-item" data-party="${i}"><span class="phasebar mini">${x.phases.map((ph) => `<i class="lv${ph.level}" style="flex:${ph.share}"></i>`).join('')}</span><strong>${esc(PARTY_TYPES[x.type])} · ${esc(PARTY_STYLES[x.style])}</strong><span class="muted small">${x.minutes / 60} h · ${x.phases.reduce((n, ph) => n + ph.tracks.length, 0)} titres · préparée le ${new Date(x.at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</span></button>`).join('') + '</div>' : '';
}

/* Le ruban de l'accueil : les ambiances ; celui de la soirée : ses titres, dans l'ordre. */
const EN_AMB = [.45, .85, .7, .6, 1, .9, .3, .55, .65, .75, .35, .6];
function rubanAccueil() {
  const el = $('#rubanHome'), h = new Date().getHours(), mot = h < 5 ? 'ce soir' : h < 18 ? 'pop mix' : 'ce soir'; if (el.firstChild) return;
  Ruban.pose(el, VIBES.map((v, i) => ({ titre: v.label, sous: 'La musique part tout de suite, mixée par Popmix', mot, e: EN_AMB[i], image: () => Ruban.affiche(v, i),
    boutons: `<button class="btn" data-amb="${i}">Lancer cette ambiance</button><button class="btn g" data-mv="boucle">Suivante</button>` })), 0, 'Les ambiances, à faire glisser');
}
function rubanSoiree() {
  const el = $('#rubanParty'), T = []; let clock = (([a, b]) => a * 60 + b)((party.start || '21:00').split(':').map(Number));
  const niv = party.phases.map((p) => +p.level || 0), lo = Math.min(...niv), hi = Math.max(...niv);
  party.phases.forEach((ph, pi) => ph.tracks.forEach((t, ti) => { T.push({ titre: t.title, sous: t.artist, sur: fmtTime(clock) + (t.bpm > 60 ? ` · ${Math.round(t.bpm)} battements par minute` : ''), mot: ph.label, e: hi > lo ? .25 + .75 * (niv[pi] - lo) / (hi - lo) : .6, image: () => Ruban.pochette(t.cover),
    boutons: `<button class="btn" data-lance="${T.length}">${T.length ? 'Lancer d’ici' : 'Lancer la soirée'}</button><button class="btn g" data-swap="${pi}.${ti}">Remplacer</button>` }); clock += (t.duration || 205) / 60; }));
  const c = Ruban.A.rubanParty, k = rubanSoiree.id === party.id && c ? Math.min(c.k, T.length - 1) : 0; rubanSoiree.id = party.id; if (T.length) Ruban.pose(el, T, Math.max(0, k), 'Les titres de ta soirée, à faire glisser');
}
/* ---------------- Préparer une soirée ---------------- */
const PARTY_TYPES = { apero: 'Apéro', diner: 'Dîner', dansante: 'Soirée dansante', anniv: 'Anniversaire', afterwork: 'Afterwork', before: 'Before' };
const PARTY_STYLES = { mix: 'Un peu de tout', pop: 'Pop', rap: 'Rap & R&B', electro: 'Électro & house', retro: 'Années 80-2000', latino: 'Latino & afro', fr: 'Chanson française' };
const pForm = { type: 'dansante', style: 'mix', minutes: 180 };
let party = null;
const partyTracks = () => party.phases.flatMap((ph) => ph.tracks);
function savePartyList() {
  const list = store.get('parties', []).filter((x) => x.id !== party.id);
  list.unshift(party); store.set('parties', list.slice(0, 5));
}
// Range un titre de la personne dans la phase qui colle à son tempo.
function phaseForMine(t, phases) {
  const has = (lv) => phases.find((p) => p.level === lv);
  const bpm = t.dzBpm || t.bpm || 0;
  const pref = bpm >= 120 ? [4, 3, 2] : bpm >= 100 ? [3, 2, 4] : bpm > 60 ? [1, 2, 5, 3] : [3, 2, 4, 1];
  for (const lv of pref) if (has(lv)) return has(lv);
  return phases[Math.floor(phases.length / 2)];
}
// Soirée construite surtout à partir de ton Spotify : tes titres (du moment, des derniers mois, de toujours, likés),
// complétés par des titres connus d'artistes proches, et quelques gros tubes en dernier recours.
// Chaque titre reçoit une « énergie » (tempo, volume, genre) pour aller dans la bonne phase de la soirée.
const P_PLAN = { apero: [[1, 0.35], [2, 0.4], [3, 0.25]], diner: [[1, 0.45], [2, 0.4], [5, 0.15]], dansante: [[2, 0.15], [3, 0.25], [4, 0.45], [5, 0.15]], anniv: [[2, 0.2], [3, 0.4], [4, 0.3], [5, 0.1]], afterwork: [[1, 0.3], [2, 0.45], [3, 0.25]], before: [[2, 0.2], [3, 0.4], [4, 0.4]] };
const P_LEVELS = { 1: 'Accueil tranquille', 2: 'Ça groove', 3: 'Les tubes', 4: 'Dancefloor', 5: 'Redescente' };
const P_BAND = { 1: [0, 0.4], 2: [0.25, 0.65], 3: [0.45, 0.85], 4: [0.68, 1.01], 5: [0.1, 0.5] };
const P_CHART = { mix: [0], pop: [132], rap: [116, 165], electro: [113, 106], retro: [0], latino: [197, 2], fr: [0] };
const BADV = /remix|\bversion|inversions|(?<!radio )\bedit\b|\bmix\)|\blive\b|acoustic|acoustique|\bcover\b|karaok|instrumental|sped up|slowed|rework|bootleg|medley/i;
const FR_WORDS = /(^|\s)(je|tu|il|elle|on|nous|vous|ils|le|la|les|un|une|des|du|de|mon|ma|mes|ton|ta|tes|pas|plus|que|qui|et|ou|où|avec|sans|pour|dans|sur|toi|moi|ça|c'est|j'|l'|d'|m'|t'|quand|comme|tout|toujours|jamais|amour|nuit|soleil)(\s|$)/i;
function styleOk(t, style) {
  const g = (t.genre || '').toLowerCase();
  if (style === 'mix' || t.styleFit) return true;
  if (style === 'retro') return t.year > 0 && t.year < 2010;
  if (style === 'fr') return /^FR/i.test(t.isrc || '') || /chanson|variét|franç/.test(g) || FR_WORDS.test(t.title);
  if (!g) return null; // genre inconnu
  if (style === 'pop') return /pop|variét/.test(g);
  if (style === 'rap') return /rap|hip|r&b|rnb|trap/.test(g);
  if (style === 'electro') return /dance|électro|electro|house|techno/.test(g);
  if (style === 'latino') return /latin|reggaeton|afro|african|dancehall|salsa|brazil|brési|reggae/.test(g);
  return true;
}
function energyOf(t) {
  const gainS = Math.max(0, Math.min(1, ((t.gain || -10) + 15) / 11));
  // Le tempo réel compte le plus : deux titres de même énergie doivent pouvoir s'enchaîner
  const bpmS = t.bpm > 60 ? Math.max(0, Math.min(1, (t.bpm - 88) / 44)) : null;
  const f = family(t.genre);
  const adj = f === 'électro' ? 0.06 : f === 'calme' ? -0.1 : 0;
  return (bpmS == null ? gainS : bpmS * 0.8 + gainS * 0.2) + adj;
}
const enrichCache = store.get('enrich', {});
async function enrichAll(list, withGenre, onStep) {
  const todo = list.filter((t) => { const c = enrichCache[tkey(t)]; return !c || (withGenre && c.genre == null); });
  for (let i = 0; i < todo.length; i += 30) {
    const chunk = todo.slice(i, i + 30);
    try {
      const r = await fetch('/api/enrich', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ genre: withGenre, items: chunk.map((t) => ({ k: tkey(t), isrc: t.isrc || '', dzId: t.dzId || '', q: `${cleanQ(t.artistMain || t.artist)} ${cleanQ(t.title)}` })) }) });
      const j = await r.json();
      for (const t of chunk) enrichCache[tkey(t)] = j.out?.[tkey(t)] ? { ...j.out[tkey(t)], genre: withGenre ? j.out[tkey(t)].genre : null } : { miss: true, genre: withGenre ? '' : null };
    } catch {}
    onStep?.(Math.min(i + 30, todo.length), todo.length);
  }
  const keys = Object.keys(enrichCache);
  if (keys.length > 1500) for (const k of keys.slice(0, keys.length - 1500)) delete enrichCache[k];
  store.set('enrich', enrichCache);
  for (const t of list) {
    const c = enrichCache[tkey(t)];
    if (!c || c.miss) continue;
    Object.assign(t, { bpm: c.bpm || t.bpm || 0, gain: c.gain, rank: t.rank || c.rank, year: c.year, dzId: t.dzId || c.dzId, preview: t.preview || c.preview, cover: t.cover || c.cover, isrc: t.isrc || c.isrc, artistId: t.artistId || c.artistId, duration: t.duration || c.duration });
    if (c.genre) t.genre = c.genre;
  }
}
async function tastePool(style, total, say) {
  say('Je lis ta bibliothèque Spotify…');
  const [mid, long, artMid, liked] = await Promise.all([
    sp('/me/top/tracks?limit=50&time_range=medium_term').then((j) => (j?.items || []).map(spTrack).filter(Boolean)).catch(() => []),
    sp('/me/top/tracks?limit=50&time_range=long_term').then((j) => (j?.items || []).map(spTrack).filter(Boolean)).catch(() => []),
    sp('/me/top/artists?limit=20&time_range=medium_term').then((j) => j?.items || []).catch(() => []),
    spLiked().catch(() => SP.saved),
  ]);
  const score = new Map();
  const add = (list, w, i0 = 0) => list.forEach((t, i) => { const k = tkey(t); const cur = score.get(k) || { t, s: 0 }; cur.s += w * (1 - (i / Math.max(list.length, 1)) * 0.5); score.set(k, cur); });
  add(SP.top, 3); add(mid, 2.5); add(long, 2); add(likes, 3); add(liked.slice(0, 120), 1.2); add(liked.slice(120), 0.8);
  const own = [...score.values()].filter((x) => allowed(x.t)).map((x) => ({ ...x.t, src: 'own', pref: 3 + x.s }));
  const artists = [...new Map([...SP.topArtists, ...artMid].map((a) => [a.name.toLowerCase(), a])).values()];
  const artistGenres = new Map(artists.map((a) => [a.name.toLowerCase(), (a.genres || []).join(', ')]));
  own.forEach((t) => { if (!t.genre) t.genre = artistGenres.get(artistOf(t)) || ''; });
  // Artistes proches : seulement des titres connus, pas de remix, pas tes propres artistes
  say('Je cherche des artistes proches de tes goûts…');
  const mineA = new Set([...own.map(artistOf), ...artists.map((a) => a.name.toLowerCase())]);
  const radios = await Promise.allSettled(shuffle(artists).slice(0, 8).map((a) => api('/api/radio?name=' + encodeURIComponent(a.name))));
  const perA = new Map();
  const near = dedupe(radios.flatMap((r) => (r.status === 'fulfilled' ? r.value.tracks : [])))
    .filter((t) => !mineA.has(artistOf(t)) && t.rank >= 300000 && !BADV.test(t.title))
    .sort((a, b) => b.rank - a.rank)
    .filter((t) => { const n = perA.get(artistOf(t)) || 0; perA.set(artistOf(t), n + 1); return n < 2; })
    .map((t) => ({ ...t, src: 'near', pref: 1.5 + t.rank / 1e6 }));
  // Gros tubes en complément, dans la couleur musicale choisie
  const charts = await Promise.allSettled(P_CHART[style].map((g) => api('/api/chart?genre=' + g)));
  const hits = dedupe(charts.flatMap((r) => (r.status === 'fulfilled' ? r.value.tracks : []))).filter((t) => !BADV.test(t.title) && !mineA.has(artistOf(t))).map((t) => ({ ...t, src: 'hit', pref: 0.8 + t.rank / 1e6, styleFit: style !== 'mix' && style !== 'retro' && style !== 'fr' }));
  // On analyse une sélection raisonnable (le reste attendra une prochaine soirée : c'est gardé en mémoire)
  const ownPick = own.sort((a, b) => b.pref - a.pref).slice(0, Math.max(50, Math.round(total * 1.3)));
  // Morceaux que les auditeurs écoutent avec tes titres (ListenBrainz) : les plus souvent cités passent en premier
  say('Je cherche ce qui s’écoute avec tes titres…');
  await vibeAll(ownPick, (d, n) => say(`Je cherche ce qui s’écoute avec tes titres… ${d}/${n}`));
  const ownK = new Set(own.map(tnk)), agg = new Map();
  for (const t of ownPick) for (const [ti, ar, sc] of vibe[tkey(t)]?.sim || []) {
    const k = nkey(ar, ti); if (ownK.has(k) || BADV.test(ti)) continue;
    const e = agg.get(k) || { title: ti, artist: ar, s: 0, n: 0 }; e.s += sc / (vibe[tkey(t)].sim[0][2] || 1) * (t.pref / 5); e.n++; agg.set(k, e);
  }
  const perLb = new Map();
  const lbNear = [...agg.values()].sort((a, b) => (b.s * Math.sqrt(b.n)) - (a.s * Math.sqrt(a.n)))
    .map((e) => ({ id: 'lb:' + nkey(e.artist, e.title), title: e.title, artist: e.artist, artistMain: String(e.artist).split(/\s*(?:,|&| feat\.? | ft\.? )\s*/i)[0], cover: '', src: 'near', pref: 1.8 + Math.min(1.5, e.s * Math.sqrt(e.n)) }))
    .filter((t) => allowed(t) && (perLb.get(artistOf(t)) || 0) < 2 && perLb.set(artistOf(t), (perLb.get(artistOf(t)) || 0) + 1))
    .slice(0, Math.max(24, Math.round(total * 0.5)));
  const lbK = new Set(lbNear.map(tnk));
  const nearPick = [...lbNear, ...near.filter((t) => !lbK.has(tnk(t)))].slice(0, Math.max(30, Math.round(total * 0.7)));
  const hitPick = hits.slice(0, style === 'mix' ? 15 : Math.max(25, Math.round(total * 0.6)));
  const pool = [...ownPick, ...nearPick, ...hitPick];
  await enrichAll(pool, true, (d, n) => say(`Je prépare tes titres… ${d}/${n}`));
  // Titres trop confidentiels parmi les suggestions : on les écarte (tes propres titres restent tous)
  for (let i = pool.length - 1; i >= 0; i--) if (pool[i].src === 'near' && pool[i].rank != null && pool[i].rank < 120000) pool.splice(i, 1);
  // Écoute réelle de chaque extrait : vrai tempo et tonalité (gardés en mémoire pour les prochaines soirées)
  await analyzeAll(pool, (d, n) => say(`J’écoute tes titres (tempo, tonalité, ambiance)… ${d}/${n}`));
  await vibeAll(pool, (d, n) => say(`Je relie les titres entre eux… ${d}/${n}`));
  return pool.filter((t) => t.preview || t.spUri);
}
function choosePhases(pool, type, style, minutes) {
  const plan = P_PLAN[type] || P_PLAN.dansante;
  const ok = pool.filter((t) => t.gain != null || t.bpm > 60);
  // Couleur musicale : on garde ce qui colle ; le genre inconnu ne passe que s'il manque des titres
  const fits = ok.filter((t) => styleOk(t, style) === true), unsure = ok.filter((t) => styleOk(t, style) === null);
  const need = plan.reduce((n, [, sh]) => n + Math.max(3, Math.round((sh * minutes * 60) / 210)), 0);
  let base = fits.length >= need ? fits : [...fits, ...unsure];
  // Cœur musical de la soirée : les familles les plus représentées (pondérées par tes goûts). Un titre d'une famille
  // éloignée de ce cœur (ex. un titre rock isolé au milieu de rap et de R&B) est écarté, s'il reste assez de titres.
  const famW = {};
  base.forEach((t) => { const f = famOf(t); if (f) famW[f] = (famW[f] || 0) + (t.pref || 1); });
  const ranked = Object.entries(famW).sort((a, b) => b[1] - a[1]);
  if (ranked.length) {
    const core = [ranked[0][0]], tot = ranked.reduce((n, [, w]) => n + w, 0);
    for (const [f, w] of ranked.slice(1)) if (w / tot >= 0.12 && core.every((c) => famCompat({ _fam: c }, { _fam: f }) >= 0.45)) core.push(f);
    const near = (t) => !famOf(t) || core.some((c) => famCompat({ _fam: c }, t) >= 0.6);
    const kept = base.filter(near);
    if (kept.length >= need * 1.1) base = kept;
  }
  base.forEach((t) => (t.energy = energyOf(t)));
  const sorted = [...base].sort((a, b) => a.energy - b.energy);
  sorted.forEach((t, i) => (t.pct = sorted.length > 1 ? i / (sorted.length - 1) : 0.5));
  const used = new Set(), perArtist = new Map();
  const scale = Math.min(1, (base.length * 0.9) / need); // pas assez de titres : chaque phase en prend sa part
  const phases = plan.map(([level, share]) => ({ level, share, label: P_LEVELS[level], n: Math.max(2, Math.round((Math.max(3, Math.round((share * minutes * 60) / 210))) * scale)), tracks: [], spare: [] }));
  const order = [...phases].sort((a, b) => ({ 4: 0, 1: 1, 5: 2, 3: 3, 2: 4 }[a.level] - { 4: 0, 1: 1, 5: 2, 3: 3, 2: 4 }[b.level]));
  for (const ph of order) {
    let [lo, hi] = P_BAND[ph.level];
    for (let widen = 0; widen < 5 && ph.tracks.length < ph.n; widen++, lo -= 0.08, hi += 0.08) {
      const cands = sorted.filter((t) => !used.has(tkey(t)) && t.pct >= lo && t.pct <= hi)
        .map((t) => ({ t, v: t.pref + Math.random() * 0.8 + (ph.level === 3 || ph.level === 4 ? (t.rank || 0) / 1e6 : 0) }))
        .sort((a, b) => b.v - a.v);
      for (const { t } of cands) {
        if (ph.tracks.length >= ph.n) break;
        const a = artistOf(t), n = perArtist.get(a) || 0;
        if (n >= 2) continue;
        used.add(tkey(t)); perArtist.set(a, n + 1); ph.tracks.push(t);
      }
    }
  }
  // Une phase restée vide prend ce qui reste, le plus proche de son énergie
  for (const ph of phases) if (ph.tracks.length < 2) {
    const mid = (P_BAND[ph.level][0] + P_BAND[ph.level][1]) / 2;
    const rest = sorted.filter((t) => !used.has(tkey(t))).sort((a, b) => Math.abs(a.pct - mid) - Math.abs(b.pct - mid));
    for (const t of rest.slice(0, ph.n - ph.tracks.length)) { used.add(tkey(t)); ph.tracks.push(t); }
  }
  for (const ph of phases) {
    const [lo, hi] = P_BAND[ph.level];
    ph.spare = sorted.filter((t) => !used.has(tkey(t)) && t.pct >= lo - 0.1 && t.pct <= hi + 0.1).sort((a, b) => b.pref - a.pref).slice(0, 25);
    ph.tracks.sort((a, b) => a.energy - b.energy);
    if (ph.level === 5) ph.tracks.reverse();
    ph.tracks.forEach((t) => { t.mine = t.src === 'own'; t.near = t.src === 'near'; t.hit = t.src === 'hit'; });
    delete ph.n;
  }
  return phases;
}
async function buildParty() {
  const btn = $('#pGo');
  const mine = spOK() && $('#pMine').checked;
  const say = (m) => (btn.textContent = m);
  btn.disabled = true; say('Je prépare ta soirée…');
  try {
    let phases;
    if (mine) {
      const total = P_PLAN[pForm.type].reduce((n, [, sh]) => n + Math.max(3, Math.round((sh * pForm.minutes * 60) / 210)), 0);
      const pool = await tastePool(pForm.style, total, say);
      phases = choosePhases(pool, pForm.type, pForm.style, pForm.minutes);
      if (phases.reduce((n, p) => n + p.tracks.length, 0) < total * 0.4) throw new Error('pas assez de titres dans ta bibliothèque pour ce style, essaie « Un peu de tout »');
      await harmonizeParty(phases, say);
    } else {
      say('Je cherche les sons…');
      const j = await api(`/api/party?type=${pForm.type}&style=${pForm.style}&minutes=${pForm.minutes}&fast=1&r=${Date.now()}`);
      j.phases.forEach((ph) => { ph.spare = (ph.spare || []).filter(allowed); ph.tracks = ph.tracks.map((t) => (allowed(t) ? t : ph.spare.shift())).filter(Boolean); });
      phases = j.phases;
      await harmonizeParty(phases, say);
    }
    party = { id: Date.now(), at: Date.now(), type: pForm.type, style: pForm.style, minutes: pForm.minutes, start: $('#pStart').value || '21:00', phases };
    savePartyList();
    renderParty(); showView('party', true);
  } catch (e) { toast('Impossible de préparer la soirée : ' + e.message); }
  btn.disabled = false; btn.textContent = 'Construire ma soirée';
}
// Mesure le vrai tempo et la tonalité de chaque titre, puis : un titre hors tempo est remplacé par un titre de rechange
// plus proche, et chaque phase est ordonnée pour que le tempo avance par petits pas entre tonalités compatibles.
async function harmonizeParty(phases, say) {
  const must = phases.flatMap((p) => p.tracks);
  // Les titres de rechange, un par phase à tour de rôle, pour que chaque phase ait du choix
  const extra = [];
  for (let i = 0; i < 25; i++) phases.forEach((p) => p.spare?.[i] && extra.push(p.spare[i]));
  // Le son (tempo, tonalité) et l'ambiance (tags) sont cherchés en même temps, avec une durée maximale
  const half = Math.ceil(must.length / 2);
  const vibes = Promise.all([vibeAll(must.slice(0, half)), vibeAll(must.slice(half))]).catch(() => {});
  Promise.all([0, 40, 80].map((k) => vibeAll(extra.slice(k, k + 40)))).catch(() => {});
  await analyzeSoon(must, extra, { wait: vibes, onStep: (d, n) => say(d < n ? `J’accorde les titres… ${Math.round((d / n) * 100)} %` : 'Je règle les enchaînements…') });
  [...must, ...extra].forEach(applyVibe); // ce qui est déjà arrivé
  const count = new Map();
  phases.forEach((p) => p.tracks.forEach((t) => count.set(artistOf(t), (count.get(artistOf(t)) || 0) + 1)));
  const taken = new Set(phases.flatMap((p) => p.tracks.map(tkey)));
  let prevEnd = null;
  for (const ph of phases) {
    const dir = ph.level === 5 ? -1 : 1, n = ph.tracks.length;
    const orig = new Set(ph.tracks.map(tkey));
    ph.tracks.forEach((t) => { count.set(artistOf(t), count.get(artistOf(t)) - 1); taken.delete(tkey(t)); });
    const seen = new Set();
    const cands = [...ph.tracks, ...(ph.spare || [])].filter((t) => t.bpm && (t.featDone || t.analyzed) && !taken.has(tkey(t)) && !seen.has(tkey(t)) && seen.add(tkey(t))); // titres vraiment mesurés
    if (cands.length < 3) { ph.tracks = harmonicOrder(ph.tracks, { dir }); ph.tracks.forEach((t) => { taken.add(tkey(t)); count.set(artistOf(t), (count.get(artistOf(t)) || 0) + 1); }); prevEnd = ph.tracks.at(-1); continue; }
    // Tempo de départ et d'arrivée de la phase (d'après les titres choisis), et pas idéal entre deux titres
    const ob = ph.tracks.map((t) => t.bpm).filter(Boolean).sort((a, b) => a - b);
    const lo = ob[Math.floor(ob.length * 0.15)] || ob[0], hi = ob[Math.floor(ob.length * 0.85)] || ob.at(-1);
    let from = dir > 0 ? lo : hi;
    if (prevEnd?.bpm && Math.abs(prevEnd.bpm / from - 1) < 0.15) from = prevEnd.bpm;
    const to = dir > 0 ? Math.max(hi, from) : Math.min(lo, from), step = n > 1 ? (to - from) / (n - 1) : 0;
    const out = [], left = [...cands];
    let cur = prevEnd && prevEnd.bpm ? prevEnd : null;
    let run = 0; // nombre de titres déjà passés dans la même famille
    for (let i = 0; i < n && left.length; i++) {
      const target = from + step * i;
      let bi = -1, bv = -1e9;
      left.forEach((c, j) => {
        const a = artistOf(c);
        if ((count.get(a) || 0) >= 2) return;
        let b = c.bpm; while (b > target * 1.4) b /= 2; while (b < target / 1.4) b *= 2;
        const g = Math.abs(b / target - 1), gc = cur ? tempoGap(cur, c) : 0;
        const fc = cur ? famCompat(cur, c) : 1;
        const famPen = !cur || fc === 1 ? 0 : fc < 0.5 ? 14 : run < 4 ? 2.5 : 0.6; // on change de famille seulement après un bloc, et vers une famille proche
        const v = (cur ? fit(cur, c) * 1.6 : 0) - famPen - g * 14 - gc * 15 - Math.max(0, gc - 0.06) * 150 + (orig.has(tkey(c)) ? 0.5 : 0) + (c.pref || 0) * 0.04 - (cur && artistOf(cur) === a ? 2 : 0);
        if (v > bv) { bv = v; bi = j; }
      });
      if (bi < 0) break;
      // Plus aucun titre proche : on raccourcit la phase plutôt que de casser l'enchaînement
      if (cur && tempoGap(cur, left[bi]) > 0.1 && out.length >= Math.ceil(n * 0.7)) break;
      const [t] = left.splice(bi, 1);
      run = cur && famOf(cur) === famOf(t) ? run + 1 : 1;
      out.push(t); cur = t; taken.add(tkey(t)); count.set(artistOf(t), (count.get(artistOf(t)) || 0) + 1);
    }
    // S'il manque des titres (rare), on complète avec les titres d'origine non analysés
    if (out.length < Math.ceil(n * 0.7)) for (const t of ph.tracks) if (out.length < n && !out.includes(t) && !taken.has(tkey(t))) { out.push(t); taken.add(tkey(t)); }
    ph.spare = [...ph.tracks, ...(ph.spare || [])].filter((t) => !taken.has(tkey(t)));
    ph.tracks = out;
    prevEnd = out.at(-1);
  }
}
function renderParty() {
  const [hh, mm] = (party.start || '21:00').split(':').map(Number);
  let clock = hh * 60 + mm;
  const all = partyTracks();
  const secs = all.reduce((n, t) => n + (t.duration || 205), 0);
  const end = clock + secs / 60;
  let html = `<p class="eyebrow">Ta soirée</p><h1>${esc(PARTY_TYPES[party.type])}</h1>
    <p class="muted">${esc(PARTY_STYLES[party.style])} · ${all.length} titres · de ${fmtTime(clock)} à ${fmtTime(end)}</p>
    <div class="phasebar">${party.phases.map((ph) => `<i class="lv${ph.level}" style="flex:${ph.tracks.reduce((n, t) => n + (t.duration || 205), 0)}"><span>${esc(ph.label)}</span></i>`).join('')}</div>
    <div class="party-actions">
      <button class="btn" id="partyPlay">Lancer dans Popmix</button>
      <button class="btn ghost" id="partySp">Créer la playlist Spotify</button>
      <button class="btn ghost" id="partyCopy">Copier ou partager la liste</button>
      <button class="btn ghost" id="partyRedo">Refaire une proposition</button>
    </div>
    <p class="muted small">${spOK() ? 'Pour la jouer en titres entiers sur une autre enceinte : crée la playlist Spotify et lance-la sans lecture aléatoire. ' : ''}↻ remplace un son, ✕ l’enlève.</p>`;
  party.phases.forEach((ph, pi) => {
    html += `<div class="ph-h"><i class="dot lv${ph.level}"></i><strong>${esc(ph.label)}</strong><span class="muted small">dès ${fmtTime(clock)} · ${ph.tracks.length} titres</span></div>`;
    html += ph.tracks.map((t, ti) => {
      const row = `<div class="tr pt"><span class="tm">${fmtTime(clock)}</span><img src="${esc(t.cover)}" alt="" loading="lazy"><div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}${t.mine ? ' · <em class="mine">à toi</em>' : t.near ? ' · <em class="mine">proche de tes goûts</em>' : t.hit ? ' · <em class="hit">tube</em>' : ''}${t.bpm > 60 ? ` · ${Math.round(t.bpm)} BPM` : ''}${t.camelot ? ` · ${t.camelot}` : ''}</span></div><button class="add" data-swap="${pi}.${ti}" aria-label="Remplacer ce son">↻</button><button class="add" data-del="${pi}.${ti}" aria-label="Enlever ce son">✕</button></div>`;
      clock += (t.duration || 205) / 60;
      return row;
    }).join('');
  });
  $('#partyOut').innerHTML = html; rubanSoiree();
}
function partyText() {
  const [hh, mm] = party.start.split(':').map(Number);
  let clock = hh * 60 + mm;
  const lines = [`Popmix · ${PARTY_TYPES[party.type]} (${PARTY_STYLES[party.style]})`];
  party.phases.forEach((ph) => {
    lines.push('', `${ph.label.toUpperCase()} (dès ${fmtTime(clock)})`);
    ph.tracks.forEach((t) => { lines.push(`${fmtTime(clock)}  ${t.artist} – ${t.title}`); clock += (t.duration || 205) / 60; });
  });
  return lines.join('\n');
}
function partyClick(e) {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'partyPlay') return playList(partyTracks(), PARTY_TYPES[party.type]).then(() => showView('now'));
  if (b.id === 'partyCopy') return shareOrCopy('Ma soirée Popmix', partyText());
  if (b.id === 'partyRedo') { Object.assign(pForm, { type: party.type, style: party.style, minutes: party.minutes }); showView('home'); syncPartyForm(); return buildParty(); }
  if (b.id === 'partySp') return spPlaylistButton(b, `Popmix · ${PARTY_TYPES[party.type]} ${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}`, `${PARTY_STYLES[party.style]}, ${party.minutes / 60} h, préparée avec Popmix`, partyTracks(), { view: 'party', id: party.id });
  const sw = b.dataset.swap, del = b.dataset.del;
  if (sw || del) {
    const [pi, ti] = (sw || del).split('.').map(Number), ph = party.phases[pi];
    if (del) ph.tracks.splice(ti, 1);
    else {
      const used = new Set(partyTracks().map((t) => (t.artist + '|' + t.title).toLowerCase()));
      const prev = ph.tracks[ti - 1], nextT = ph.tracks[ti + 1];
      const fit = (t) => [prev, nextT].filter(Boolean).reduce((v, n) => v + keyCompat(n, t) * 2 - (tempoGap(n, t) ?? 0.15) * 20, 0);
      const alt = (ph.spare || []).filter((t) => !used.has((t.artist + '|' + t.title).toLowerCase())).sort((a, b) => fit(b) - fit(a))[0];
      if (!alt) return toast('Plus de son de rechange pour cette phase : refais une proposition');
      ph.spare = ph.spare.filter((t) => t !== alt);
      ph.tracks[ti] = alt;
    }
    savePartyList(); renderParty();
  }
}
function syncPartyForm() {
  [['#pType', pForm.type], ['#pStyle', pForm.style], ['#pDur', String(pForm.minutes)]].forEach(([id, v]) => $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === v)));
}
function plItem(p) { return { kind: 'Playlist', title: p.name, sub: p.owner?.display_name ? 'De ' + p.owner.display_name : '', cover: spImg(p.images), load: () => spPlaylistTracks(p.id) }; }
let curList = null;
async function openList(it) {
  curList = { ...it, tracks: [] };
  showView('list', true);
  $('#listCover').src = it.cover || CLEAR;
  $('#listCover').style.background = it.cover ? '' : `linear-gradient(135deg,${(it.c || ['#8b6cff'])[0]},${(it.c || ['', '#ff5c7a'])[1]})`;
  $('#listKind').textContent = it.kind || ''; $('#listTitle').textContent = it.title; $('#listSub').textContent = 'Chargement…';
  $('#listPlay').innerHTML = ICON.play;
  $('#listTracks').innerHTML = '<div class="spinner"></div>';
  try {
    const tracks = await it.load();
    if (curList?.title !== it.title) return;
    curList.tracks = tracks;
    $('#listSub').textContent = (it.sub ? it.sub + ' · ' : '') + tracks.length + ' titres';
    $('#listTracks').innerHTML = tracks.map((t, i) => `<div class="tr" data-lt="${i}"><img src="${esc(t.cover)}" alt="" loading="lazy"><div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}</span></div><button class="add" data-la="${i}" aria-label="Ajouter à la file">+</button></div>`).join('') || '<p class="muted">Cette liste est vide.</p>';
  } catch (e) { $('#listSub').textContent = ''; $('#listTracks').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
}
async function searchTracks(q) {
  if (spOK()) {
    try { const j = await sp('/search?type=track&limit=10&q=' + encodeURIComponent(q)); const r = (j?.tracks?.items || []).map(spTrack).filter(Boolean); if (r.length) return r; } catch {}
  }
  return (await api('/api/search?q=' + encodeURIComponent(q))).tracks;
}
let searchRes = [];
const doSearch = debounce(async (q) => {
  const out = $('#searchOut');
  if (q.length < 2) { out.innerHTML = ''; return; }
  out.innerHTML = '<div class="spinner"></div>';
  items.length = 0; renderHome(); // le registre est partagé : on recrée l’accueil pour garder des index valides
  try {
    const [tr, ar, pl] = await Promise.all([
      searchTracks(q),
      spOK() ? sp('/search?type=artist&limit=8&q=' + encodeURIComponent(q)).then((j) => j?.artists?.items || []).catch(() => []) : Promise.resolve([]),
      spOK() ? sp('/search?type=playlist&limit=8&q=' + encodeURIComponent(q)).then((j) => (j?.playlists?.items || []).filter(Boolean)).catch(() => []) : Promise.resolve([]),
    ]);
    searchRes = tr;
    let html = '<div class="res-sec"><h3>Titres</h3>' + (tr.map((t, i) => `<div class="tr" data-st="${i}"><img src="${esc(t.cover)}" alt="" loading="lazy"><div class="t"><strong>${esc(t.title)}</strong><span class="a">${esc(t.artist)}</span></div><button class="add" data-sa="${i}" aria-label="Ajouter à la file">+</button></div>`).join('') || '<p class="muted small">Aucun titre.</p>') + '</div>';
    if (ar.length) html += rowHTML('Artistes', ar.map((a) => tile({ ...artistMixItem(a), title: a.name, sub: 'Mix de l’artiste' }, true)));
    if (pl.length) html += rowHTML('Playlists', pl.map((p) => tile(plItem(p))));
    out.innerHTML = html;
  } catch (e) { out.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
}, 400);
function playOrPop(t) { if (mix.on) popUp(t, true); else playList([t], t.title); }
let prevView = 'home';
function showView(name, keepTabs) {
  const cur = document.querySelector('.view.active')?.id.replace('view-', '');
  if (name === 'list' && cur && cur !== 'list') prevView = cur;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  if (!keepTabs) document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x.dataset.view === name));
  if (name !== 'karaoke') kkStop();
  if (name !== 'blind' && bt.src) btQuit();
  if (name === 'settings') renderSpPanel();
  if (name === 'now') renderMix();
  if (name === 'home') renderHome();
  window.scrollTo({ top: 0 });
}
function renderSpPanel() {
  const ok = spOK();
  $('#spRedirect').textContent = SP_REDIRECT;
  $('#spCid').value = store.get('spCid', '');
  $('#spSetup').hidden = ok;
  $('#spLoginBtn').hidden = ok; $('#spLogoutBtn').hidden = !ok;
  $('#spStatus').textContent = ok ? `Spotify relié${SP.me?.display_name ? ' en tant que ' + SP.me.display_name : ''}${SP.me?.product && SP.me.product !== 'premium' ? ' — attention : compte non Premium, la lecture ne marchera pas' : ''}.` : 'Cinq minutes, une seule fois :';
}

/* ---------------- Interface ---------------- */
function bind() {
  // Onglets et navigation
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  $('#settingsBtn').onclick = () => showView('settings');
  $('#mini').addEventListener('click', (e) => { if (e.target.closest('#miniPlay')) return togglePause(); showView('now'); });
  // Accueil, recherche, listes
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-it]'); if (b) openList(items[+b.dataset.it]); });
  // Accueil : une ambiance = la musique part tout de suite
  $('#homeVibes').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-vibe]'); if (!b || b.disabled) return;
    ensureCtx();   // pendant le geste : sinon l'iPhone bloque le son
    const v = VIBES[+b.dataset.vibe], all = document.querySelectorAll('#homeVibes .vibe');
    all.forEach((x) => (x.disabled = true)); b.classList.add('loading'); b.textContent = 'Ça arrive…';
    try { const { tracks } = await fetchSource(v); await playList(tracks, v.label, { shuffle: true }); showView('now'); }
    catch { toast('La musique n’a pas pu se charger. Réessaie dans un instant.'); }
    finally { renderHome(); }
  });
  document.querySelectorAll('[data-goview]').forEach((b) => (b.onclick = () => showView(b.dataset.goview)));
  // Préparer une soirée
  const pick = (id, key, conv = (v) => v) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; pForm[key] = conv(b.dataset.v); syncPartyForm(); });
  pick('#pType', 'type'); pick('#pStyle', 'style'); pick('#pDur', 'minutes', Number);
  { const d = new Date(); if (d.getHours() >= 20 || d.getHours() < 4) { const m = Math.ceil((d.getHours() * 60 + d.getMinutes()) / 15) * 15; $('#pStart').value = fmtTime(m).padStart(5, '0'); } }
  $('#pGo').onclick = buildParty;
  $('#partyOut').addEventListener('click', partyClick);
  $('#rubanParty').addEventListener('click', (e) => { const l = e.target.closest('[data-lance]'); if (l) { ensureCtx(); const T = partyTracks().slice(+l.dataset.lance); return playList(T, PARTY_TYPES[party.type]).then(() => showView('now')); } partyClick(e); });
  $('#rubanHome').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-amb]'); if (!b || b.disabled) return; ensureCtx(); const v = VIBES[+b.dataset.amb], dit = b.textContent; b.disabled = true; b.textContent = 'Ça arrive…';
    try { const { tracks } = await fetchSource(v); await playList(tracks, v.label, { shuffle: true }); showView('now'); } catch { toast('La musique n’a pas pu se charger. Réessaie dans un instant.'); } finally { b.disabled = false; b.textContent = dit; }
  });
  $('#partyBack').onclick = () => { renderHome(); showView('home'); };
  $('#homeRows').addEventListener('click', (e) => { const b = e.target.closest('[data-party]'); if (!b) return; party = store.get('parties', [])[+b.dataset.party]; if (party) { renderParty(); showView('party', true); } });
  $('#spConnectGo').onclick = () => (store.get('spCid', '') ? spLogin() : showView('settings'));
  $('#searchQ').addEventListener('input', (e) => doSearch(e.target.value.trim()));
  $('#searchOut').addEventListener('click', (e) => {
    const a = e.target.closest('[data-sa]'); if (a) { const t = searchRes[+a.dataset.sa]; mix.on ? popUp(t, false) : (mix.queue.push({ ...t, user: true }), renderMix(), toast('Ajouté à la file')); return; }
    const r = e.target.closest('[data-st]'); if (r) playOrPop(searchRes[+r.dataset.st]);
  });
  $('#listBack').onclick = () => showView(prevView || 'home');
  $('#listPlay').onclick = () => curList?.tracks.length && playList(curList.tracks, curList.title);
  $('#listShuffle').onclick = () => curList?.tracks.length && playList(curList.tracks, curList.title, { shuffle: true });
  $('#listQueue').onclick = () => { if (!curList?.tracks.length) return; mix.queue.push(...curList.tracks.map((t) => ({ ...t, user: true }))); renderMix(); toast(`${curList.tracks.length} titres ajoutés à la file`); if (!mix.on) startMix(); };
  $('#listTracks').addEventListener('click', (e) => {
    const tr = curList?.tracks || [];
    const a = e.target.closest('[data-la]'); if (a) { const t = tr[+a.dataset.la]; mix.on ? popUp(t, false) : (mix.queue.push({ ...t, user: true }), renderMix(), toast('Ajouté à la file')); return; }
    const r = e.target.closest('[data-lt]'); if (r) { const i = +r.dataset.lt; playList([...tr.slice(i), ...tr.slice(0, i)], curList.title); }
  });
  // Moteur de lecture
  $('#engineSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled || b.dataset.v === engine()) return;
    const was = mix.on; stopMix();
    settings.engine = b.dataset.v; store.set('settings', settings);
    renderEngine(); renderDjMode(); if (was) startMix();
  });
  // Spotify
  $('#spCid').addEventListener('input', (e) => store.set('spCid', e.target.value.trim()));
  $('#spLoginBtn').onclick = spLogin;
  $('#spLogoutBtn').onclick = () => { stopMix(); store.set('spTok', null); Object.assign(SP, { me: null, playlists: [], top: [], topArtists: [], saved: [], loaded: false }); renderSpPanel(); renderHome(); renderEngine(); renderBtSources(); kkRenderSuggest(); toast('Spotify déconnecté'); };
  $('#spCopy').onclick = () => navigator.clipboard?.writeText(SP_REDIRECT).then(() => toast('Adresse copiée'));
  // Mix
  document.querySelectorAll('[data-pop]').forEach((b) => b.addEventListener('click', openSheet));
  $('#sheetClose').onclick = closeSheet;
  $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
  $('#popQuery').addEventListener('input', (e) => doPopSearch(e.target.value.trim()));
  $('#popResults').addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) popUp(popTracks[b.dataset.i], b.dataset.a === 'now'); });
  $('#playBtn').onclick = togglePause;
  $('#likeBtn').onclick = () => likeTrack(mix.cur);
  $('#banBtn').onclick = () => banTrack(mix.cur);
  syncDjInputs(); renderDjMode();
  $('#djPitch').addEventListener('input', (e) => { mix.pitch = 1 + +e.target.value / 100; syncDjInputs(); if (mix.on && mix.eng === 'dj' && mix.deck && !mix.trans) rampRate(mix.deck, mix.pitch, 0.25); });
  $('#djFilt').addEventListener('input', (e) => { mix.fx.filt = +e.target.value; syncDjInputs(); applyFx(); });
  $('#djFilt').addEventListener('dblclick', () => { mix.fx.filt = 0; syncDjInputs(); applyFx(); });
  $('#djBass').addEventListener('input', (e) => { mix.fx.bass = +e.target.value; syncDjInputs(); applyFx(); });
  $('#djEcho').onclick = djEcho;
  const saveS = () => { store.set('settings', settings); syncDjInputs(); renderQueue(); };
  $('#djSync').onclick = () => { settings.tempoSync = !settings.tempoSync; saveS(); };
  $('#djBeat').onclick = () => { settings.onBeat = !settings.onBeat; saveS(); };
  $('#djDur').addEventListener('input', (e) => { settings.duration = +e.target.value; saveS(); });
  $('#djStyle').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { settings.style = b.dataset.v; saveS(); toast('Prochaine transition : ' + (STYLES[b.dataset.v] || 'automatique')); } });
  $('#djReset').onclick = () => { mix.pitch = 1; mix.fx = { filt: 0, bass: 0 }; syncDjInputs(); applyFx(); if (mix.on && mix.eng === 'dj' && mix.deck && !mix.trans) rampRate(mix.deck, 1, 0.4); };
  $('#djToDj').onclick = () => $('#engineSeg [data-v=dj]').click();
  $('#nextBtn').onclick = () => (mix.on ? skipNow() : startMix());
  $('#queue').addEventListener('click', (e) => {
    const up = e.target.dataset.up, rm = e.target.dataset.rm;
    if (up != null) { const [t] = mix.queue.splice(+up, 1); mix.queue.splice(+up - 1, 0, t); }
    if (rm != null) mix.queue.splice(+rm, 1);
    if (up != null || rm != null) { renderQueue(); prefetch(); }
  });
  $('#plImport').onclick = importPlaylist;
  $('#plUrl').addEventListener('keydown', (e) => e.key === 'Enter' && importPlaylist());
  $('#files').addEventListener('change', (e) => { if (e.target.files.length) addFiles(e.target.files); e.target.value = ''; });
  // Blind test
  renderBtSources();
  const seg = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); fn(b.dataset.v); });
  seg('#btMode', (v) => (bt.mode = v));
  seg('#btRounds', (v) => (bt.total = +v));
  seg('#btDur', (v) => (bt.dur = +v));
  $('#btStart').onclick = btStart;
  $('#btListOnly').onclick = btBuildList;
  seg('#btWhere', (v) => { bt.where = v; $('#btDurWrap').hidden = v === 'ext'; $('#btWhereHint').textContent = v === 'ext' ? 'Titres entiers sur ton enceinte (Spotify ou autre). Popmix te donne la liste et t’aide à animer.' : 'Extraits de 30 s joués par Popmix.'; });
  $('#btGame').addEventListener('click', (e) => {
    const t = e.target;
    if (t.id === 'btQuitBtn' || t.id === 'btBack') return btQuit();
    if (t.id === 'btAgain') return bt.ext ? btBuildList() : btStart();
    if (t.id === 'btHost') return btHostStart();
    if (t.id === 'btNewList') return btBuildList();
    if (t.id === 'btCopy') return shareOrCopy('Blind test Popmix', `Blind test Popmix · ${bt.srcLabel}\n\n` + bt.list.map((x, i) => `${i + 1}. ${x.artist} – ${x.title}`).join('\n'));
    if (t.id === 'btSpList') return spPlaylistButton(t, `Blind test Popmix · ${bt.srcLabel}`, `${bt.list.length} titres à deviner, préparés avec Popmix`, bt.list, { view: 'blind' });
    if (t.id === 'btShowAns') return $('.bt-list').classList.toggle('spoil', !t.checked);
    if (t.dataset.btswap != null) return btSwap(+t.dataset.btswap);
    if (t.id === 'btReplay') return btPlay(bt.q.off, bt.dur);
    if (t.id === 'btReveal') return btReveal();
    if (t.dataset.found != null) return btScore(t.dataset.found === '1');
    if (t.id === 'btAddMix') { const tr = bt.q.t; if (!mix.queue.some((x) => x.id === tr.id)) { mix.queue.push({ ...tr, user: true }); renderMix(); } t.disabled = true; t.textContent = 'Ajouté au mix'; }
  });
  // Karaoké
  $('#kkQuery').addEventListener('input', (e) => kkSearch(e.target.value.trim()));
  $('#kkResults').addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    const t = kkTracks[b.dataset.i];
    if (b.dataset.a === 'add') { if (!kk.queue.some((x) => x.id === t.id)) kk.queue.push(t); kkRenderQueue(); toast(`« ${t.title} » ajouté à la file (${kk.queue.length})`); }
    else kkLoad(t);
  });
  $('#kkSuggest').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ks]'); if (!b) return;
    const t = kkSug[+b.dataset.ks];
    if (b.dataset.a === 'add') { if (!kk.queue.some((x) => x.id === t.id)) kk.queue.push({ ...t }); kkRenderQueue(); toast(`« ${t.title} » ajouté à la file (${kk.queue.length})`); }
    else kkLoad({ ...t });
  });
  $('#kkQueue').addEventListener('click', (e) => { const v = e.target.dataset.kq; if (v == null) return; if (v === 'go') return kkNext(); kk.queue.splice(+v, 1); kkRenderQueue(); });
  $('#kkNext').onclick = kkNext;
  kkWhere(kk.ext ? 'ext' : 'here');
  kkRenderSuggest();
  $('#kkWhere').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) kkWhere(b.dataset.v); });
  kkRenderQueue();
  $('#kkFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) kkLoad(fileTrack(f, Date.now())); e.target.value = ''; });
  $('#kkBack').onclick = () => { kkStop(); $('#kkStage').hidden = true; $('#kkPick').hidden = false; };
  $('#kkPlay').onclick = () => { if (!kk.t) return; kk.playing ? kkStop() : kkPlay(kk.pos); kkHint(); };
  $('#kkVocal').onclick = () => { kk.vocal = !kk.vocal; kkApplyVocal(); toast(kk.vocal ? 'Voix réduites (selon le mixage du titre)' : 'Voix d’origine'); };
  $('#kkMinus').onclick = () => { if (kk.offset != null) kk.offset -= 0.5; };
  $('#kkPlus').onclick = () => { if (kk.offset != null) kk.offset += 0.5; };
  $('#kkRecal').onclick = () => { kk.offset = null; kkLast = -1; document.querySelectorAll('.ly').forEach((x) => x.classList.remove('on', 'past')); kkHint(); };
  $('#kkLyrics').addEventListener('click', (e) => {
    const i = e.target.dataset.ly;
    if (i == null) return;
    kk.offset = kk.lines[+i].t - kkPos() + 0.15; kkLast = -1; kkHint();
    if (!kk.playing) kkPlay(kk.pos);
  });
  // Réglages
  const S = (id, key, fmt, conv = (v) => +v) => {
    const el = $(id), out = $(id + 'Out');
    const show = () => out && (out.textContent = fmt(settings[key]));
    if (el.type === 'checkbox') el.checked = settings[key]; else el.value = settings[key];
    show();
    el.addEventListener('input', () => {
      settings[key] = el.type === 'checkbox' ? el.checked : conv(el.value);
      store.set('settings', settings); show();
      if (key === 'volume' && master) master.gain.setTargetAtTime(settings.volume / 100, ctx.currentTime, 0.05);
      if (key === 'style') renderQueue();
    });
  };
  $('#sStyle').innerHTML = `<option value="auto">Automatique (selon tempo, genre et tes retours)</option>` + Object.entries(STYLES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  S('#sDur', 'duration', (v) => v + ' s');
  S('#sStyle', 'style', () => '', (v) => v);
  S('#sSync', 'tempoSync', () => '');
  S('#sShift', 'maxShift', (v) => '±' + v + ' %');
  S('#sBeat', 'onBeat', () => '');
  S('#sVol', 'volume', (v) => v + ' %');
  $('#fbIdeaSend').onclick = () => {
    const v = $('#fbIdea').value.trim(); if (!v) return;
    const list = store.get('feedback', []); list.unshift({ date: new Date().toISOString(), idea: v }); store.set('feedback', list);
    $('#fbIdea').value = ''; renderFeedback(); toast('Idée enregistrée, merci !');
  };
  $('#fbExport').onclick = () => {
    const blob = new Blob([JSON.stringify({ feedback: store.get('feedback', []), learn: store.get('learn', {}), settings }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'popmix-retours.json'; a.click();
  };
  $('#fbReset').onclick = () => { if (confirm('Effacer tes retours et ce que le DJ a appris ?')) { store.set('feedback', []); store.set('learn', {}); renderFeedback(); } };
  $('#aboutBtn').onclick = () => $('#about').showModal();
  // iOS : relancer l'audio au retour dans l'appli
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ctx && ctx.state !== 'running' && !mix.paused) ctx.resume(); });
}

bind();
renderMix();
renderFeedback();
renderHome();
renderSpPanel();
(async () => {
  await spHandleRedirect();
  renderHome(); renderEngine(); renderSpPanel();
  // Retour après une reconnexion Spotify : on rouvre la liste en cours
  const resume = store.get('resume', null);
  if (resume) {
    store.set('resume', null);
    if (resume.view === 'party') { party = store.get('parties', []).find((x) => x.id === resume.id); if (party) { renderParty(); showView('party', true); } }
    if (resume.view === 'blind') { const b = store.get('btList', null); if (b?.list?.length) { bt.list = b.list; bt.pool = b.list; bt.srcLabel = b.label; showView('blind'); btListScreen(); } }
    if (spCanWrite()) toast('C’est bon : touche « Créer la playlist Spotify »');
  }
  if (spOK()) { spLoadLibrary(); spLoadSdk(); }
})();
