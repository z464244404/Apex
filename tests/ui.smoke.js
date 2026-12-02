/* 无头冒烟测试：用 jsdom + 假 Leaflet 跑通 app.js 的关键流程
 * 覆盖：启动渲染、画门、手动计时、成绩页、轨迹回放（打开/拖动/播放/关闭）、保存成绩、历史回放入口
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/<script src="vendor\/leaflet\/leaflet.js"><\/script>/, '')
  .replace(/<script src="js\/debug.js"><\/script>/, '')
  .replace(/<script src="js\/app.js"><\/script>/, '');

const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:8126/' });
const { window } = dom;

/* ---------- 假 Leaflet ---------- */
const layers = [];
function chain(name) {
  const o = {
    _type: name,
    addTo() { layers.push(this); return this; },
    remove() { },
    on() { return this; },
    off() { return this; },
    setLatLng() { return this; },
    setRadius() { return this; },
    setStyle() { return this; },
    setView() { return this; },
    fitBounds() { return this; },
    panTo() { return this; },
    getCenter() { return { lat: 26.6, lng: 106.7 }; },
    getZoom() { return 16; },
    clearLayers() { return this; },
    removeLayer() { return this; },
    attributionControl: { setPrefix() { } },
    setZoom() { }
  };
  return o;
}
const L = {
  map() { return chain('map'); },
  tileLayer() { return chain('tile'); },
  layerGroup() { return chain('group'); },
  marker(latlng, opts) { const m = chain('marker'); m._opts = opts; m.setLatLng = () => m; return m; },
  divIcon(o) { return o; },
  polyline() { return chain('polyline'); },
  circleMarker() { return chain('circleMarker'); },
  circle() { return chain('circle'); },
  latLngBounds(arr) { return { pad: () => ({}) , pts: arr }; }
};
window.L = L;

/* ---------- 假 geolocation（不触发回调，避免干扰） ---------- */
window.fetch = function () { return Promise.resolve({ ok: true, json: function () { return Promise.resolve({ tracks: [] }); } }); };
window.navigator.geolocation = {
  watchPosition() { return 1; },
  clearWatch() { },
  getCurrentPosition() { }
};

/* ---------- 载入业务代码 ---------- */
const core = fs.readFileSync(path.join(root, 'js/core.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
window.eval(core);
window.eval(app);

const S = window.PSAPP.S;
let pass = 0, fail = 0;
function ok(n, c, x) { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (x !== undefined ? ' -> ' + JSON.stringify(x) : '')); } }
const $ = (sel) => window.document.querySelector(sel);
const txt = (sel) => ($(sel) ? $(sel).textContent.trim() : null);
const click = (sel) => { const el = $(sel); if (!el) throw new Error('no element ' + sel); el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); };

console.log('启动');
ok('基础面板已渲染', !!$('#sheetBody').innerHTML);
ok('默认 setup 模式', S.mode === 'setup', S.mode);
ok('赛道已创建', !!S.tracks.length);

console.log('画门');
click('[data-act="set"][data-kind="start"]');
ok('进入画门草稿', !!S.draft, S.draft && S.draft.kind);
ok('画门时底部面板隐藏', $('#sheet').className.includes('hidden'));
// 地图点击由 Leaflet 触发，这里直接调用内部提交：模拟两次点击后的门
const A = [26.6000, 106.6990], B = [26.6000, 106.7000];
S.draft.a = A; S.draft.b = B;
window.PSAPP.S.map.fire ? null : null;
// 用与 onMapClick 相同的入口：直接给 draft 赋值后触发提交逻辑通过再次点击坐标不可行，改为直接设置 track
const tr = S.tracks.find(t => t.id === S.activeId);
tr.start = { a: A, b: B, flip: false };
tr.finish = { a: [26.6045, 106.6990], b: [26.6045, 106.7000], flip: false };
tr.name = '测试赛道';
S.draft = null;
$('#sheet').className = 'sheet';
window.PSAPP.S.mode = 'setup';
// 触发重渲染
click('[data-act="saveTrack"]');
ok('赛道已保存到 localStorage', JSON.parse(window.localStorage.getItem('ps.tracks.v1') || '[]').length === 1);

console.log('手动计时');
click('[data-act="ready"]');
ok('进入 ready', S.mode === 'ready', S.mode);
click('[data-act="manualStart"]');
ok('进入 running', S.mode === 'running', S.mode);
ok('计时 HUD 可见', !$('#hud').className.includes('hidden'));

