#!/usr/bin/env node
/* 给排行榜灌一批演示数据（可直接删掉这个脚本，不影响功能）
 * 用法：node tools/seed-demo.js [--clean]
 *   --clean 只删除演示数据，不重新生成
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DB = path.join(__dirname, '..', 'data', 'db.json');
const db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB, 'utf8')) : { users: [], tracks: [], runs: [], tokens: {} };
db.users = db.users || []; db.tracks = db.tracks || []; db.runs = db.runs || []; db.tokens = db.tokens || {};

const CLEAN = process.argv.includes('--clean');
const uid = n => crypto.randomBytes(n || 8).toString('hex');
const salt = uid(8);
const hash = p => crypto.scryptSync(p, salt, 32).toString('hex');

/* ---------- 演示车手 ---------- */
const RIDERS = [
  { u: 'demo_cat',   nick: '山路野猫',   car: { model: 'GR86', power: '235hp', drive: '后驱', tires: 'PS4S', mods: '避震+刹车' } },
  { u: 'demo_prince', nick: '弯道王子',  car: { model: '思域 Type R', power: '320hp', drive: '前驱', tires: 'RE71R', mods: '尾翼+进气' } },
  { u: 'demo_chen',  nick: '老陈',       car: { model: '马自达 MX-5', power: '181hp', drive: '后驱', tires: 'PS4', mods: '轻量化' } },
  { u: 'demo_gti',   nick: '浙西小钢炮', car: { model: '高尔夫 GTI', power: '245hp', drive: '前驱', tires: 'PSS', mods: '' } },
  { u: 'demo_bear',  nick: '灰熊',       car: { model: '保时捷 718', power: '300hp', drive: '后驱', tires: 'Cup2', mods: '赛道包' } },
  { u: 'demo_jie',   nick: '贵阳阿杰',   car: { model: '领克 03+', power: '265hp', drive: '四驱', tires: 'PS4', mods: '' } },
  { u: 'demo_ae86',  nick: '秋名山车神', car: { model: '日产 370Z', power: '328hp', drive: '后驱', tires: 'AD09', mods: '大尾翼' } },
  { u: 'demo_kai',   nick: '阿凯',       car: { model: '宝马 M2', power: '370hp', drive: '后驱', tires: 'Cup2', mods: '赛道化' } }
];

/* ---------- 赛道 ---------- */
// center: 门中心附近 [lat,lng]；bearing: 道路大致朝向；len: 长度(米)；city/name
const TRACKS = [
  { code: 'GY01', name: '黔灵山盘山段', city: '贵阳', lat: 26.5985, lng: 106.7020, bearing: 30, len: 2400, runs: [118.4, 124.9, 131.2, 137.8, 149.5] },
  { code: 'GY02', name: '花溪高坡', city: '贵阳', lat: 26.3510, lng: 106.6310, bearing: 105, len: 3200, runs: [156.2, 162.7, 171.3, 185.9] },
  { code: 'GY03', name: '贵安夜跑段', city: '贵阳', lat: 26.4120, lng: 106.5200, bearing: 70, len: 1800, runs: [88.6, 92.1, 96.4, 103.7, 111.2, 120.8] },
  { code: 'HZ01', name: '龙井—九溪', city: '杭州', lat: 30.2400, lng: 120.1205, bearing: 210, len: 2100, runs: [96.3, 98.8, 104.1, 112.6] },
  { code: 'HZ02', name: '径山寺上山', city: '杭州', lat: 30.4270, lng: 119.7830, bearing: 15, len: 3600, runs: [178.5, 186.2, 195.7, 208.4, 221.9] },
  { code: 'CD01', name: '龙泉山 A 段', city: '成都', lat: 30.5520, lng: 104.2820, bearing: 160, len: 2800, runs: [132.8, 138.4, 145.1, 151.6] },
  { code: 'CD02', name: '天府大道直道', city: '成都', lat: 30.5010, lng: 104.0680, bearing: 0, len: 1500, runs: [62.4, 65.9, 69.3, 74.8] }
];

