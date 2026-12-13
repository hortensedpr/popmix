import { dz, mapTrack, send } from './_dz.js';

// Détails d'un titre Deezer : par ?id=, par ?isrc= (pour retrouver un titre Spotify) ou par ?q= (titre + artiste).
// Renvoie aussi le BPM Deezer (souvent absent), le genre de l'album et un extrait à jour.
export default async function handler(req, res) {
  try {
    let t;
    const id = parseInt(req.query.id || '', 10);
    const isrc = String(req.query.isrc || '').replace(/[^A-Za-z0-9]/g, '');
    const q = String(req.query.q || '').trim().slice(0, 160);
    if (id) t = await dz('/track/' + id);
    else if (isrc) t = await dz('/track/isrc:' + isrc).catch(() => null);
    if (!t && q) {
      const s = await dz('/search?limit=3&q=' + encodeURIComponent(q));
      const first = (s.data || []).find((x) => x.preview);
      if (first) t = await dz('/track/' + first.id);
    }
    if (!t || !t.preview) return send(res, 404, { error: 'Titre introuvable sur Deezer' });
    let genre = '';
    if (t.album?.id) {
      const a = await dz('/album/' + t.album.id).catch(() => null);
      genre = a?.genres?.data?.[0]?.name || '';
    }
    send(res, 200, { ...mapTrack(t), bpm: t.bpm || 0, gain: t.gain || 0, genre }, 's-maxage=600');
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
