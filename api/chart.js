import { dz, mapTrack, send } from './_dz.js';

// Sources de musique :
//  ?genre=ID  -> classement Deezer d'un genre (0 = tous genres), pour la France (serveur à Paris).
//  ?q=texte   -> les 3 playlists Deezer les plus pertinentes pour ce thème (éditoriales Deezer en priorité), fusionnées.
async function themed(q) {
  const s = await dz('/search/playlist?limit=40&q=' + encodeURIComponent(q));
  const list = (s.data || []).filter((p) => (p.nb_tracks || 0) >= 25);
  const editorial = list.filter((p) => /deezer/i.test(p.user?.name || ''));
  const picks = [...editorial, ...list.filter((p) => !editorial.includes(p))].slice(0, 3);
  if (!picks.length) throw new Error('Aucune playlist trouvée pour ' + q);
  const lists = await Promise.allSettled(picks.map((p) => dz(`/playlist/${p.id}/tracks?limit=150`)));
  const seen = new Set(), tracks = [];
  for (const l of lists) if (l.status === 'fulfilled') for (const t of l.value.data || []) {
    const m = mapTrack(t); const key = m && (m.artist + '|' + m.title).toLowerCase();
    if (m && !seen.has(key)) { seen.add(key); tracks.push(m); }
  }
  return { tracks, title: picks[0].title, playlists: picks.map((p) => p.title) };
}

export default async function handler(req, res) {
  try {
    const q = String(req.query.q || '').trim().slice(0, 80);
    if (q) return send(res, 200, await themed(q), 's-maxage=3600');
    const g = parseInt(req.query.genre || '0', 10) || 0;
    const j = await dz(`/chart/${g}/tracks?limit=100`);
    send(res, 200, { tracks: (j.data || []).map(mapTrack).filter(Boolean) }, 's-maxage=1800');
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
