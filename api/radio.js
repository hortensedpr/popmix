import { dz, mapTrack, send } from './_dz.js';

// Titres dans la même veine qu'un artiste (par ?artist=ID Deezer ou ?name=nom) :
// radio de l'artiste + ses titres phares + ceux de quelques artistes proches.
export default async function handler(req, res) {
  try {
    let id = parseInt(req.query.artist || '', 10);
    const name = String(req.query.name || '').trim().slice(0, 100);
    if (!id && name) {
      const s = await dz('/search/artist?limit=1&q=' + encodeURIComponent(name));
      id = s.data?.[0]?.id;
    }
    if (!id) return send(res, 404, { error: 'Artiste introuvable' });
    const [radio, top, rel] = await Promise.all([
      dz(`/artist/${id}/radio?limit=50`).catch(() => ({ data: [] })),
      dz(`/artist/${id}/top?limit=10`).catch(() => ({ data: [] })),
      dz(`/artist/${id}/related?limit=5`).catch(() => ({ data: [] })),
    ]);
    const relTops = await Promise.allSettled((rel.data || []).slice(0, 5).map((a) => dz(`/artist/${a.id}/top?limit=5`)));
    const all = [...(top.data || []), ...(radio.data || [])];
    for (const r of relTops) if (r.status === 'fulfilled') all.push(...(r.value.data || []));
    const seen = new Set(), tracks = [];
    for (const t of all) { const m = mapTrack(t); if (m && !seen.has(m.id)) { seen.add(m.id); tracks.push(m); } }
    send(res, 200, { artistId: id, tracks });
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
