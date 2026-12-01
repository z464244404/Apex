const C = require('../js/core.js');
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  -> ' + JSON.stringify(extra) : '')); }
}
function near(a, b, tol) { return Math.abs(a - b) <= (tol || 1e-6); }

console.log('距离 / 方位');
const pA = [30.2400, 120.1400], pB = [30.2500, 120.1400]; // ~1111m 正北
ok('正北 0.01° ≈ 1111m', near(C.distance(pA, pB), 1111, 6), C.distance(pA, pB));
ok('方位 0°', near(C.bearing(pA, pB), 0, 0.2), C.bearing(pA, pB));
ok('方位反向 180°', near(C.bearing(pB, pA), 180, 0.2), C.bearing(pB, pA));
ok('东西向距离对称', near(C.distance(pA, [30.24, 120.15]), C.distance([30.24, 120.15], pA), 1e-9));

console.log('坐标转换');
const g = C.wgs2gcj(30.24, 120.14);
ok('GCJ 偏移在 100~800m 内', (() => { const d = C.distance([30.24, 120.14], g); return d > 100 && d < 800; })(), C.distance([30.24, 120.14], g));
const back = C.gcj2wgs(g[0], g[1]);
ok('GCJ->WGS 往返 < 0.5m', C.distance(back, [30.24, 120.14]) < 0.5, C.distance(back, [30.24, 120.14]));
ok('境外不偏移', C.wgs2gcj(48.85, 2.35)[0] === 48.85);

console.log('门线穿越');
// 门：东西向线段，位于 lat 30.2400，经度 120.1400+-0.001
const gate = { a: [30.2400, 120.1390], b: [30.2400, 120.1410], flip: false };
const gateNorth = C.gateHeading(gate); // 允许方向
// 从南往北穿过
const s1 = [30.2395, 120.1400], s2 = [30.2405, 120.1400];
const r1 = C.segmentCrossGate(s1, s2, gate);
ok('南->北 命中', r1.hit);
ok('穿越点 t≈0.5', near(r1.t, 0.5, 0.02), r1.t);
ok('穿越点纬度≈30.24', near(r1.point[0], 30.24, 1e-4), r1.point);
ok('朝北 = 允许方向', r1.forward === true, { forward: r1.forward, gateNorth });
// 反向：北->南
const r2 = C.segmentCrossGate(s2, s1, gate);
ok('北->南 不算正方向', r2.hit && r2.forward === false, r2);
// flip 后反过来
ok('flip 后北->南为正向', C.segmentCrossGate(s2, s1, Object.assign({}, gate, { flip: true })).forward === true);
// 终点在门线外
ok('从门线端点外绕过 未命中', C.segmentCrossGate([30.2395, 120.1450], [30.2405, 120.1450], gate).hit === false);
// 平行移动
ok('沿门线平行移动 未命中', C.segmentCrossGate([30.2395, 120.1390], [30.2395, 120.1410], gate).hit === false);
// 起点就在门线上
const onLine = C.segmentCrossGate([30.2400, 120.1400], [30.2405, 120.1400], gate);
ok('从门线上出发 命中 t=0', onLine.hit && near(onLine.t, 0, 1e-6), onLine);

console.log('穿越方向向量一致性（4 个朝向）');
{
  // 门为南北向，允许方向应为东西向；从东/西穿过方向相反
  const g2 = { a: [30.2390, 120.1400], b: [30.2410, 120.1400], flip: false };
  const d = C.gateDirection(g2);
  ok('门法线垂直于门', near(d[0] * 0 + d[1], d[1]) && near(Math.abs(d[0]), 1, 1e-6), d);
  const westToEast = C.segmentCrossGate([30.2400, 120.1390], [30.2400, 120.1410], g2);
  const eastToWest = C.segmentCrossGate([30.2400, 120.1410], [30.2400, 120.1390], g2);
  ok('两个方向恰好一正一反', westToEast.forward !== eastToWest.forward, [westToEast.forward, eastToWest.forward]);
  // gateHeading 应与"正向穿越"的实际方位一致
  const hd = C.gateHeading(g2);
  const actual = westToEast.forward ? 90 : 270;
  ok('箭头方位与正向一致', near(((hd - actual + 540) % 360) - 180, 0, 1), { hd, actual });
}

console.log('分段与成绩');
const pts = [];
for (let i = 0; i <= 60; i++) {
  // 每秒 20m 向南，共 1200m
  pts.push({ t: 1000 * i, lat: 30.24 - (20 * i) / 111195, lng: 120.14 });
}
const total = C.cumulative(pts);
ok('累计距离 ≈1200m', near(total, 1200, 6), total);
const sp = C.autoSplits(pts, 100);
ok('100m 分段 12 个', sp.length === 12, sp.length);
ok('第 1 段用时 ≈5s', near(sp[0].ms, 5000, 60), sp[0].ms);
ok('第 1 段速度 ≈20m/s', near(sp[0].v, 20, 0.4), sp[0].v);
ok('自动分段单调递增', sp.every((s, i) => i === 0 || s.ms > sp[i - 1].ms));
ok('平均速度', near(C.avgSpeed(1200, 60000), 20, 1e-9));

console.log('格式化');
ok('fmtTime 1:23.45', C.fmtTime(83450) === '01:23.45', C.fmtTime(83450));
ok('fmtTime 5 分钟', C.fmtTime(305000) === '05:05.00', C.fmtTime(305000));
ok('fmtTime 1 小时', C.fmtTime(3661000) === '1:01:01.00', C.fmtTime(3661000));
ok('fmtTime 非法', C.fmtTime(NaN) === '--:--.--');
ok('fmtDist', C.fmtDist(850) === '850 m' && C.fmtDist(1850) === '1.85 km', [C.fmtDist(850), C.fmtDist(1850)]);

console.log('GPX');
const gpx = C.toGPX([{ t: Date.UTC(2026, 0, 1), lat: 30.24, lng: 120.14, alt: 512.3 }], '龙井 <弯>');
ok('含 trkpt', gpx.includes('<trkpt lat="30.2400000" lon="120.1400000">'));
ok('转义名称', gpx.includes('龙井 &lt;弯&gt;'), gpx.slice(0, 200));
ok('含高程', gpx.includes('<ele>512.3</ele>'));

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
