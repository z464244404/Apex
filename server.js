#!/usr/bin/env node
/* 弯心 APEX · 本地服务器
 * 静态文件 + 账号 / 共享赛道 / 排行榜 API
 * 数据存在 data/db.json（纯 JSON，方便备份和迁移）
 */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8126);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.gpx': 'application/gpx+xml; charset=utf-8', '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8'
};

/* ---------------- 数据层 ---------------- */
let db = { users: [], tracks: [], runs: [], tokens: {} };
function loadDb() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    db = Object.assign({ users: [], tracks: [], runs: [], tokens: {} }, JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } catch (e) { /* 首次运行没有文件 */ }
}
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(function () {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, DB_FILE);
    } catch (e) { console.error('保存数据失败', e.message); }
  }, 120);
}
loadDb();

// 设置：管理员密码、是否自动过审
if (!db.settings) db.settings = {};

if (!db.settings.adminHash) {
  const pw = process.env.ADMIN_PASSWORD || ('apex-' + crypto.randomBytes(3).toString('hex'));
  const salt = uid(8);
  db.settings.adminSalt = salt;
  db.settings.adminHash = hashPass(pw, salt);
  db.settings.createdAt = Date.now();
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'admin-password.txt'), pw + '\n', { mode: 0o600 });
  } catch (e) { }
  console.log('');
  console.log('  管理员账号已初始化');
  console.log('  密码：' + pw + '  （也写进了 data/admin-password.txt）');
  console.log('  后台地址：http://<本机IP>:' + PORT + '/admin.html');
  console.log('');
}
if (process.env.AUTO_APPROVE === '1') db.settings.autoApprove = true;

// 老数据迁移：没有状态的赛道默认已通过
let migrated = false;
db.tracks.forEach(function (t) {
  if (!t.status) { t.status = 'approved'; migrated = true; }
});
if (migrated) saveDb();

function uid(n) { return crypto.randomBytes(n || 8).toString('hex'); }
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  let c = '';
  for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  return db.tracks.some(t => t.code === c) ? newCode() : c;
}
function hashPass(pass, salt) { return crypto.scryptSync(String(pass), salt, 32).toString('hex'); }
function publicUser(u) {
  return {
    id: u.id, username: u.username, nickname: u.nickname,
    car: u.car || {}, createdAt: u.createdAt
  };
}

/* ---------------- 限流（防公网被刷） ---------------- */
const buckets = new Map();
function clientIp(req) {
  return String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')
    .split(',')[0].trim();
}
function tooFast(req, max, winMs) {
  const ip = clientIp(req);
  const now = Date.now();
  const arr = (buckets.get(ip) || []).filter(t => now - t < winMs);
  arr.push(now);
  buckets.set(ip, arr);
  return arr.length > max;
}
setInterval(function () {
  const now = Date.now();
  buckets.forEach((arr, ip) => {
    const keep = arr.filter(t => now - t < 5 * 60 * 1000);
    if (keep.length) buckets.set(ip, keep); else buckets.delete(ip);
  });
}, 5 * 60 * 1000).unref();

