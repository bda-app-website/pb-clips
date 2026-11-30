// PB Studio server: accounts (name + PIN), clip progress sync, finished video storage, team brand kit.
// Bindings needed in Cloudflare Pages > Settings > Bindings:
//   DB    = D1 database   (accounts, clips, progress)
//   FILES = KV namespace  (finished reel videos, kept for 60 days)

const CHUNK_TTL = 60 * 24 * 3600;           // finished videos kept 60 days
const SESSION_DAYS = 180;
let ready = false;

const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const err = (m, s = 400) => json({ error: m }, s);
const now = () => Date.now();
const rid = (n = 16) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');

async function init(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT UNIQUE NOT NULL, pin_hash TEXT NOT NULL, salt TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'youth', fails INTEGER DEFAULT 0, lock_until INTEGER DEFAULT 0, created INTEGER, last_seen INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created INTEGER, expires INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, file_name TEXT, duration REAL, progress INTEGER DEFAULT 0, status TEXT DEFAULT 'editing', steps TEXT, thumb TEXT, data TEXT, export_id TEXT, export_size INTEGER, export_at INTEGER, created INTEGER, updated INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS exports (id TEXT PRIMARY KEY, project_id TEXT, user_id TEXT, name TEXT, size INTEGER, chunks INTEGER, done INTEGER DEFAULT 0, created INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS music (id TEXT PRIMARY KEY, name TEXT, mood TEXT, size INTEGER, mime TEXT, created INTEGER)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_proj_user ON projects(user_id)`),
  ]);
  for (const c of ['user_id TEXT', 'uname TEXT']) { try { await env.DB.prepare('ALTER TABLE music ADD COLUMN ' + c).run(); } catch (e) { /* already there */ } }
  ready = true;
}

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 20000 }, key, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const nameKey = n => n.trim().toLowerCase().replace(/\s+/g, ' ');
const pubUser = u => ({ id: u.id, name: u.name, role: u.role });

async function auth(request, env, url) {
  const h = request.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (url.searchParams.get('t') || '');
  if (!token) return null;
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE token=?').bind(token).first();
  if (!s || s.expires < now()) return null;
  const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(s.user_id).first();
  if (!u) return null;
  if (!u.last_seen || now() - u.last_seen > 300000) await env.DB.prepare('UPDATE users SET last_seen=? WHERE id=?').bind(now(), u.id).run();
  return u;
}
async function newSession(env, u) {
  const token = rid(24);
  await env.DB.prepare('INSERT INTO sessions (token,user_id,created,expires) VALUES (?,?,?,?)').bind(token, u.id, now(), now() + SESSION_DAYS * 864e5).run();
  return { token, user: pubUser(u) };
}
const liteProject = p => ({ id: p.id, user_id: p.user_id, title: p.title, file_name: p.file_name, duration: p.duration, progress: p.progress, status: p.status, steps: p.steps ? JSON.parse(p.steps) : {}, thumb: p.thumb, export_id: p.export_id, export_size: p.export_size, export_at: p.export_at, created: p.created, updated: p.updated });

export async function onRequest(ctx) {
  const { request, env } = ctx;
  if (!env.DB) return err('Server not set up: add a D1 database binding named DB in Cloudflare Pages settings.', 500);
  try { await init(env); } catch (e) { return err('Database error: ' + e.message, 500); }
  const url = new URL(request.url);
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const M = request.method;
  const body = async () => { try { return await request.json(); } catch { return {}; } };

  // ---- public ----
  if (parts[0] === 'status') {
    const a = await env.DB.prepare("SELECT COUNT(*) c FROM users WHERE role='admin'").first();
    return json({ ok: true, hasAdmin: a.c > 0, files: !!env.FILES });
  }
  if (parts[0] === 'signup' && M === 'POST') {
    const { name = '', pin = '', admin = false } = await body();
    if (name.trim().length < 2 || name.trim().length > 40) return err('Please enter your name (2 to 40 letters).');
    if (!/^\d{4,6}$/.test(pin)) return err('PIN must be 4 to 6 digits.');
    const hasAdmin = (await env.DB.prepare("SELECT COUNT(*) c FROM users WHERE role='admin'").first()).c > 0;
    if (admin && hasAdmin) return err('An admin already exists. Ask the admin to make you an admin.', 403);
    const k = nameKey(name);
    if (await env.DB.prepare('SELECT id FROM users WHERE name_key=?').bind(k).first()) return err('This name is already taken. Add your surname or initial.', 409);
    const salt = rid(8), u = { id: rid(8), name: name.trim(), name_key: k, role: admin ? 'admin' : 'youth' };
    await env.DB.prepare('INSERT INTO users (id,name,name_key,pin_hash,salt,role,created,last_seen) VALUES (?,?,?,?,?,?,?,?)').bind(u.id, u.name, k, await hashPin(pin, salt), salt, u.role, now(), now()).run();
    return json(await newSession(env, u));
  }
  if (parts[0] === 'login' && M === 'POST') {
    const { name = '', pin = '' } = await body();
    const u = await env.DB.prepare('SELECT * FROM users WHERE name_key=?').bind(nameKey(name)).first();
    if (!u) return err('No account with this name. Check the spelling or create an account.', 404);
    if (u.lock_until > now()) return err(`Too many wrong PINs. Try again in ${Math.ceil((u.lock_until - now()) / 60000)} min, or ask the admin to reset your PIN.`, 429);
    if (await hashPin(String(pin), u.salt) !== u.pin_hash) {
      const f = (u.fails || 0) + 1;
      await env.DB.prepare('UPDATE users SET fails=?, lock_until=? WHERE id=?').bind(f >= 5 ? 0 : f, f >= 5 ? now() + 10 * 60000 : 0, u.id).run();
      return err(f >= 5 ? 'Too many wrong PINs. Locked for 10 minutes.' : `Wrong PIN (${5 - f} tries left).`, 401);
    }
    await env.DB.prepare('UPDATE users SET fails=0, lock_until=0, last_seen=? WHERE id=?').bind(now(), u.id).run();
    return json(await newSession(env, u));
  }

  // ---- signed in ----
  const me = await auth(request, env, url);
  if (!me) return err('Please sign in again.', 401);
  const isAdmin = me.role === 'admin';

  if (parts[0] === 'me') return json({ user: pubUser(me) });
  if (parts[0] === 'logout' && M === 'POST') { const t = (request.headers.get('authorization') || '').slice(7); await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(t).run(); return json({ ok: true }); }

  // team brand kit
  if (parts[0] === 'brand') {
    if (M === 'GET') { const r = await env.DB.prepare("SELECT v FROM kv WHERE k='brand'").first(); return json({ brand: r ? JSON.parse(r.v) : null }); }
    if (M === 'PUT') { if (!isAdmin) return err('Only the admin can publish the brand kit.', 403); const b = await request.text(); if (b.length > 1.9e6) return err('Brand kit too large: remove an uploaded logo.'); await env.DB.prepare("INSERT INTO kv (k,v) VALUES ('brand',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(b).run(); return json({ ok: true }); }
  }

  // projects
  if (parts[0] === 'projects') {
    const id = parts[1];
    if (!id && M === 'GET') { const r = await env.DB.prepare('SELECT * FROM projects WHERE user_id=? ORDER BY updated DESC').bind(me.id).all(); return json({ projects: r.results.map(liteProject) }); }
    if (!id) return err('Missing id');
    const p = await env.DB.prepare('SELECT * FROM projects WHERE id=?').bind(id).first();
    if (M === 'GET') { if (!p || (p.user_id !== me.id && !isAdmin)) return err('Not found', 404); return json({ project: { ...liteProject(p), data: p.data ? JSON.parse(p.data) : null } }); }
    if (M === 'PUT') {
      if (p && p.user_id !== me.id) return err('This clip belongs to someone else.', 403);
      const b = await body(); const data = JSON.stringify(b.data || {}); if (data.length > 900000) return err('Project too large');
      const thumb = typeof b.thumb === 'string' && b.thumb.length < 120000 ? b.thumb : (p?.thumb || null);
      await env.DB.prepare(`INSERT INTO projects (id,user_id,title,file_name,duration,progress,status,steps,thumb,data,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title,file_name=excluded.file_name,duration=excluded.duration,progress=excluded.progress,status=CASE WHEN projects.status='done' AND excluded.status='editing' AND projects.export_id IS NOT NULL THEN 'done' ELSE excluded.status END,steps=excluded.steps,thumb=excluded.thumb,data=excluded.data,updated=excluded.updated`)
        .bind(id, me.id, String(b.title || 'Untitled').slice(0, 120), String(b.file_name || '').slice(0, 200), +b.duration || 0, Math.round(+b.progress || 0), b.status === 'done' ? 'done' : 'editing', JSON.stringify(b.steps || {}), thumb, data, p?.created || now(), now()).run();
      return json({ ok: true, updated: now() });
    }
    if (M === 'DELETE') {
      if (!p) return json({ ok: true });
      if (p.user_id !== me.id && !isAdmin) return err('Not allowed', 403);
      await deleteExports(env, 'project_id', id);
      await env.DB.prepare('DELETE FROM projects WHERE id=?').bind(id).run();
      return json({ ok: true });
    }
  }

  // finished videos
  if (parts[0] === 'exports') {
    if (!env.FILES) return err('Video storage not set up: add a KV namespace binding named FILES.', 500);
    if (!parts[1] && M === 'POST') {
      const b = await body(); const p = await env.DB.prepare('SELECT * FROM projects WHERE id=?').bind(b.projectId).first();
      if (!p || p.user_id !== me.id) return err('Save the clip first.', 404);
      if (!(b.size > 0) || b.size > 400e6) return err('Video too large (max 400 MB).');
      const id = rid(10);
      await env.DB.prepare('INSERT INTO exports (id,project_id,user_id,name,size,chunks,done,created) VALUES (?,?,?,?,?,?,0,?)').bind(id, p.id, me.id, String(b.name || 'reel.mp4').slice(0, 120), b.size, b.chunks, now()).run();
      return json({ id });
    }
    const ex = await env.DB.prepare('SELECT * FROM exports WHERE id=?').bind(parts[1]).first();
    if (!ex) return err('Video not found', 404);
    if (parts[2] === 'file' && M === 'GET') {
      if (ex.user_id !== me.id && !isAdmin) return err('Not allowed', 403);
      if (!ex.done) return err('Upload not finished', 409);
      const { readable, writable } = new TransformStream();
      (async () => { try { for (let i = 0; i < ex.chunks; i++) { const s = await env.FILES.get(`x:${ex.id}:${i}`, { type: 'stream' }); if (!s) throw new Error('missing part ' + i); await s.pipeTo(writable, { preventClose: true }); } await writable.close(); } catch (e) { await writable.abort(e); } })();
      const h = { 'content-type': 'video/mp4', 'content-length': String(ex.size), 'cache-control': 'private, max-age=3600' };
      if (url.searchParams.get('dl')) h['content-disposition'] = `attachment; filename="${ex.name.replace(/[^\w.\- ]/g, '_')}"`;
      return new Response(readable, { headers: h });
    }
    if (ex.user_id !== me.id) return err('Not allowed', 403);
    if (parts[2] === 'finish' && M === 'POST') {
      for (let i = 0; i < ex.chunks; i++) if (!(await env.FILES.get(`x:${ex.id}:${i}`, { type: 'stream' }).then(s => { s?.cancel(); return !!s; }))) return err('Part ' + (i + 1) + ' is missing, please send again.', 409);
      const old = await env.DB.prepare('SELECT export_id FROM projects WHERE id=?').bind(ex.project_id).first();
      await env.DB.prepare('UPDATE exports SET done=1 WHERE id=?').bind(ex.id).run();
      await env.DB.prepare("UPDATE projects SET export_id=?, export_size=?, export_at=?, status='done', progress=100, updated=? WHERE id=?").bind(ex.id, ex.size, now(), now(), ex.project_id).run();
      if (old?.export_id && old.export_id !== ex.id) await deleteExports(env, 'id', old.export_id);
      return json({ ok: true });
    }
    const idx = parseInt(parts[2]);
    if (M === 'PUT' && idx >= 0 && idx < ex.chunks) {
      const buf = await request.arrayBuffer(); if (buf.byteLength > 24e6) return err('Part too large');
      await env.FILES.put(`x:${ex.id}:${idx}`, buf, { expirationTtl: CHUNK_TTL });
      return json({ ok: true });
    }
  }

  // music library (anyone signed in can add and use; admin or the person who added a song can remove it)
  if (parts[0] === 'music') {
    if (!parts[1] && M === 'GET') return json({ tracks: (await env.DB.prepare('SELECT id,name,mood,size,created,user_id,uname FROM music ORDER BY created DESC').all()).results });
    if (!parts[1] && M === 'POST') {
      if (!env.FILES) return err('Video storage not set up: add a KV namespace binding named FILES.', 500);
      const buf = await request.arrayBuffer(); if (!buf.byteLength) return err('Empty file'); if (buf.byteLength > 20e6) return err('Music file too large (max 20 MB). Use an MP3 or M4A.');
      const id = rid(8), name = (url.searchParams.get('name') || 'Track').slice(0, 80), mood = (url.searchParams.get('mood') || '').slice(0, 40);
      await env.FILES.put('m:' + id, buf);
      await env.DB.prepare('INSERT INTO music (id,name,mood,size,mime,created,user_id,uname) VALUES (?,?,?,?,?,?,?,?)').bind(id, name, mood, buf.byteLength, request.headers.get('content-type') || 'audio/mpeg', now(), me.id, me.name).run();
      return json({ id });
    }
    const t = await env.DB.prepare('SELECT * FROM music WHERE id=?').bind(parts[1] || '').first();
    if (!t) return err('Track not found', 404);
    if (parts[2] === 'file' && M === 'GET') { const s = await env.FILES.get('m:' + t.id, { type: 'stream' }); if (!s) return err('Track file missing', 404); return new Response(s, { headers: { 'content-type': t.mime, 'content-length': String(t.size), 'cache-control': 'private, max-age=86400' } }); }
    if (M === 'DELETE') { if (!isAdmin && t.user_id !== me.id) return err('Only the admin or the person who added this song can remove it.', 403); await env.FILES.delete('m:' + t.id); await env.DB.prepare('DELETE FROM music WHERE id=?').bind(t.id).run(); return json({ ok: true }); }
    if (M === 'PATCH') { if (!isAdmin) return err('Only the admin can rename music.', 403); const b = await body(); await env.DB.prepare('UPDATE music SET name=COALESCE(?,name), mood=COALESCE(?,mood) WHERE id=?').bind(b.name ?? null, b.mood ?? null, t.id).run(); return json({ ok: true }); }
  }

  // admin
  if (parts[0] === 'admin') {
    if (!isAdmin) return err('Admins only', 403);
    if (parts[1] === 'overview') {
      const users = (await env.DB.prepare('SELECT id,name,role,created,last_seen FROM users ORDER BY name').all()).results;
      const projects = (await env.DB.prepare('SELECT id,user_id,title,file_name,duration,progress,status,steps,thumb,export_id,export_size,export_at,created,updated FROM projects ORDER BY updated DESC').all()).results.map(liteProject);
      const st = await env.DB.prepare('SELECT COALESCE(SUM(size),0) s, COUNT(*) c FROM exports WHERE done=1').first();
      return json({ users, projects, storage: { bytes: st.s, videos: st.c, ttlDays: CHUNK_TTL / 86400 } });
    }
    if (parts[1] === 'users' && parts[2]) {
      const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(parts[2]).first(); if (!u) return err('No such user', 404);
      if (parts[3] === 'pin' && M === 'POST') { const { pin = '' } = await body(); if (!/^\d{4,6}$/.test(pin)) return err('PIN must be 4 to 6 digits.'); const salt = rid(8); await env.DB.prepare('UPDATE users SET pin_hash=?, salt=?, fails=0, lock_until=0 WHERE id=?').bind(await hashPin(pin, salt), salt, u.id).run(); await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run(); return json({ ok: true }); }
      if (parts[3] === 'role' && M === 'POST') { const { role } = await body(); if (!['admin', 'youth'].includes(role)) return err('Bad role'); if (u.id === me.id && role !== 'admin') return err('You cannot remove your own admin rights.'); await env.DB.prepare('UPDATE users SET role=? WHERE id=?').bind(role, u.id).run(); return json({ ok: true }); }
      if (M === 'DELETE') { if (u.id === me.id) return err('You cannot delete yourself.'); await deleteExports(env, 'user_id', u.id); await env.DB.batch([env.DB.prepare('DELETE FROM projects WHERE user_id=?').bind(u.id), env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id), env.DB.prepare('DELETE FROM users WHERE id=?').bind(u.id)]); return json({ ok: true }); }
    }
  }
  return err('Not found', 404);
}

async function deleteExports(env, col, val) {
  const rows = (await env.DB.prepare(`SELECT id,chunks FROM exports WHERE ${col}=?`).bind(val).all()).results;
  for (const r of rows) { if (env.FILES) for (let i = 0; i < r.chunks; i++) await env.FILES.delete(`x:${r.id}:${i}`); await env.DB.prepare('DELETE FROM exports WHERE id=?').bind(r.id).run(); }
  if (col === 'id') await env.DB.prepare('UPDATE projects SET export_id=NULL WHERE export_id=?').bind(val).run();
}
