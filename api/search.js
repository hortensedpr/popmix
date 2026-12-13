import { dz, mapTrack, send } from './_dz.js';

export default async function handler(req, res) {
  const q = String(req.query.q || '').trim().slice(0, 120);
  if (!q) return send(res, 400, { error: 'Recherche vide' });
  try {
    const j = await dz('/search?limit=25&q=' + encodeURIComponent(q));
    send(res, 200, { tracks: (j.data || []).map(mapTrack).filter(Boolean) });
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
