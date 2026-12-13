// Relais des extraits audio Deezer, pour que l'appli puisse les analyser (tempo, temps forts).
export default async function handler(req, res) {
  let u;
  try {
    u = new URL(String(req.query.url || ''));
  } catch {
    return res.status(400).json({ error: 'URL invalide' });
  }
  if (u.protocol !== 'https:' || !/(^|\.)dzcdn\.net$/.test(u.hostname)) {
    return res.status(400).json({ error: 'Source non autorisée' });
  }
  try {
    const r = await fetch(u.toString());
    if (!r.ok) return res.status(502).json({ error: 'Extrait indisponible (' + r.status + ')' });
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', r.headers.get('content-type') || 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, s-maxage=3600, max-age=3600');
    res.status(200).send(buf);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
}