const R = 6371000;
const rad = d => d * Math.PI / 180;
const unproject = (x, y, lat0, lng0) => [
  lat0 + (y / (R * Math.PI / 180)),
  lng0 + (x / (R * Math.PI / 180 * Math.cos(rad(lat0))))
];

function gateAt(lat, lng, bearingDeg, widthM) {
  const b = rad(bearingDeg);
  // 门的法线方向 = 行进方向；门线本身垂直于行进方向
  const nx = Math.cos(b), ny = -Math.sin(b);        // 垂直于行进方向（东西/南北分量）
  const half = widthM / 2;
  return {
    a: unproject(-nx * half, -ny * half, lat, lng),
    b: unproject(nx * half, ny * half, lat, lng),
    flip: false
  };
}

function routeOf(lat, lng, bearingDeg, lenM) {
  const b = rad(bearingDeg);
  const dx = Math.sin(b), dy = Math.cos(b);
  const pts = [];
  const n = 16;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    // 轻微 S 弯，看起来像山路
    const bend = Math.sin(t * Math.PI * 2.2) * lenM * 0.06;
    const x = dx * lenM * t - dy * bend;
    const y = dy * lenM * t + dx * bend;
    pts.push(unproject(x, y, lat, lng));
  }
  return pts;
}

/* ---------- 清理旧演示数据 ---------- */
const demoUsernames = RIDERS.map(r => r.u).concat(['keepalive', 'keepalive2']);
const demoUserIds = new Set(db.users.filter(u => demoUsernames.includes(u.username)).map(u => u.id));
const demoTrackIds = new Set(db.tracks.filter(t => TRACKS.some(x => x.code === t.code)).map(t => t.id));

db.runs = db.runs.filter(r => !demoUserIds.has(r.userId) && !demoTrackIds.has(r.trackId));
db.tracks = db.tracks.filter(t => !demoTrackIds.has(t.id));
db.users = db.users.filter(u => !demoUserIds.has(u.id));
Object.keys(db.tokens).forEach(k => { if (demoUserIds.has(db.tokens[k].userId)) delete db.tokens[k]; });

if (!CLEAN) {
  /* ---------- 造车手 ---------- */
  const riders = RIDERS.map(r => {
    const u = {
      id: uid(8), username: r.u, salt,
      hash: hash('demo123456'), nickname: r.nick,
      car: r.car, createdAt: Date.now() - 86400000 * 7
    };
    db.users.push(u);
    return u;
  });

  /* ---------- 造赛道 + 成绩 ---------- */
  TRACKS.forEach(function (t, ti) {
    const route = routeOf(t.lat, t.lng, t.bearing, t.len);
    const start = gateAt(route[0][0], route[0][1], t.bearing, 11);
    const endP = route[route.length - 1];
    const finish = gateAt(endP[0], endP[1], t.bearing, 11);
    const owner = riders[ti % riders.length];
    const track = {
      id: uid(8), code: t.code, ownerId: owner.id, name: t.name, city: t.city, note: '',
      start, finish, splits: [], route: route.map(p => ({ lat: +p[0].toFixed(6), lng: +p[1].toFixed(6) })),
      createdAt: Date.now() - 86400000 * (6 - ti), status: 'approved'
    };
    db.tracks.push(track);

    t.runs.forEach(function (sec, i) {
      const rider = riders[(ti + i) % riders.length];
      db.runs.push({
        id: uid(8), trackId: track.id, userId: rider.id,
        ms: Math.round(sec * 1000),
        dist: t.len + Math.round((i * 7) % 40),
        maxSpeed: 22 + ((i * 3 + ti) % 9),
        avg: +(t.len / sec).toFixed(2),
        car: rider.car, at: Date.now() - 3600000 * (2 + i * 5 + ti)
      });
    });
  });
}

fs.mkdirSync(path.dirname(DB), { recursive: true });
fs.writeFileSync(DB, JSON.stringify(db));
console.log((CLEAN ? '已清除' : '已生成') + '演示数据：用户 ' + db.users.length + '，赛道 ' + db.tracks.length + '，成绩 ' + db.runs.length);
