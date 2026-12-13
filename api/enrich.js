import { dz, send } from './_dz.js';

// Fiche « énergie » de titres pour construire une soirée à partir de la bibliothèque Spotify :
// tempo, volume (gain), popularité, année et genre, pris sur Deezer (par ISRC, id Deezer ou recherche).
// POST { items: [{ k, isrc, dzId, q }], genre: true|false } → { out: { k: {...} } }

const albums = new Map(); // genres d'album gardés tant que l'instance tourne
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function one(it, withGenre) {
  let t = null;
  if (it.dzId) t = await dz('/track/' + parseInt(it.dzId, 10)).catch(() => null);
  if (!t && it.isrc) t = await dz('/track/isrc:' + String(it.isrc).replace(/[^A-Za-z0-9]/g, '')).catch(() => null);
  if (!t && it.q) {
    const s = await dz('/search?limit=1&q=' + encodeURIComponent(String(it.q).slice(0, 160))).catch(() => null);
    const f = s?.data?.[0];
    if (f) t = await dz('/track/' + f.id).catch(() => null);
  }
  if (!t || !t.id) return null;
  let genre = '';
  if (withGenre && t.album?.id) {
    if (!albums.has(t.album.id)) {
      const a = await dz('/album/' + t.album.id).catch(() => null);
      albums.set(t.album.id, (a?.genres?.data || []).map((g) => g.name).join(', '));
    }
    genre = albums.get(t.album.id);
  }
  return {
    dzId: t.id, bpm: t.bpm || 0, gain: t.gain || 0, rank: t.rank || 0,
    year: parseInt((t.release_date || t.album?.release_date || '').slice(0, 4), 10) || 0,
    genre, preview: t.preview || '', cover: t.album?.cover_medium || '', isrc: t.isrc || '',
    artistId: t.artist?.id || null, duration: t.duration || 0,
  };
}

export default async function handler(req, res) {
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const items = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
    const withGenre = !!body.genre;
    const step = withGenre ? 4 : 7; // quota Deezer : environ 50 appels toutes les 5 secondes
    const out = {};
    for (let i = 0; i < items.length; i += step) {
      await Promise.all(items.slice(i, i + step).map(async (it) => { const r = await one(it, withGenre).catch(() => null); if (r) out[it.k] = r; }));
      if (i + step < items.length) await sleep(1000);
    }
    send(res, 200, { out }, 'no-store');
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
