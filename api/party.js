import { dz, mapTrack, send } from './_dz.js';

// Prépare une soirée : une suite de phases d'énergie (accueil, groove, tubes, dancefloor, redescente),
// remplie à partir de playlists Deezer choisies selon la couleur musicale, puis ordonnée par tempo.
//   ?type=dansante&style=mix&minutes=180

const LEVELS = { 1: 'Accueil tranquille', 2: 'Ça groove', 3: 'Les tubes', 4: 'Dancefloor', 5: 'Redescente' };

const TYPES = {
  apero: [[1, 0.35], [2, 0.4], [3, 0.25]],
  diner: [[1, 0.45], [2, 0.4], [5, 0.15]],
  dansante: [[2, 0.15], [3, 0.25], [4, 0.45], [5, 0.15]],
  anniv: [[2, 0.2], [3, 0.4], [4, 0.3], [5, 0.1]],
  afterwork: [[1, 0.3], [2, 0.45], [3, 0.25]],
  before: [[2, 0.2], [3, 0.4], [4, 0.4]],
};

const STYLES = {
  mix: { 1: ['apéro chill', 'chill hits'], 2: ['feel good', 'good vibes'], 3: ['tubes soirée', 'hits soirée'], 4: ['dancefloor', 'tubes à danser'], 5: ['fin de soirée', 'chill hits'] },
  pop: { 1: ['pop acoustique', 'chill pop'], 2: ['pop feel good', 'feel good'], 3: ['pop hits', 'tubes du moment'], 4: ['dance pop', 'dancefloor'], 5: ['ballades pop', 'fin de soirée'] },
  rap: { 1: ['rap chill', 'rnb chill'], 2: ['rnb soirée', 'rap groove'], 3: ['rap français hits', 'rap fr'], 4: ['rap soirée', 'afro trap'], 5: ['rnb love', 'rap chill'] },
  electro: { 1: ['deep house chill', 'lounge'], 2: ['house groove', 'nu disco'], 3: ['house hits', 'electro hits'], 4: ['electro dancefloor', 'edm party'], 5: ['chill electro', 'deep house'] },
  retro: { 1: ['chill années 80 90', 'soul classics'], 2: ['funk disco', 'disco hits'], 3: ['hits années 80', 'hits années 90'], 4: ['hits années 2000', 'dance années 90'], 5: ['slows années 80', 'love songs classics'] },
  latino: { 1: ['bossa nova', 'latin chill'], 2: ['afro chill', 'afrobeats'], 3: ['latino hits', 'hits latino'], 4: ['reggaeton party', 'afro hits'], 5: ['afro love', 'latin chill'] },
  fr: { 1: ['chanson française douce', 'nouvelle scène française'], 2: ['variété française', 'pop française'], 3: ['tubes français', 'hits français'], 4: ['soirée française', 'tubes dansants français'], 5: ['chanson française romantique', 'chanson française douce'] },
};

const cache = new Map(); // 5 min au plus : les liens d'extraits Deezer expirent vite
async function themed(q) {
  const hit = cache.get(q);
  if (hit && Date.now() - hit.at < 300e3) return hit.tracks;
  const s = await dz('/search/playlist?limit=30&q=' + encodeURIComponent(q));
  const list = (s.data || []).filter((p) => (p.nb_tracks || 0) >= 20);
  const editorial = list.filter((p) => /deezer/i.test(p.user?.name || ''));
  const picks = [...editorial, ...list.filter((p) => !editorial.includes(p))].slice(0, 2);
  const lists = await Promise.allSettled(picks.map((p) => dz(`/playlist/${p.id}/tracks?limit=100`)));
  const tracks = lists.flatMap((l) => (l.status === 'fulfilled' ? (l.value.data || []).map(mapTrack).filter(Boolean) : []));
  cache.set(q, { at: Date.now(), tracks });
  return tracks;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Pas de remix, reprises, versions live ou ralenties : on veut les versions que tout le monde connaît.
const BAD = /remix|\bversion|inversions|(?<!radio )\bedit\b|\bmix\)|\blive\b|acoustic|acoustique|\bcover\b|karaok|instrumental|sped up|slowed|rework|bootleg|medley/i;
const clean = (list) => { const ok = list.filter((t) => !BAD.test(t.title)); const known = ok.filter((t) => t.rank >= 300000); return known.length >= 25 ? known : ok; };
const keyOf = (t) => (t.artist + '|' + t.title).toLowerCase().replace(/\s*[([].*?[)\]]/g, '').trim();

