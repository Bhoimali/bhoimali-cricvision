// Cricket Live - zero dependency Node.js server (Node 18+)
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
if (fs.existsSync('.env')) for (const l of fs.readFileSync('.env', 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; }
const PORT = process.env.PORT || 3000, DBF = path.join(__dirname, 'data', 'db.json'), PUB = path.join(__dirname, 'public');
fs.mkdirSync(path.dirname(DBF), { recursive: true });

const hash = (p, s = crypto.randomBytes(16).toString('hex')) => s + ':' + crypto.scryptSync(p, s, 32).toString('hex');
const check = (p, h) => { const a = Buffer.from(hash(p, h.split(':')[0])), b = Buffer.from(h); return a.length === b.length && crypto.timingSafeEqual(a, b); };
let db = fs.existsSync(DBF) ? JSON.parse(fs.readFileSync(DBF)) :
  { users: [{ id: 1, username: 'admin', role: 'superadmin', pass: hash(process.env.ADMIN_PASSWORD || 'admin123') }], matches: [], videos: [], subs: [], smslog: [], seq: 10 };
const save = () => fs.writeFileSync(DBF, JSON.stringify(db));
const RANK = { scorer: 1, editor: 2, superadmin: 3 };

// ---------- cricket logic ----------
const lbl = e => e.wicket ? 'W' + (e.runs ? '+' + e.runs : '') : e.extra ? e.extra.toUpperCase() + (e.runs ? '+' + e.runs : '') : String(e.runs);
function inn(i) {
  let r = 0, w = 0, b = 0, ex = 0;
  for (const e of i.balls) {
    const p = e.extra === 'wd' || e.extra === 'nb' ? 1 : 0; r += e.runs + p;
    if (e.extra) ex += (e.extra === 'b' || e.extra === 'lb') ? e.runs : p + (e.extra === 'wd' ? e.runs : 0);
    if (e.wicket) w++; if (!p) b++;
  }
  return { team: i.team, runs: r, wickets: w, balls: b, overs: Math.floor(b / 6) + '.' + (b % 6), extras: ex, crr: b ? +(r * 6 / b).toFixed(2) : 0, last: i.balls.slice(-12).map(lbl) };
}
function view(m) {
  const innings = m.innings.map(inn), v = { id: m.id, title: m.title, venue: m.venue, team1: m.team1, team2: m.team2, overs: m.overs, status: m.status, cur: m.cur, result: m.result, innings };
  if (m.cur === 1) { v.target = innings[0].runs + 1; const c = innings[1], left = m.overs * 6 - c.balls; v.need = Math.max(0, v.target - c.runs); v.ballsLeft = left; v.rrr = left > 0 ? +(v.need * 6 / left).toFixed(2) : 0; }
  return v;
}
function endInnings(m, by) {
  const v = view(m);
  if (m.cur === 0) { m.cur = 1; m.status = 'break'; notify(`Innings break: ${v.innings[0].team} ${v.innings[0].runs}/${v.innings[0].wickets} (${v.innings[0].overs}). Target ${v.innings[0].runs + 1}`); }
  else {
    const a = v.innings[0], b = v.innings[1];
    m.result = b.runs > a.runs ? `${b.team} won by ${10 - b.wickets} wickets` : b.runs < a.runs ? `${a.team} won by ${a.runs - b.runs} runs` : 'Match tied';
    m.status = 'completed'; notify(`RESULT: ${m.result}. ${m.team1} v ${m.team2}`);
  }
}
function afterBall(m, e) {
  const v = view(m), c = v.innings[m.cur];
  if (e.wicket) notify(`WICKET! ${c.team} ${c.runs}/${c.wickets} (${c.overs} ov) - ${m.team1} v ${m.team2}`);
  if (m.cur === 1 && c.runs >= v.target) return endInnings(m);
  if (c.wickets >= 10 || c.balls >= m.overs * 6) endInnings(m);
}

// ---------- SMS ----------
const norm = p => { p = String(p || '').replace(/[^\d+]/g, ''); if (/^\d{10}$/.test(p)) return '+91' + p; return /^\+\d{11,14}$/.test(p) ? p : null; };
async function sms(to, body) {
  const { TWILIO_SID: s, TWILIO_TOKEN: t, TWILIO_FROM: f } = process.env; let st = 'dry-run';
  if (s && t && f) {
    try {
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${s}/Messages.json`, { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(s + ':' + t).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ To: to, From: f, Body: body }) });
      st = r.ok ? 'sent' : 'failed ' + r.status;
    } catch (e) { st = 'failed'; }
  }
  db.smslog.unshift({ t: Date.now(), to, body, st }); db.smslog.length = Math.min(db.smslog.length, 200);
}
async function notify(body) { for (const s of [...db.subs]) await sms(s.phone, body.slice(0, 300)); save(); broadcast(); }

// ---------- live push (SSE) ----------
const clients = new Set();
function broadcast() { const d = 'data: ' + JSON.stringify({ matches: db.matches.map(view), videos: db.videos }) + '\n\n'; for (const c of clients) c.write(d); }

// ---------- http helpers ----------
const sessions = new Map(), tries = new Map();
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const body = req => new Promise((ok, no) => { let d = ''; req.on('data', c => { d += c; if (d.length > 1e5) { req.destroy(); no(); } }); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { ok({}); } }); });
const who = req => { const m = (req.headers.cookie || '').match(/sid=([a-f0-9]+)/); const s = m && sessions.get(m[1]); return s && s.exp > Date.now() ? db.users.find(u => u.id === s.uid) : null; };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const str = (x, n = 120) => String(x ?? '').trim().slice(0, n);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname, M = req.method;
  try {
    if (p === '/api/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); clients.add(res); req.on('close', () => clients.delete(res)); return broadcast(); }
    if (p === '/api/public' && M === 'GET') return send(res, 200, { matches: db.matches.map(view), videos: db.videos });
    if (p === '/api/subscribe' && M === 'POST') {
      const b = await body(req), ph = norm(b.phone); if (!ph) return send(res, 400, { error: 'Valid mobile number daalo' });
      if (!db.subs.find(s => s.phone === ph)) db.subs.push({ phone: ph, t: Date.now() }); save(); return send(res, 200, { ok: true });
    }
    if (p === '/api/login' && M === 'POST') {
      const ip = req.socket.remoteAddress, t = (tries.get(ip) || []).filter(x => x > Date.now() - 9e5); if (t.length >= 10) return send(res, 429, { error: 'Bahut attempts, 15 min baad try karo' });
      const b = await body(req), u = db.users.find(x => x.username === str(b.username));
      if (!u || !check(String(b.password || ''), u.pass)) { t.push(Date.now()); tries.set(ip, t); return send(res, 401, { error: 'Galat username/password' }); }
      const sid = crypto.randomBytes(24).toString('hex'); sessions.set(sid, { uid: u.id, exp: Date.now() + 12 * 36e5 });
      res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`); return send(res, 200, { ok: true });
    }
    if (p.startsWith('/api/admin') || p === '/api/logout') {
      const me = who(req); if (!me) return send(res, 401, { error: 'Login required' });
      const need = r => RANK[me.role] >= RANK[r];
      if (p === '/api/logout') { sessions.delete((req.headers.cookie.match(/sid=([a-f0-9]+)/) || [])[1]); return send(res, 200, { ok: true }); }
      if (p === '/api/admin/state') return send(res, 200, { me: { username: me.username, role: me.role }, matches: db.matches.map(view), videos: db.videos, users: need('superadmin') ? db.users.map(u => ({ id: u.id, username: u.username, role: u.role })) : [], subs: need('editor') ? db.subs : [], smslog: need('editor') ? db.smslog.slice(0, 50) : [], smsLive: !!process.env.TWILIO_SID });
      let r;
      if (M === 'POST' && p === '/api/admin/matches') {
        if (!need('editor')) return send(res, 403, { error: 'Permission nahi' }); const b = await body(req), t1 = str(b.team1, 40), t2 = str(b.team2, 40);
        if (!t1 || !t2) return send(res, 400, { error: 'Dono teams chahiye' }); const first = b.batFirst === 2 ? t2 : t1, second = first === t1 ? t2 : t1;
        db.matches.unshift({ id: db.seq++, title: str(b.title, 80) || `${t1} v ${t2}`, venue: str(b.venue, 80), team1: t1, team2: t2, overs: Math.min(50, Math.max(1, +b.overs || 20)), status: 'upcoming', cur: 0, result: '', innings: [{ team: first, balls: [] }, { team: second, balls: [] }] });
        save(); broadcast(); return send(res, 200, { ok: true });
      }
      if ((r = p.match(/^\/api\/admin\/matches\/(\d+)(?:\/(\w+))?$/))) {
        const m = db.matches.find(x => x.id === +r[1]); if (!m) return send(res, 404, { error: 'Match nahi mila' });
        if (M === 'DELETE') { if (!need('editor')) return send(res, 403, { error: 'Permission nahi' }); db.matches = db.matches.filter(x => x !== m); save(); broadcast(); return send(res, 200, { ok: true }); }
        const b = await body(req), act = r[2], ins = m.innings[m.cur];
        if (act === 'ball') {
          if (m.status === 'completed' || m.status === 'break') return send(res, 400, { error: 'Innings chalu karo (status: Live)' });
          const extra = ['wd', 'nb', 'b', 'lb'].includes(b.extra) ? b.extra : '', runs = Math.min(7, Math.max(0, +b.runs | 0));
          const e = { runs, extra, wicket: !!b.wicket && extra !== 'wd' && extra !== 'nb' || !!b.wicket && b.runOut, by: me.username }; ins.balls.push(e); if (m.status === 'upcoming') m.status = 'live'; afterBall(m, e);
        } else if (act === 'undo') { if (!ins.balls.length) return send(res, 400, { error: 'Undo ke liye ball nahi' }); ins.balls.pop(); if (m.status === 'completed') { m.status = 'live'; m.result = ''; } }
        else if (act === 'endinnings') endInnings(m);
        else if (act === 'status') { if (!['upcoming', 'live', 'break', 'completed'].includes(b.status)) return send(res, 400, { error: 'Bad status' }); m.status = b.status; if (b.status === 'completed' && b.result) m.result = str(b.result, 120); }
        else return send(res, 404, { error: 'Unknown action' });
        save(); broadcast(); return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/videos') {
        if (!need('editor')) return send(res, 403, { error: 'Permission nahi' });
        if (M === 'POST') { const b = await body(req), u = str(b.url, 400); if (!/^https?:\/\//.test(u)) return send(res, 400, { error: 'Valid URL daalo' }); db.videos.unshift({ id: db.seq++, title: str(b.title, 100) || 'Video', url: u, live: !!b.live }); }
        else if (M === 'DELETE') db.videos = db.videos.filter(v => v.id !== +url.searchParams.get('id'));
        save(); broadcast(); return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/sms' && M === 'POST') { if (!need('editor')) return send(res, 403, { error: 'Permission nahi' }); const b = await body(req), t = str(b.text, 300); if (!t) return send(res, 400, { error: 'Message khali hai' }); notify(t); return send(res, 200, { ok: true });
      }
      if (p === '/api/admin/users') {
        if (!need('superadmin')) return send(res, 403, { error: 'Sirf superadmin' }); const b = await body(req);
        if (M === 'POST') { const un = str(b.username, 30); if (!/^\w{3,30}$/.test(un) || String(b.password || '').length < 8 || !RANK[b.role]) return send(res, 400, { error: 'Username 3+ chars, password 8+ chars, valid role' }); if (db.users.find(u => u.username === un)) return send(res, 400, { error: 'Username le liya gaya' }); db.users.push({ id: db.seq++, username: un, role: b.role, pass: hash(String(b.password)) }); }
        else if (M === 'DELETE') { const id = +url.searchParams.get('id'); if (id === me.id) return send(res, 400, { error: 'Khud ko delete nahi kar sakte' }); db.users = db.users.filter(u => u.id !== id); }
        save(); return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Not found' });
    }
    // static
    let f = p === '/' ? 'index.html' : p === '/admin' ? 'admin.html' : p.slice(1), fp = path.join(PUB, path.normalize(f));
    if (!fp.startsWith(PUB) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' }); fs.createReadStream(fp).pipe(res);
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, { error: 'Server error' }); }
});
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000);
server.listen(PORT, () => console.log(`Cricket Live running: http://localhost:${PORT}  |  Admin: /admin  (user: admin)`));
