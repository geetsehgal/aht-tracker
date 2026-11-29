// AHT Tracker API — Cloudflare Worker + D1 (free tier).
// Secret required: API_TOKEN (set in Cloudflare dashboard). Binding: DB (D1).
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
};
const json = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS active (slot TEXT PRIMARY KEY, type TEXT, start INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS interactions (id TEXT PRIMARY KEY, type TEXT, start INTEGER, end INTEGER, secs REAL, day TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_int_start ON interactions(start)'),
  ]);
  ready = true;
}

const okType = (t) => t === 'chat' || t === 'email';
const okId = (s) => typeof s === 'string' && s.length > 0 && s.length <= 64;
const num = (n) => typeof n === 'number' && Number.isFinite(n);

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (new URL(req.url).pathname === '/api/ping')
  return json({ ok: true, tokenSet: !!env.API_TOKEN, tokenLength: env.API_TOKEN ? env.API_TOKEN.length : 0, hasDB: !!env.DB });
    // Diagnostic: open in a browser to check setup. Reveals only whether the secret exists and its length.
    if (new URL(req.url).pathname === '/api/ping')
      return json({ ok: true, tokenSet: !!env.API_TOKEN, tokenLength: env.API_TOKEN ? env.API_TOKEN.length : 0, hasDB: !!env.DB });
    if (!env.API_TOKEN || req.headers.get('Authorization') !== 'Bearer ' + env.API_TOKEN)
      return json({ error: 'unauthorized' }, 401);

    const db = env.DB;
    await init(db);
    const url = new URL(req.url);
    const p = url.pathname;
    let body = null;
    if (req.method === 'POST' || req.method === 'PUT') {
      try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    }

    // Full state; also enforces the 30-day retention.
    if (p === '/api/state' && req.method === 'GET') {
      const cutoff = Date.now() - 30 * 864e5;
      await db.prepare('DELETE FROM interactions WHERE start < ?').bind(cutoff).run();
      const [s, a, i] = await db.batch([
        db.prepare("SELECT v FROM settings WHERE k = 'slots'"),
        db.prepare('SELECT slot, type, start FROM active'),
        db.prepare('SELECT id, type, start, end, secs, day FROM interactions ORDER BY start DESC LIMIT 5000'),
      ]);
      let slots = null;
      if (s.results.length) { try { slots = JSON.parse(s.results[0].v); } catch {} }
      return json({ slots, active: a.results, interactions: i.results });
    }

    if (p === '/api/slots' && req.method === 'PUT') {
      const sl = body && body.slots;
      if (!Array.isArray(sl) || sl.length > 50 || !sl.every((x) => x && okId(x.id) && okType(x.type)))
        return json({ error: 'invalid slots' }, 400);
      const clean = sl.map((x) => ({ id: x.id, type: x.type }));
      await db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('slots', ?)").bind(JSON.stringify(clean)).run();
      return json({ ok: true });
    }

    if (p === '/api/start' && req.method === 'POST') {
      if (!body || !okId(body.slot) || !okType(body.type) || !num(body.start)) return json({ error: 'invalid' }, 400);
      await db.prepare('INSERT OR REPLACE INTO active (slot, type, start) VALUES (?, ?, ?)')
        .bind(body.slot, body.type, body.start).run();
      return json({ ok: true });
    }

    if (p === '/api/complete' && req.method === 'POST') {
      const b = body;
      if (!b || !okId(b.id) || !okId(b.slot) || !okType(b.type) || !num(b.start) || !num(b.end) || !num(b.secs) ||
          typeof b.day !== 'string' || b.day.length > 10) return json({ error: 'invalid' }, 400);
      await db.batch([
        db.prepare('INSERT OR REPLACE INTO interactions (id, type, start, end, secs, day) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(b.id, b.type, b.start, b.end, b.secs, b.day),
        db.prepare('DELETE FROM active WHERE slot = ?').bind(b.slot),
      ]);
      return json({ ok: true });
    }

    let m;
    if ((m = p.match(/^\/api\/active\/(.+)$/)) && req.method === 'DELETE') {
      await db.prepare('DELETE FROM active WHERE slot = ?').bind(decodeURIComponent(m[1])).run();
      return json({ ok: true });
    }
    if ((m = p.match(/^\/api\/interaction\/(.+)$/)) && req.method === 'DELETE') {
      await db.prepare('DELETE FROM interactions WHERE id = ?').bind(decodeURIComponent(m[1])).run();
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
  },
};
