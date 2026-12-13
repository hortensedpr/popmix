import { send } from './_dz.js';

// Paroles synchronisées depuis LRCLIB (base ouverte). En production : catalogue sous licence (ex. Musixmatch).
const UA = { 'User-Agent': 'Popmix prototype (https://vercel.com)' };

export default async function handler(req, res) {
  const artist = String(req.query.artist || '').slice(0, 120);
  const title = String(req.query.title || '').replace(/\s*[\(\[].*?[\)\]]\s*/g, ' ').trim().slice(0, 160);
  const duration = parseInt(req.query.duration || '0', 10);
  if (!title) return send(res, 400, { error: 'Titre manquant' });
  try {
    let hit = null;
    const p = new URLSearchParams({ artist_name: artist, track_name: title });
    if (duration) p.set('duration', String(duration));
    const r = await fetch('https://lrclib.net/api/get?' + p, { headers: UA });
    if (r.ok) hit = await r.json();
    if (!hit || !hit.syncedLyrics) {
      const s = await fetch('https://lrclib.net/api/search?' + new URLSearchParams({ q: `${artist} ${title}`.trim() }), { headers: UA });
      if (s.ok) {
        const list = await s.json();
        hit = list.find((x) => x.syncedLyrics) || list[0] || hit;
      }
    }
    if (!hit) return send(res, 404, { error: 'Pas de paroles trouvées' });
    send(res, 200, { synced: hit.syncedLyrics || '', plain: hit.plainLyrics || '', source: 'LRCLIB' }, 's-maxage=86400');
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
