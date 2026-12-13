import { dz, mapTrack, send } from './_dz.js';

// Import d'une playlist publique Deezer, ou Spotify (titres retrouvés sur Deezer).
// Spotify nécessite SPOTIFY_CLIENT_ID et SPOTIFY_CLIENT_SECRET dans les variables d'environnement Vercel.
async function spotifyTracks(id) {
  const cid = process.env.SPOTIFY_CLIENT_ID, sec = process.env.SPOTIFY_CLIENT_SECRET;
  if (!cid || !sec) {
    const e = new Error("L'import Spotify n'est pas encore branché (clés Spotify à ajouter). Les playlists Deezer marchent déjà.");
    e.status = 501;
    throw e;
  }
  const tok = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(cid + ':' + sec).toString('base64') },
    body: 'grant_type=client_credentials',
  }).then((r) => r.json());
  const r = await fetch(`https://api.spotify.com/v1/playlists/${id}/tracks?limit=40&fields=items(track(name,artists(name)))`, {
    headers: { Authorization: 'Bearer ' + tok.access_token },
  });
  if (!r.ok) throw Object.assign(new Error('Playlist Spotify inaccessible (' + r.status + ')'), { status: 502 });
  const items = (await r.json()).items || [];
  const found = await Promise.allSettled(
    items.slice(0, 40).map(async ({ track }) => {
      if (!track) return null;
      const q = `artist:"${track.artists?.[0]?.name || ''}" track:"${track.name}"`;
      const j = await dz('/search?limit=1&q=' + encodeURIComponent(q));
      return mapTrack(j.data?.[0]);
    })
  );
  return found.map((f) => (f.status === 'fulfilled' ? f.value : null)).filter(Boolean);
}

export default async function handler(req, res) {
  let url = String(req.query.url || '').trim();
  if (!url) return send(res, 400, { error: 'Lien manquant' });
  try {
    if (/link\.deezer\.com|deezer\.page\.link/.test(url)) {
      const r = await fetch(url, { redirect: 'follow' });
      url = r.url;
    }
    const sp = url.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\/([A-Za-z0-9]+)/);
    if (sp) return send(res, 200, { tracks: await spotifyTracks(sp[1]), source: 'Spotify' });
    const m = url.match(/deezer\.com\/(?:[a-z]{2}\/)?playlist\/(\d+)/) || url.match(/^(\d{4,})$/);
    if (!m) return send(res, 400, { error: 'Colle un lien de playlist Deezer ou Spotify' });
    const j = await dz(`/playlist/${m[1]}/tracks?limit=150`);
    send(res, 200, { tracks: (j.data || []).map(mapTrack).filter(Boolean), source: 'Deezer' });
  } catch (e) {
    send(res, e.status || 502, { error: e.message });
  }
}
