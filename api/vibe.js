import { send } from './_dz.js';

// « Ce qui va ensemble » pour une liste de titres, à partir de données ouvertes :
//  - identifiant MusicBrainz de référence du morceau (MBID), retrouvé par artiste et titre ;
//  - ListenBrainz : tags (genre, ambiance) et morceaux que les auditeurs écoutent dans la même session.
// POST { items: [{ k, isrc, artist, title }] } → { out: { k: { mbid, tags: {tag: poids}, sim: [[titre, artiste, score]] } } }

const UA = 'Popmix/1.0 (https://popmix-hortensedpr.vercel.app)';
const LB = 'https://labs.api.listenbrainz.org';
const ALG = 'session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30_top_n_listeners_1000';

async function call(url, body) {
  const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(url.split('?')[0] + ' ' + r.status);
  return r.json();
}
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export default async function handler(req, res) {
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    // Lecture simple pour vérifier : GET /api/vibe?artist=..&title=..
    if (req.method === 'GET' && req.query.title) body.items = [{ k: 'q', artist: req.query.artist || '', title: req.query.title }];
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 60);
    const out = {};

    // 1) Identifiant de référence du morceau (celui qu'utilise ListenBrainz) par artiste + titre, en un seul appel groupé
    const tidy = (t) => String(t || '').replace(/\s*[([].*?[)\]]/g, '').replace(/\s+-\s+.*$/, '').trim();
    const keyMbid = new Map();
    for (const part of chunks(items, 50)) {
      const rows = await call(LB + '/acr-lookup/json', part.map((it) => ({ artist_credit_name: String(it.artist || ''), recording_name: tidy(it.title) }))).catch(() => []);
      for (const r of rows || []) { const it = part[r.index]; if (it && r.recording_mbid) keyMbid.set(it.k, r.recording_mbid); }
    }
    const all = [...new Set(keyMbid.values())];
    if (!all.length) return send(res, 200, { out }, 'no-store');

    // 2) Tags et 3) morceaux écoutés ensemble (ListenBrainz), en parallèle
    const tags = new Map(), sim = new Map();
    const W = { recording: 1, 'release-group': 0.7, artist: 0.5 };
    await Promise.all([
      ...chunks(all, 50).map(async (part) => {
        const rows = await call(LB + '/bulk-tag-lookup/json', part.map((m) => ({ recording_mbid: m }))).catch(() => []);
        for (const r of rows || []) {
          const t = tags.get(r.recording_mbid) || {};
          const tag = String(r.tag || '').toLowerCase().trim();
          if (tag) t[tag] = (t[tag] || 0) + (r.tag_count || 1) * (W[r.source] || 0.5);
          tags.set(r.recording_mbid, t);
        }
      }),
      ...chunks(all, 20).map(async (part) => {
        const rows = await call(LB + '/similar-recordings/json', [{ recording_mbids: part, algorithm: ALG }]).catch(() => []);
        for (const r of rows || []) {
          const l = sim.get(r.reference_mbid) || [];
          l.push([r.recording_name, r.artist_credit_name, r.score || 1]);
          sim.set(r.reference_mbid, l);
        }
      }),
    ]);

    for (const [k, m] of keyMbid) {
      const t = tags.get(m) || {};
      const top = Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, 14);
      const mx = top[0]?.[1] || 1;
      out[k] = {
        mbid: m,
        tags: Object.fromEntries(top.map(([g, v]) => [g, Math.round((v / mx) * 100) / 100])),
        sim: (sim.get(m) || []).sort((a, b) => b[2] - a[2]).slice(0, 30),
      };
    }
    send(res, 200, { out }, 'no-store');
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