export default async function handler(req, res) {
  try {
    const type = TYPES[req.query.type] ? req.query.type : 'dansante';
    const style = STYLES[req.query.style] ? req.query.style : 'mix';
    const minutes = Math.max(30, Math.min(360, parseInt(req.query.minutes || '180', 10) || 180));
    const reserve = Math.max(0, Math.min(0.6, parseFloat(req.query.reserve || '0') || 0)); // part laissée aux titres de la personne
    const plan = TYPES[type];

    // 1) Candidats par niveau d'énergie
    const levels = [...new Set(plan.map((p) => p[0]))];
    const pools = {};
    await Promise.all(levels.map(async (lv) => {
      const [q1, q2] = STYLES[style][lv];
      let tracks = await themed(q1).catch(() => []);
      if (tracks.length < 40) tracks = tracks.concat(await themed(q2).catch(() => []));
      if (tracks.length < 25 && style !== 'mix') tracks = tracks.concat(await themed(STYLES.mix[lv][0]).catch(() => []));
      pools[lv] = clean(tracks);
    }));

    // 2) Sélection : des titres connus, variés, sans doublon ni artiste répété dans toute la soirée
    const seen = new Set(), perArtist = new Map();
    const phases = plan.map(([lv, share]) => {
      const n = Math.max(2, Math.round((share * minutes * 60 * (1 - reserve)) / 205));
      const pool = pools[lv].filter((t) => !seen.has(keyOf(t)));
      const sorted = [...pool].sort((a, b) => b.rank - a.rank);
      const top = sorted.slice(0, Math.max(n * 3, 30));
      for (let i = top.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [top[i], top[j]] = [top[j], top[i]]; }
      const picked = [];
      for (const t of [...top, ...sorted.slice(top.length)]) {
        if (picked.length >= n) break;
        const k = keyOf(t), a = t.artist.toLowerCase();
        if (seen.has(k) || (perArtist.get(a) || 0) >= 1) continue;
        seen.add(k); perArtist.set(a, (perArtist.get(a) || 0) + 1); picked.push(t);
      }
      return { level: lv, label: LEVELS[lv], share, tracks: picked };
    });
    // Titres de rechange pour remplacer un son qui ne plaît pas
    phases.forEach((p) => { p.spare = pools[p.level].filter((t) => !seen.has(keyOf(t)) && !perArtist.has(t.artist.toLowerCase())).sort((a, b) => b.rank - a.rank).slice(0, 25); });

    // 3) Tempo et ISRC depuis la fiche Deezer de chaque titre (quota Deezer : on y va par petits paquets)
    // fast=1 : l'appli mesure elle-même le tempo sur l'extrait, inutile d'attendre ici
    const all = req.query.fast ? [] : phases.flatMap((p) => p.tracks);
    for (let i = 0; i < all.length; i += 8) {
      await Promise.all(all.slice(i, i + 8).map(async (t) => {
        const d = await dz('/track/' + t.dzId).catch(() => null);
        if (d) { t.bpm = d.bpm || 0; t.isrc = d.isrc || ''; t.gain = d.gain || 0; }
      }));
      if (i + 8 < all.length) await sleep(1000);
    }

    // 4) Ordre dans chaque phase : le tempo monte, sauf en redescente où il baisse
    phases.forEach((p) => {
      const known = p.tracks.filter((t) => t.bpm > 60).sort((a, b) => a.bpm - b.bpm);
      const unknown = p.tracks.filter((t) => !(t.bpm > 60));
      const out = [...known];
      unknown.forEach((t, i) => out.splice(Math.round(((i + 0.5) / unknown.length) * out.length), 0, t));
      p.tracks = p.level === 5 ? out.reverse() : out;
    });

    send(res, 200, { type, style, minutes, phases }, 'no-store');
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