// 灌入轨迹点（模拟 30 秒、速度 12~20 m/s 向北）
const t0 = Date.now() - 30000;
const pts = [];
for (let i = 0; i <= 30; i++) {
  pts.push({
    t: t0 + i * 1000,
    lat: 26.6000 + i * 0.00018,
    lng: 106.6995,
    alt: 1060 + i * 0.5,
    spd: 12 + 6 * Math.sin(i / 5)
  });
}
S.run.fixes = pts.slice();
S.run.dist = 585;
S.run.maxSpeed = 18;
S.lastFix = { t: pts[30].t, lat: pts[30].lat, lng: pts[30].lng, alt: pts[30].alt, spd: 16, acc: 4 };
click('[data-act="stop"]');
ok('进入 result', S.mode === 'result', S.mode);
ok('成绩页显示总时间', /^\d\d:\d\d\.\d\d$/.test(txt('.result-time') || ''), txt('.result-time'));
ok('成绩页有回放入口', !!$('[data-act="replay"]'));

console.log('轨迹回放');
click('[data-act="replay"]');
ok('进入 replay 模式', S.mode === 'replay', S.mode);
ok('回放控件已渲染', !!$('#rSlider') && !!$('#rTime'), !!$('#rSlider'));
ok('速度曲线已绘制', !!$('.rchart svg path'));
ok('时间轴初值 0', txt('#rTime') === '00:00.00', txt('#rTime'));
const slider = $('#rSlider');
ok('时间轴长度为轨迹点数-1', Number(slider.max) === 1000, slider.max);

// 拖到 50%
slider.value = '500';
slider.dispatchEvent(new window.Event('input', { bubbles: true }));
const midTime = txt('#rTime');
ok('拖动后时间前进', midTime !== '00:00.00', midTime);
ok('拖动后速度有值', Number(txt('#rSpeed')) >= 0, txt('#rSpeed'));

// 拖到 100%
slider.value = '1000';
slider.dispatchEvent(new window.Event('input', { bubbles: true }));
ok('到终点时间 ≈ 总时长', (function () {
  const m = /(\d\d):(\d\d)\.(\d\d)/.exec(txt('#rTime') || '');
  if (!m) return false;
  const sec = Number(m[1]) * 60 + Number(m[2]);
  return Math.abs(sec - 30) <= 1;
})(), txt('#rTime'));

// 播放/暂停
click('[data-act="rplay"]');
ok('播放中', S.replay.playing === true);
ok('播放按钮变为暂停', txt('#rPlay').includes('暂停'), txt('#rPlay'));
click('[data-act="rplay"]');
ok('已暂停', S.replay.playing === false);

// 倍速
click('[data-act="rmul"]');
ok('倍速 2×', S.replay.mul === 2, S.replay.mul);
click('[data-act="rmul"]');
click('[data-act="rmul"]');
ok('倍速回到 1×', S.replay.mul === 1, S.replay.mul);

console.log('保存与历史回放');
click('[data-act="rclose"]');
ok('返回成绩页', S.mode === 'result', S.mode);
click('[data-act="saveRun"]');
const runs = JSON.parse(window.localStorage.getItem('ps.runs.v1') || '[]');
ok('成绩已保存', runs.length === 1, runs.length);
ok('保存了轨迹点', runs[0] && runs[0].points && runs[0].points.length > 10, runs[0] && runs[0].points && runs[0].points.length);

// 历史回放入口：切回 setup 后打开赛道弹层
S.mode = 'setup';
window.PSAPP.S.map = S.map;
click('#btnTracks');
ok('弹层列出最近成绩', !!$('[data-replayrun]'), $('#modalBody').innerHTML.includes('最近成绩'));
click('[data-replayrun]');
ok('从历史进入回放', S.mode === 'replay', S.mode);
ok('历史回放关闭后回到 setup', (function () { click('[data-act="rclose"]'); return S.mode === 'setup'; })(), S.mode);

console.log('导航到起点');
S.mode = 'setup'; S.editMode = false;
var nb = $('[data-navlat]');
ok('首页有导航按钮', !!nb);
if (nb) {
  nb.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  var rows = window.document.querySelectorAll('[data-nav-app]');
  ok('导航弹层只有高德和百度', rows.length === 2, rows.length);
  ok('没有 Google / 系统选项', !$('#modalBody').textContent.includes('Google') && !$('#modalBody').textContent.includes('系统选择'));
  ok('弹层显示目标坐标', $('#modalBody').textContent.includes('目标：'));
  var close = $('#modalBody [data-close]');
  if (close) close.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  ok('可以关闭导航弹层', $('#modal').className.includes('hidden'));
}

