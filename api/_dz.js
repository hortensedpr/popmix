// Outils partagés : appels à l'API publique Deezer et format commun des titres.
export async function dz(path) {
  const r = await fetch('https://api.deezer.com' + path, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('Deezer ' + r.status);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'Erreur Deezer');
  return j;
}

export const mapTrack = (t) =>
  t && t.preview
    ? {
        id: 'dz' + t.id,
        dzId: t.id,
        title: t.title_short || t.title,
        artist: t.artist?.name || '',
        artistId: t.artist?.id || null,
        cover: t.album?.cover_medium || t.album?.cover || '',
        preview: t.preview,
        duration: t.duration || 0,
        rank: t.rank || 0,
        bpm: t.bpm || 0,
        isrc: t.isrc || '',
      }
    : null;

export function send(res, status, body, cache = 's-maxage=300, stale-while-revalidate=600') {
  res.setHeader('Cache-Control', status === 200 ? cache : 'no-store');
  res.status(status).json(body);
}
