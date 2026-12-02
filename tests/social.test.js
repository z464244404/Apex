/* 端到端社交功能测试：真实服务器 + jsdom 驱动界面
 * 覆盖：注册登录、我的页面编辑车辆、共享赛道、排行榜、分享码打开、跑完自动上榜
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const PORT = 8300 + Math.floor(Math.random() * 400);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'paoshan-e2e-'));
const BASE = 'http://127.0.0.1:' + PORT;

let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? '  ✓ ' : '  ✗ ') + n + (c || x === undefined ? '' : ' -> ' + JSON.stringify(x))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 4000, step = 80) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const v = fn(); if (v) return v; } catch (e) { }
    await sleep(step);
  }
  return null;
}

(async function main() {
  const srv = global.__srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, AUTO_APPROVE: '1' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let srvLog = '';
  srv.stdout.on('data', d => srvLog += d);
  srv.stderr.on('data', d => srvLog += d);
  await sleep(700);

  // ---- jsdom 环境 ----
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace(/<script src="vendor\/leaflet\/leaflet.js"><\/script>/, '')
    .replace(/<script src="js\/debug.js"><\/script>/, '')
    .replace(/<script src="js\/app.js"><\/script>/, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: BASE + '/' });
  const { window } = dom;

  const chain = () => ({
    addTo() { return this; }, remove() { }, on() { return this; }, off() { return this; },
    setLatLng() { return this; }, setRadius() { return this; }, setStyle() { return this; },
    setView() { return this; }, fitBounds() { return this; }, panTo() { return this; },
    getCenter() { return { lat: 26.6, lng: 106.7 }; }, getZoom() { return 16; },
    clearLayers() { return this; }, removeLayer() { return this; },
    attributionControl: { setPrefix() { } }, setZoom() { }
  });
  window.L = {
    map: () => chain(), tileLayer: () => chain(), layerGroup: () => chain(),
    marker: () => chain(), divIcon: o => o, polyline: () => chain(),
    circleMarker: () => chain(), circle: () => chain(),
    latLngBounds: a => ({ pad: () => ({}), pts: a })
  };
  window.navigator.geolocation = { watchPosition() { return 1; }, clearWatch() { }, getCurrentPosition() { } };
  window.fetch = (url, opts) => fetch(new URL(url, BASE).toString(), opts);

  window.eval(fs.readFileSync(path.join(ROOT, 'js/core.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8'));

  const S = window.PSAPP.S;
  const $ = s => window.document.querySelector(s);
  const click = s => { const el = $(s); if (!el) throw new Error('找不到 ' + s); el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); };
  const type = (s, v) => { const el = $(s); el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };

  console.log('登录注册');
  click('[data-tab="me"]');
  ok('未登录点「我的」进登录页', $('#pageTitle').textContent === '登录', $('#pageTitle').textContent);
  click('#pageRight');                       // 切到注册
  ok('切到注册', $('#pageTitle').textContent === '注册');
  type('#au', 'shaonian');
  type('#ap', 'abc123456');
  type('#an', '山道少年');
  click('#asubmit');
  const logged = await waitFor(() => S.user && S.user.username === 'shaonian');
  ok('注册成功并登录', !!logged, S.user);
  ok('标签栏头像显示昵称首字', $('#tabAva').textContent === '山', $('#tabAva').textContent);

  console.log('我的页面');
  const carBtn = await waitFor(() => $('#carEdit'));
  ok('进入我的页面', $('#pageTitle').textContent === '我的');
  ok('有车辆信息卡', !!carBtn);
  click('#carEdit');
  type('#cm', 'GR86');
  type('#cp', '235hp');
  type('#cd', '后驱');
  type('#ct', 'PS4S');
  click('#carSave');
  const carSaved = await waitFor(() => S.user && S.user.car && S.user.car.model === 'GR86');
  ok('车辆信息保存成功', !!carSaved, S.user && S.user.car);
  ok('车辆信息回显', $('#carcard').textContent.includes('GR86'), $('#carcard').textContent.slice(0, 80));

  console.log('共享赛道');
  // 造一条带门的赛道
  const tr = S.tracks[0];
  tr.name = '黔灵山测试段';
  tr.start = { a: [26.6000, 106.6990], b: [26.6000, 106.7010], flip: false };
  tr.finish = { a: [26.6078, 106.6990], b: [26.6078, 106.7010], flip: false };
  S.activeId = tr.id;
  S.mode = 'setup';
  click('#pageBack');
  ok('关闭页面回到主界面', $('#page').className.includes('hidden'));
  // 主面板此刻是「我的」之前的旧渲染，重新触发一次
  window.PSAPP.renderSheetForTest ? window.PSAPP.renderSheetForTest() : null;
  click('[data-tab="me"]'); await sleep(200);
  click('#pageBack');
  const shareBtn = await waitFor(() => $('[data-act="share"]'));
  ok('面板出现共享按钮', !!shareBtn);
  click('[data-act="share"]');
  const cityInput = await waitFor(() => $('#cityInput'));
  ok('上传前要求填城市', !!cityInput);
  type('#cityInput', '贵阳');
  click('#cityOk');
  const shared = await waitFor(() => tr.shared && tr.shared.code);
  ok('上传后拿到分享码', !!shared, tr.shared);
  ok('赛道记住了城市', tr.city === '贵阳', tr.city);
  ok('分享码弹层显示城市', $('#modalBody').textContent.includes('贵阳'), $('#modalBody').textContent.slice(0, 60));

  const code = tr.shared.code;

  console.log('改城市');
  const renamed = await fetch(BASE + '/api/tracks/' + tr.shared.id, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token },
    body: JSON.stringify({ city: '贵阳·黔灵' })
  }).then(r => r.json()).catch(() => ({}));
  ok('可以修改已上传赛道的城市', renamed.track && renamed.track.city === '贵阳·黔灵', renamed.track && renamed.track.city);
  await fetch(BASE + '/api/tracks/' + tr.shared.id, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token },
    body: JSON.stringify({ city: '贵阳' })
  });

  console.log('城市分组');
  const list1 = await fetch(BASE + '/api/tracks').then(r => r.json());
  ok('列表返回城市统计', list1.cities.some(c => c.city === '贵阳' && c.count === 1), list1.cities);
  ok('列表项带城市字段', list1.tracks[0].city === '贵阳', list1.tracks[0].city);
  // 另一个城市的赛道（由对手上传，顺便验证上传必须登录）
  const r2 = await fetch(BASE + '/api/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'rival', password: 'abc123456', nickname: '对手' })
  }).then(r => r.json());
  ok('未登录上传被拒', (await fetch(BASE + '/api/tracks', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '野赛道', start: { a: [1, 1], b: [1, 2] }, finish: { a: [2, 1], b: [2, 2] } })
  })).status === 401);

  const hzTrack = await fetch(BASE + '/api/tracks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + r2.token },
    body: JSON.stringify({ name: '西湖群山段', city: '杭州', start: { a: [30.24, 120.13], b: [30.24, 120.131] }, finish: { a: [30.25, 120.13], b: [30.25, 120.131] } })
  }).then(r => r.json()).then(d => d.track);
  await fetch(BASE + '/api/tracks/' + hzTrack.id + '/runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + r2.token },
    body: JSON.stringify({ ms: 71000, dist: 900, maxSpeed: 21, avg: 12.7 })
  });
  const hz = await fetch(BASE + '/api/tracks?city=' + encodeURIComponent('杭州')).then(r => r.json());
  ok('按城市筛选只返回该城', hz.tracks.length === 1 && hz.tracks[0].city === '杭州', hz.tracks.map(t => t.city));
  ok('城市统计包含两个城市', (await fetch(BASE + '/api/tracks').then(r => r.json())).cities.length === 2);

  console.log('第二个车手 / 排行榜');
  await fetch(BASE + '/api/me', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + r2.token },
    body: JSON.stringify({ car: { model: 'Type R', power: '320hp' } })
  });
  await fetch(BASE + '/api/tracks/' + tr.shared.id + '/runs', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + r2.token },
    body: JSON.stringify({ ms: 60000, dist: 880, maxSpeed: 26, avg: 14.6 })
  });

  // 自己跑一次（直接结束计时，模拟穿终点）
  click('[data-close]');
  click('[data-act="ready"]');
  ok('从共享赛道进入就绪', S.mode === 'ready', S.mode);
  click('[data-act="manualStart"]');
  ok('开始计时', S.mode === 'running', S.mode);
  const t0 = Date.now() - 62000;
  S.run.startT = t0;                    // 模拟已经跑了 62 秒
  S.run.fixes = [];
  for (let i = 0; i <= 62; i++) S.run.fixes.push({ t: t0 + i * 1000, lat: 26.6 + i * 0.0001, lng: 106.7, spd: 20 });
  S.run.dist = 880;
  S.run.maxSpeed = 26;
  S.lastFix = { t: Date.now(), lat: 26.6062, lng: 106.7, alt: 1050, spd: 20, acc: 4 };
  click('[data-act="stop"]');
  ok('进入成绩页', S.mode === 'result', S.mode);
  const submitted = await waitFor(() => S.result && S.result.submitted);
  ok('成绩自动上榜', !!submitted, S.result && S.result.submitted);
  ok('成绩页显示名次', $('#sheetBody').textContent.includes('第 ' + (submitted ? submitted.rank : '?') + ' 名'), $('#sheetBody').textContent.slice(0, 120));

  click('[data-act="board"]');
  const boardRows = await waitFor(() => window.document.querySelectorAll('#pageBody .brow').length >= 2);
  ok('排行榜显示两人', !!boardRows, window.document.querySelectorAll('#pageBody .brow').length);
  ok('自己那行被高亮', !!window.document.querySelector('#pageBody .brow.me'));
  ok('别人成绩排第一', $('#pageBody .brow').textContent.includes('对手'), $('#pageBody .brow').textContent);

  console.log('榜单筛选（搜索 + 城市下拉）');
  click('[data-tab="board"]');
  await sleep(400);
  const sel = await waitFor(() => $('#boardCity'));
  ok('榜单出现城市下拉', !!sel && sel.options.length >= 3, sel && sel.options.length);
  ok('下拉里有贵阳和杭州', $('#boardCity').textContent.includes('贵阳') && $('#boardCity').textContent.includes('杭州'));

  sel.value = '贵阳';
  sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(80);
  ok('选贵阳只剩一条', window.document.querySelectorAll('#pageBody .brow').length === 1, window.document.querySelectorAll('#pageBody .brow').length);
  ok('结果确实是贵阳那条', $('#pageBody').textContent.includes('黔灵山测试段'));

  const inp = $('#boardSearch');
  inp.value = '西湖';
  inp.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(80);
  ok('城市+关键词无结果时给空状态', $('#pageBody').textContent.includes('没有匹配'));

  sel.value = '';
  sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(80);
  ok('清空城市后搜到杭州赛道', window.document.querySelectorAll('#pageBody .brow').length === 1 && $('#pageBody').textContent.includes('西湖群山段'));

  inp.value = '';
  inp.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(80);
  ok('清空关键词显示全部', window.document.querySelectorAll('#pageBody .brow').length === 2, window.document.querySelectorAll('#pageBody .brow').length);

  click('#boardMine');
  await sleep(80);
  ok('「我上传的」只剩自己的', window.document.querySelectorAll('#pageBody .brow').length === 1 && $('#pageBody').textContent.includes('黔灵山测试段'));
  click('#boardMine');

  console.log('首页快捷入口');
  click('[data-tab="run"]');
  await sleep(120);
  for (let i = 0; i < 5 && !$('[data-act="nearby"]'); i++) {
    if ($('[data-act="again"]')) click('[data-act="again"]');
    else if ($('[data-act="doneEdit"]')) click('[data-act="doneEdit"]');
    else if ($('[data-act="edit"]')) click('[data-act="edit"]');
    await sleep(120);
  }
  if (!$('[data-act="nearby"]')) {
    console.log('    [debug] mode=', S.mode, 'edit=', S.editMode,
      'sheet=', ($('#sheetBody').textContent || '').slice(0, 60).replace(/\s+/g, ' '),
      'foot=', ($('#sheetFoot').textContent || '').trim());
  }
  const homeCard = await waitFor(() => $('[data-act="nearby"]'));
  ok('首页显示当前赛道卡', !!homeCard);
  ok('首页有附近赛道入口', !!$('[data-act="nearby"]'));
  ok('首页有排行榜入口', !!$('[data-act="boardtab"]'));
  ok('首页有我的入口', !!$('[data-act="metab"]'));
  const nearCount = await waitFor(() => S.nearby && S.nearby.length >= 1);
  ok('附近赛道已加载', !!nearCount, S.nearby && S.nearby.length);

  // 共享/已上传赛道：不能改起终点
  ok('共享赛道没有编辑入口', !$('[data-act="edit"]') && !!$('[data-act="board"]'));
  ok('首页标注由作者设定', $('#sheetBody').textContent.includes('由作者设定'));

  // 自定义（未上传）赛道：可以编辑
  const mine = {
    id: 'local-test', name: '自定义练习道', created: Date.now(), splits: [],
    start: { a: [26.6, 106.699], b: [26.6, 106.701], flip: false },
    finish: { a: [26.601, 106.699], b: [26.601, 106.701], flip: false }
  };
  S.tracks.unshift(mine); S.activeId = mine.id; S.editMode = false; S.mode = 'setup'; S.result = null;
  click('[data-tab="free"]');
  await sleep(60);
  click('[data-tab="run"]');
  await sleep(80);
  ok('自定义赛道有编辑入口', !!$('[data-act="edit"]'));
  click('[data-act="edit"]');
  await sleep(60);
  ok('点编辑进入赛道编辑', !!$('[data-act="doneEdit"]'));
  ok('编辑面板能设置起点', !!$('[data-act="set"][data-kind="start"]'));

  console.log('分享码打开');
  const res = await fetch(BASE + '/?s=' + code).then(r => r.status);
  ok('分享链接可访问', res === 200, res);

  await sleep(300);
  srv.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  if (fail && srvLog) console.log('服务器输出:\n' + srvLog.slice(-800));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

// 异常退出时不要留下服务器进程
process.on('exit', function () {
  try { if (global.__srv) global.__srv.kill(); } catch (e) { }
});