/* ---------------- HTTP 工具 ---------------- */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise(function (resolve, reject) {
    let n = 0, chunks = [];
    req.on('data', function (c) {
      n += c.length;
      if (n > 2 * 1024 * 1024) { reject(new Error('内容过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('请求格式错误')); }
    });
    req.on('error', reject);
  });
}
function authUser(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+([a-f0-9]{32,64})$/.exec(h);
  if (!m) return null;
  const rec = db.tokens[m[1]];
  if (!rec) return null;
  const u = db.users.find(x => x.id === rec.userId);
  return u || null;
}
function authAdmin(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+([a-f0-9]{32,64})$/.exec(h);
  if (!m) return null;
  const rec = db.tokens[m[1]];
  return rec && rec.admin ? rec : null;
}

function requireAdmin(req) {
  const a = authAdmin(req);
  if (!a) throw err(401, '需要管理员登录');
  return a;
}

function trackPublic(t) {
  const owner = db.users.find(u => u.id === t.ownerId);
  const runs = db.runs.filter(r => r.trackId === t.id);
  const best = runs.length ? Math.min.apply(null, runs.map(r => r.ms)) : null;
  return {
    id: t.id, code: t.code, name: t.name, note: t.note || '', city: t.city || '',
    status: t.status || 'approved', createdAt: t.createdAt,
    owner: owner ? owner.nickname : '匿名', ownerId: t.ownerId,
    start: t.start, finish: t.finish, splits: t.splits || [], route: t.route || [],
    createdAt: t.createdAt, runCount: runs.length, bestMs: best
  };
}
function boardOf(trackId) {
  const rows = db.runs.filter(r => r.trackId === trackId).map(function (r) {
    const u = db.users.find(x => x.id === r.userId);
    return {
      userId: r.userId, nickname: u ? u.nickname : '车手',
      car: r.car || (u && u.car) || {}, ms: r.ms, dist: r.dist, at: r.at
    };
  }).sort((a, b) => a.ms - b.ms);
  const seen = new Set(), out = [];
  rows.forEach(function (r) {
    if (seen.has(r.userId)) return;   // 每人只取最好成绩
    seen.add(r.userId);
    out.push(Object.assign({ rank: out.length + 1 }, r));
  });
  return out.slice(0, 100);
}

/* ---------------- API ---------------- */
const api = {
  'GET /api/health': async function () {
    return { ok: true, uptime: Math.round(process.uptime()), users: db.users.length, tracks: db.tracks.length };
  },
  'POST /api/register': async function (req, res) {
    const b = await readBody(req);
    const username = String(b.username || '').trim().toLowerCase();
    const password = String(b.password || '');
    const nickname = String(b.nickname || '').trim() || username;
    if (!/^[a-z0-9_]{3,16}$/.test(username)) throw err(400, '用户名用 3~16 位字母数字或下划线');
    if (password.length < 6) throw err(400, '密码至少 6 位');
    if (db.users.some(u => u.username === username)) throw err(409, '这个用户名已经被用了');
    if (db.users.some(u => u.nickname === nickname)) throw err(409, '昵称已被占用');
    const salt = uid(8);
    const u = {
      id: uid(8), username: username, salt: salt, hash: hashPass(password, salt),
      nickname: nickname.slice(0, 16), car: {}, createdAt: Date.now()
    };
    db.users.push(u); saveDb();
    return issue(u);
  },
  'POST /api/login': async function (req, res) {
    const b = await readBody(req);
    const username = String(b.username || '').trim().toLowerCase();
    const u = db.users.find(x => x.username === username);
    if (!u || u.hash !== hashPass(String(b.password || ''), u.salt)) throw err(401, '用户名或密码不对');
    return issue(u);
  },
  'GET /api/me': async function (req, res) {
    const u = authUser(req);
    if (!u) throw err(401, '请先登录');
    const myRuns = db.runs.filter(r => r.userId === u.id);
    return {
      user: publicUser(u),
      stats: {
        runs: myRuns.length,
        bestMs: myRuns.length ? Math.min.apply(null, myRuns.map(r => r.ms)) : null,
        tracks: db.tracks.filter(t => t.ownerId === u.id).length
      }
    };
  },
  'PUT /api/me': async function (req, res) {
    const u = authUser(req);
    if (!u) throw err(401, '请先登录');
    const b = await readBody(req);
    if (b.nickname != null) {
      const nick = String(b.nickname).trim().slice(0, 16);
      if (nick.length < 1) throw err(400, '昵称不能为空');
      if (db.users.some(x => x.id !== u.id && x.nickname === nick)) throw err(409, '昵称已被占用');
      u.nickname = nick;
    }
    if (b.car && typeof b.car === 'object') {
      const c = b.car;
      const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
      u.car = {
        model: clip(c.model, 24), power: clip(c.power, 12), drive: clip(c.drive, 8),
        tires: clip(c.tires, 20), mods: clip(c.mods, 60)
      };
    }
    saveDb();
    return { user: publicUser(u) };
  },
  'POST /api/logout': async function (req, res) {
    const h = req.headers.authorization || '';
    const m = /^Bearer\s+([a-f0-9]{32,64})$/.exec(h);
    if (m) { delete db.tokens[m[1]]; saveDb(); }
    return { ok: true };
  },
  'GET /api/tracks': async function (req, res) {
    const u = authUser(req);
    const q = new URL(req.url, 'http://x');
    const city = String(q.searchParams.get('city') || '').trim();

    const visible = db.tracks.filter(function (t) { return (t.status || 'approved') === 'approved'; });
    const counts = {};
    visible.forEach(function (t) { if (t.city) counts[t.city] = (counts[t.city] || 0) + 1; });
    const cities = Object.keys(counts).map(function (c) { return { city: c, count: counts[c] }; })
      .sort(function (a, b) { return b.count - a.count || a.city.localeCompare(b.city); });

    const list = visible.filter(function (t) { return !city || t.city === city; })
      .slice().sort((a, b) => b.createdAt - a.createdAt).map(function (t) {
        const p = trackPublic(t);
        return {
          id: p.id, code: p.code, name: p.name, city: p.city, owner: p.owner, ownerId: p.ownerId,
          runCount: p.runCount, bestMs: p.bestMs, createdAt: p.createdAt, start: p.start,
          mine: !!(u && t.ownerId === u.id)
        };
      });
    return { tracks: list, cities: cities };
  },
  'POST /api/tracks': async function (req, res) {
    const u = authUser(req);
    if (!u) throw err(401, '先登录才能共享赛道');
    const b = await readBody(req);
    if (!b.start || !b.finish) throw err(400, '这条赛道还没有起点和终点门');
    const route = Array.isArray(b.route) ? b.route.slice(0, 900).map(function (p) {
      return { lat: +p.lat, lng: +p.lng };
    }) : [];
    const t = {
      id: uid(8), code: newCode(), ownerId: u.id,
      name: String(b.name || '未命名赛道').trim().slice(0, 24),
      city: String(b.city || '').trim().slice(0, 12),
      note: String(b.note || '').slice(0, 80),
      start: b.start, finish: b.finish, splits: Array.isArray(b.splits) ? b.splits : [],
      route: route, createdAt: Date.now(),
      status: db.settings.autoApprove ? 'approved' : 'pending'
    };
    db.tracks.push(t); saveDb();
    return { track: trackPublic(t), link: '/?s=' + t.code, pending: t.status === 'pending' };
  },
  'PUT /api/tracks/:id': async function (req, res, params) {
    const u = authUser(req);
    if (!u) throw err(401, '请先登录');
    const t = db.tracks.find(x => x.id === params.id);
    if (!t) throw err(404, '赛道不存在');
    if (t.ownerId !== u.id) throw err(403, '只能修改自己的赛道');
    const b = await readBody(req);
    if (b.city != null) t.city = String(b.city).trim().slice(0, 12);
    if (b.name != null) t.name = String(b.name).trim().slice(0, 24);
    saveDb();
    return { track: trackPublic(t) };
  },
  'DELETE /api/tracks/:id': async function (req, res, params) {
    const u = authUser(req);
    if (!u) throw err(401, '请先登录');
    const i = db.tracks.findIndex(t => t.id === params.id);
    if (i < 0) throw err(404, '赛道不存在');
    if (db.tracks[i].ownerId !== u.id) throw err(403, '只能删除自己的赛道');
    db.tracks.splice(i, 1);
    db.runs = db.runs.filter(r => r.trackId !== params.id);
    saveDb();
    return { ok: true };
  },
  'GET /api/tracks/by-code/:code': async function (req, res, params) {
    const t = db.tracks.find(x => x.code === String(params.code || '').toUpperCase());
    if (!t) throw err(404, '分享码无效或赛道已被删除');
    const u = authUser(req);
    if ((t.status || 'approved') !== 'approved') {
      const mine = u && u.id === t.ownerId;
      if (!mine && !authAdmin(req)) throw err(403, '这条赛道还在审核中，通过后才能开跑');
    }
    const board = boardOf(t.id);
    if (u) board.forEach(r => { r.mine = r.userId === u.id; });
    return { track: trackPublic(t), board: board };
  },
  'GET /api/tracks/:id/board': async function (req, res, params) {
    const t = db.tracks.find(x => x.id === params.id);
    if (!t) throw err(404, '赛道不存在');
    const u = authUser(req);
    if ((t.status || 'approved') !== 'approved' && !(u && u.id === t.ownerId) && !authAdmin(req)) {
      throw err(403, '这条赛道还在审核中');
    }
    const board = boardOf(t.id);
    if (u) board.forEach(r => { r.mine = r.userId === u.id; });
    return { track: trackPublic(t), board: board };
  },
  'POST /api/tracks/:id/runs': async function (req, res, params) {
    const u = authUser(req);
    if (!u) throw err(401, '登录后才能上榜');
    const t = db.tracks.find(x => x.id === params.id);
    if (!t) throw err(404, '赛道不存在');
    if ((t.status || 'approved') !== 'approved') throw err(403, '赛道还在审核中，通过后才能上榜');
    const b = await readBody(req);
    const ms = Number(b.ms);
    if (!(ms > 5000 && ms < 3600000)) throw err(400, '成绩不合理');
    const run = {
      id: uid(8), trackId: t.id, userId: u.id, ms: Math.round(ms),
      dist: Math.max(0, Math.round(Number(b.dist) || 0)),
      maxSpeed: Math.max(0, Number(b.maxSpeed) || 0),
      avg: Math.max(0, Number(b.avg) || 0),
      car: u.car || {}, at: Date.now()
    };
    db.runs.push(run);
    if (db.runs.length > 5000) db.runs = db.runs.slice(-5000);
    saveDb();
    const board = boardOf(t.id);
    const my = board.find(r => r.userId === u.id);
    return { ok: true, rank: my ? my.rank : null, total: board.length, best: my ? my.ms : null };
  },
  'GET /api/my/tracks': async function (req, res) {
    const u = authUser(req);
    if (!u) throw err(401, '请先登录');
    return {
      tracks: db.tracks.filter(t => t.ownerId === u.id).map(function (t) {
        const p = trackPublic(t);
        const mine = db.runs.filter(r => r.trackId === t.id && r.userId === u.id)
          .sort((a, b) => a.ms - b.ms)[0];
        return { id: p.id, code: p.code, name: p.name, runCount: p.runCount, bestMs: p.bestMs, myBest: mine ? mine.ms : null };
      })
    };
  },

  /* ---------------- 管理后台 ---------------- */
  'POST /api/admin/login': async function (req, res) {
    const b = await readBody(req);
    const pass = String(b.password || '');
    const h = hashPass(pass, db.settings.adminSalt || '');
    if (h !== db.settings.adminHash) {
      if (tooFast(req, 8, 60 * 1000)) throw err(429, '尝试太频繁，等一下');
      throw err(401, '密码不对');
    }
    const token = uid(24);
    db.tokens[token] = { admin: true, at: Date.now() };
    saveDb();
    return { token: token };
  },

  'POST /api/admin/password': async function (req, res) {
    requireAdmin(req);
    const b = await readBody(req);
    const oldPass = String(b.old || ''), newPass = String(b.new || '');
    if (hashPass(oldPass, db.settings.adminSalt || '') !== db.settings.adminHash) throw err(400, '原密码不对');
    if (newPass.length < 8) throw err(400, '新密码至少 8 位');
    const salt = uid(8);
    db.settings.adminSalt = salt;
    db.settings.adminHash = hashPass(newPass, salt);
    saveDb();
    try { fs.unlinkSync(path.join(DATA_DIR, 'admin-password.txt')); } catch (e) { }
    return { ok: true };
  },

  'GET /api/admin/overview': async function (req, res) {
    requireAdmin(req);
    const now = Date.now(), day = 86400000;
    const pending = db.tracks.filter(t => (t.status || 'approved') === 'pending').length;
    return {
      users: db.users.length,
      tracks: db.tracks.length,
      pending: pending,
      runs: db.runs.length,
      newUsers7d: db.users.filter(u => now - u.createdAt < 7 * day).length,
      runs7d: db.runs.filter(r => now - r.at < 7 * day).length,
      autoApprove: !!db.settings.autoApprove
    };
  },

  'GET /api/admin/users': async function (req, res) {
    requireAdmin(req);
    const q = new URL(req.url, 'http://x').searchParams;
    const kw = String(q.get('q') || '').trim().toLowerCase();
    const page = Math.max(1, Number(q.get('page') || 1));
    const size = 20;
    let list = db.users.slice().sort((a, b) => b.createdAt - a.createdAt);
    if (kw) list = list.filter(u => (u.nickname + ' ' + u.username + ' ' + ((u.car && u.car.model) || '')).toLowerCase().indexOf(kw) >= 0);
    const total = list.length;
    list = list.slice((page - 1) * size, page * size).map(function (u) {
      const runs = db.runs.filter(r => r.userId === u.id);
      return {
        id: u.id, nickname: u.nickname, username: u.username, car: u.car || {},
        createdAt: u.createdAt,
        runs: runs.length,
        bestMs: runs.length ? Math.min.apply(null, runs.map(r => r.ms)) : null,
        tracks: db.tracks.filter(t => t.ownerId === u.id).length,
        lastActive: runs.length ? Math.max.apply(null, runs.map(r => r.at)) : null
      };
    });
    return { total: total, page: page, size: size, items: list };
  },

  'GET /api/admin/tracks': async function (req, res) {
    requireAdmin(req);
    const q = new URL(req.url, 'http://x').searchParams;
    const status = String(q.get('status') || 'all');
    const kw = String(q.get('q') || '').trim().toLowerCase();
    const page = Math.max(1, Number(q.get('page') || 1));
    const size = 20;
    let list = db.tracks.slice().sort((a, b) => b.createdAt - a.createdAt);
    if (status !== 'all') list = list.filter(t => (t.status || 'approved') === status);
    if (kw) {
      list = list.filter(function (t) {
        const owner = db.users.find(u => u.id === t.ownerId);
        return (t.name + ' ' + (t.city || '') + ' ' + (t.code || '') + ' ' + (owner ? owner.nickname : ''))
          .toLowerCase().indexOf(kw) >= 0;
      });
    }
    const total = list.length;
    list = list.slice((page - 1) * size, page * size).map(function (t) {
      const owner = db.users.find(u => u.id === t.ownerId);
      const runs = db.runs.filter(r => r.trackId === t.id);
      return {
        id: t.id, code: t.code, name: t.name, city: t.city || '',
        status: t.status || 'approved', createdAt: t.createdAt,
        owner: owner ? owner.nickname : '已注销',
        ownerId: t.ownerId,
        runCount: runs.length,
        bestMs: runs.length ? Math.min.apply(null, runs.map(r => r.ms)) : null,
        routePoints: (t.route || []).length,
        splits: (t.splits || []).length,
        reviewedAt: t.reviewedAt || null
      };
    });
    return { total: total, page: page, size: size, items: list };
  },

  'GET /api/admin/tracks/:id': async function (req, res, params) {
    requireAdmin(req);
    const t = db.tracks.find(x => x.id === params.id);
    if (!t) throw err(404, '赛道不存在');
    const owner = db.users.find(u => u.id === t.ownerId);
    const runs = db.runs.filter(r => r.trackId === t.id).sort((a, b) => a.ms - b.ms).slice(0, 20).map(function (r) {
      const u = db.users.find(x => x.id === r.userId);
      return { nickname: u ? u.nickname : '已注销', ms: r.ms, at: r.at };
    });
    return {
      track: Object.assign(trackPublic(t), { status: t.status || 'approved', reviewedAt: t.reviewedAt || null }),
      owner: owner ? publicUser(owner) : null,
      runs: runs
    };
  },

  'POST /api/admin/tracks/:id/review': async function (req, res, params) {
    requireAdmin(req);
    const t = db.tracks.find(x => x.id === params.id);
    if (!t) throw err(404, '赛道不存在');
    const b = await readBody(req);
    const action = String(b.action || '');
    if (action !== 'approve' && action !== 'reject' && action !== 'pending') throw err(400, '动作不合法');
    t.status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'pending';
    t.reviewedAt = Date.now();
    t.reviewNote = String(b.note || '').slice(0, 200);
    saveDb();
    return { ok: true, track: trackPublic(t) };
  },

  'DELETE /api/admin/tracks/:id': async function (req, res, params) {
    requireAdmin(req);
    const i = db.tracks.findIndex(t => t.id === params.id);
    if (i < 0) throw err(404, '赛道不存在');
    const id = db.tracks[i].id;
    db.tracks.splice(i, 1);
    db.runs = db.runs.filter(r => r.trackId !== id);
    saveDb();
    return { ok: true };
  },

  'DELETE /api/admin/users/:id': async function (req, res, params) {
    requireAdmin(req);
    const i = db.users.findIndex(u => u.id === params.id);
    if (i < 0) throw err(404, '用户不存在');
    const id = db.users[i].id;
    db.users.splice(i, 1);
    const tids = db.tracks.filter(t => t.ownerId === id).map(t => t.id);
    db.tracks = db.tracks.filter(t => t.ownerId !== id);
    db.runs = db.runs.filter(r => r.userId !== id && tids.indexOf(r.trackId) < 0);
    Object.keys(db.tokens).forEach(k => { if (db.tokens[k].userId === id) delete db.tokens[k]; });
    saveDb();
    return { ok: true };
  },

  'GET /api/admin/runs': async function (req, res) {
    requireAdmin(req);
    const q = new URL(req.url, 'http://x').searchParams;
    const limit = Math.min(100, Math.max(10, Number(q.get('limit') || 50)));
    const list = db.runs.slice().sort((a, b) => b.at - a.at).slice(0, limit).map(function (r) {
      const u = db.users.find(x => x.id === r.userId);
      const t = db.tracks.find(x => x.id === r.trackId);
      return {
        nickname: u ? u.nickname : '已注销',
        track: t ? t.name : '已删除',
        ms: r.ms, dist: r.dist, at: r.at
      };
    });
    return { items: list };
  },

  'PUT /api/admin/settings': async function (req, res) {
    requireAdmin(req);
    const b = await readBody(req);
    if (typeof b.autoApprove === 'boolean') db.settings.autoApprove = b.autoApprove;
    saveDb();
    return { ok: true, autoApprove: !!db.settings.autoApprove };
  }
};

function err(code, msg) { const e = new Error(msg); e.status = code; return e; }
function issue(u) {
  const token = uid(24);
  db.tokens[token] = { userId: u.id, at: Date.now() };
  // 只留最近 200 个 token，避免无限增长
  const keys = Object.keys(db.tokens);
  if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(k => delete db.tokens[k]);
  saveDb();
  return { token: token, user: publicUser(u) };
}

/* ---------------- 路由 ---------------- */
function matchRoute(method, pathname) {
  const key = method + ' ' + pathname;
  if (api[key]) return { fn: api[key], params: {} };
  for (const k in api) {
    const [m, p] = k.split(' ');
    if (m !== method) continue;
    const segs = p.split('/'), parts = pathname.split('/');
    if (segs.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < segs.length; i++) {
      if (segs[i][0] === ':') params[segs[i].slice(1)] = decodeURIComponent(parts[i]);
      else if (segs[i] !== parts[i]) { ok = false; break; }
    }
    if (ok) return { fn: api[k], params: params };
  }
  return null;
}

const server = http.createServer(async function (req, res) {
  let pathname = '/';
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { }

  if (pathname.indexOf('/api/') === 0) {
    if (req.method === 'POST' || req.method === 'PUT') {
      const strict = pathname === '/api/login' || pathname === '/api/register';
      if (tooFast(req, strict ? 12 : 90, 60 * 1000)) {
        return json(res, 429, { error: '操作太频繁了，歇一分钟再试' });
      }
    }
    const route = matchRoute(req.method, pathname);
    if (!route) return json(res, 404, { error: '接口不存在' });
    try {
      const out = await route.fn(req, res, route.params);
      json(res, 200, out || {});
    } catch (e) {
      json(res, e.status || 500, { error: e.message || '服务器出错' });
    }
    return;
  }

  let p = pathname;
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, function (err2, st) {
    if (err2 || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 ' + p);
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/'
    });
    fs.createReadStream(file).pipe(res);
  });
});

server.listen(PORT, HOST, function () {
  console.log('弯心 APEX 已启动: http://' + HOST + ':' + PORT + '/  (数据: data/db.json)');
});