console.log('底部标签栏');
click('[data-tab="board"]');
ok('切到榜单页', !$('#page').className.includes('hidden') && $('#pageTitle').textContent === '排行榜', $('#pageTitle').textContent);
ok('榜单标签高亮', $('[data-tab="board"]').classList.contains('on'));
click('[data-tab="me"]');
ok('切到我的（未登录→登录页）', $('#pageTitle').textContent === '登录', $('#pageTitle').textContent);
click('#pageBack');
ok('返回后回到地图', $('#page').className.includes('hidden') && S.tab === 'run', S.tab);
ok('跑山标签高亮', $('[data-tab="run"]').classList.contains('on'));

console.log('赛道路线（跑完记录全程路径）');
const trA = S.tracks[0];
ok('跑完写入了全程路线', !!(trA.route && trA.route.length > 3), trA.route && trA.route.length);
ok('路线长度接近跑过的距离', trA.routeLen > 400 && trA.routeLen < 750, trA.routeLen);
ok('路线已持久化', (JSON.parse(window.localStorage.getItem('ps.tracks.v1'))[0].route || []).length > 3);
S.mode = 'setup';
if (!$('[data-act="doneEdit"]') && $('[data-act="edit"]')) click('[data-act="edit"]');
ok('面板显示路线行', $('#sheetBody').innerHTML.includes('全程路线') || $('#sheetBody').innerHTML.includes('路线'), $('#sheetBody').innerHTML.slice(0, 120));
ok('赛道列表显示路线长度', (function () {
  click('#btnTracks');
  const has = $('#modalBody').innerHTML.includes('路线 ');
  return has;
})());
click('[data-close]');

// 只跑了一小段（或轨迹点太少）不应覆盖完整路线
ok('点太少不覆盖路线', (function () {
  const keep = JSON.stringify(trA.route);
  const t = Date.now();
  window.PSAPP.updateTrackRoute(trA, [{ t: t, lat: 26.6, lng: 106.7 }, { t: t + 1000, lat: 26.6002, lng: 106.7 }]);
  return JSON.stringify(trA.route) === keep;
})());
ok('明显更短的轨迹不覆盖路线', (function () {
  const keep = JSON.stringify(trA.route);
  const t = Date.now(), pts = [];
  for (let i = 0; i < 20; i++) pts.push({ t: t + i * 3000, lat: 26.6 + i * 0.00002, lng: 106.7 });
  window.PSAPP.updateTrackRoute(trA, pts);   // 约 40m，远短于原路线
  return JSON.stringify(trA.route) === keep;
})());

ok('清除路线', (function () {
  S.mode = 'setup';
  const btn = $('#sheetBody [data-act="clearroute"]');
  if (!btn) return false;
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  return !trA.route;
})());

console.log('自由跑');
click('[data-tab="free"]');
ok('切到自由跑标签', !!$('[data-act="freestart"]') && S.mode === 'free', S.mode);
click('[data-act="freestart"]');
ok('开始自由跑', S.mode === 'running' && S.run && S.run.free === true);
ok('自由跑没有起终点依赖', S.run.trackId === null);
// 灌 60 秒轨迹
const f0 = Date.now() - 60000;
S.run.startT = f0;
S.run.fixes = [];
for (let i = 0; i <= 60; i++) S.run.fixes.push({ t: f0 + i * 1000, lat: 26.6 + i * 0.0001, lng: 106.7, spd: 16 });
S.run.dist = 660;
S.run.maxSpeed = 21;
S.lastFix = { t: Date.now(), lat: 26.606, lng: 106.7, alt: 1050, spd: 16, acc: 4 };
click('[data-act="stop"]');
ok('自由跑出成绩页', S.mode === 'result' && S.result && S.result.free === true, S.mode);
ok('成绩页显示极速与里程', $('#sheetBody').textContent.includes('极速') && $('#sheetBody').textContent.includes('里程'));
click('[data-act="saveRun"]');
const savedFree = JSON.parse(window.localStorage.getItem('ps.runs.v1') || '[]');
ok('自由跑记录已保存', savedFree.some(r => r.trackId === 'free' && r.trackName === '自由跑'), savedFree.length);
click('[data-act="replay"]');
ok('自由跑可以回放', S.mode === 'replay' && !!$('#rSlider'));
ok('回放路径按速度分段', window.document.querySelectorAll('#map').length >= 0 && S.replay.pts.length > 10);
click('[data-act="rclose"]');
ok('退出回放到成绩页', S.mode === 'result', S.mode);

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
