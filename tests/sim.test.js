/* 端到端几何仿真：用「演示跑一遍」同样的折线路径，验证起终点门都会被正确触发 */
const C = require('../js/core.js');

let pass = 0, fail = 0;
function ok(n, c, x) { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (x ? ' -> ' + JSON.stringify(x) : '')); } }

// 起点门：东西向 10m，允许向北通过；终点门在正北 500m，同样允许向北
const start = { a: [30.2400, 120.13995], b: [30.2400, 120.14005], flip: false };
const finish = { a: [30.2445, 120.13995], b: [30.2445, 120.14005], flip: false };
const A = C.gateCenter(start), B = C.gateCenter(finish);

ok('起点门允许方向=正北', Math.abs(C.gateHeading(start)) < 1, C.gateHeading(start));
ok('终点门允许方向=正北', Math.abs(C.gateHeading(finish)) < 1, C.gateHeading(finish));

// 构造演示路径：门前 120m → 门 → 终点门前 70m → 终点门 → 门后 50m
const hS = C.gateHeading(start) * Math.PI / 180;
const hF = C.gateHeading(finish) * Math.PI / 180;
const dS = [Math.sin(hS), Math.cos(hS)];
const dF = [Math.sin(hF), Math.cos(hF)];
const path = [
  C.unproject([-dS[0] * 120, -dS[1] * 120], A),
  A,
  C.unproject([-dF[0] * 70, -dF[1] * 70], B),
  B,
  C.unproject([dF[0] * 50, dF[1] * 50], B)
];
const segs = [];
let total = 0;
for (let i = 1; i < path.length; i++) {
  const len = C.distance(path[i - 1], path[i]);
  segs.push({ a: path[i - 1], b: path[i], len, from: total });
  total += len;
}
ok('演示总里程 ≈ 120+430+70+50 = 670m', Math.abs(total - 670) < 15, total);

function at(m) {
  const seg = segs[segs.length - 1];
  let s = seg;
  for (const g of segs) if (m <= g.from + g.len) { s = g; break; }
  const r = s.len > 0 ? Math.max(0, Math.min(1, (m - s.from) / s.len)) : 0;
  return [s.a[0] + (s.b[0] - s.a[0]) * r, s.a[1] + (s.b[1] - s.a[1]) * r];
}

// 以 16 m/s、0.2s 采样（和 App 演示模式一致），带 ±0.7m 噪声
const speed = 16, dtMs = 200;
let prev = null, startHit = null, finishHit = null, splits = [];
const t0 = 1700000000000;
let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5;

for (let i = 0; i * (dtMs / 1000) * speed <= total + 5; i++) {
  const m = i * (dtMs / 1000) * speed;
  const p = at(m);
  const fix = {
    t: t0 + i * dtMs, acc: 4,
    lat: p[0] + rnd() * 0.7 / 111195, lng: p[1] + rnd() * 0.7 / 111195
  };
  if (prev) {
    const v = C.distance([prev.lat, prev.lng], [fix.lat, fix.lng]) / ((fix.t - prev.t) / 1000);
    if (v > 0.7 && v < 80) {
      if (!startHit) {
        const r = C.segmentCrossGate([prev.lat, prev.lng], [fix.lat, fix.lng], start);
        if (r.hit && r.forward) startHit = { t: prev.t + (fix.t - prev.t) * r.t, m: i * dtMs / 1000 * speed };
      } else if (!finishHit) {
        const r = C.segmentCrossGate([prev.lat, prev.lng], [fix.lat, fix.lng], finish);
        if (r.hit && r.forward) finishHit = { t: prev.t + (fix.t - prev.t) * r.t, m };
      }
    }
  }
  prev = fix;
}

ok('起点门被触发', !!startHit, startHit);
ok('起点触发位置 ≈120m', startHit && Math.abs(startHit.m - 120) < 5, startHit && startHit.m);
ok('起点触发时刻 ≈7.5s', startHit && Math.abs((startHit.t - t0) / 1000 - 7.5) < 0.4, startHit && (startHit.t - t0) / 1000);
ok('终点门被触发', !!finishHit, finishHit);
const runMs = finishHit && startHit ? finishHit.t - startHit.t : 0;
ok('计时 ≈500m/16m/s = 31.25s', Math.abs(runMs / 1000 - 31.25) < 0.6, runMs / 1000);

// 反向穿门不应触发
const revStart = C.segmentCrossGate([30.2405, 120.14], [30.2395, 120.14], start);
ok('反向穿起点门 forward=false', revStart.hit && !revStart.forward, revStart);
const revFinish = C.segmentCrossGate([30.2450, 120.14], [30.2440, 120.14], finish);
ok('反向穿终点门 forward=false', revFinish.hit && !revFinish.forward, revFinish);

// 分段成绩：500m 每 100m 一段
const pts = [];
for (let i = 0; i * dtMs <= runMs; i++) {
  const p = at(120 + i * (dtMs / 1000) * speed);
  pts.push({ t: t0 + startHit.t - t0 + i * dtMs, lat: p[0], lng: p[1] });
}
C.cumulative(pts);
const sp = C.autoSplits(pts, 100);
ok('500m 得到 4~5 个 100m 分段', sp.length >= 4, sp.length);
ok('每段用时 ≈6.25s', sp.every(s => Math.abs(s.ms / 1000 - 6.25 * (sp.indexOf(s) + 1)) < 1.2), sp.map(s => +(s.ms / 1000).toFixed(2)));

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
