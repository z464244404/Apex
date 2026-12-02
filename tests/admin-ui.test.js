/* 管理后台界面冒烟测试（jsdom + 假接口） */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'admin.html'), 'utf8')
  .replace(/<script src="vendor\/leaflet\/leaflet.js"><\/script>/, '')
  .replace(/<script src="js\/admin.js"><\/script>/, '');

const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:8126/admin.html' });
const { window } = dom;
const doc = window.document;

const overview = { users: 9, tracks: 7, pending: 2, runs: 32, newUsers7d: 1, runs7d: 12, autoApprove: false };
const tracks = {
  total: 7, page: 1, size: 20, items: [
    { id: 't1', code: 'GY01', name: '黔灵山盘山段', city: '贵阳', status: 'pending', createdAt: Date.now(), owner: '山路野猫', runCount: 3, bestMs: 118400, routePoints: 17, splits: 0 },
    { id: 't2', code: 'HZ01', name: '龙井—九溪', city: '杭州', status: 'approved', createdAt: Date.now(), owner: '浙西小钢炮', runCount: 5, bestMs: 96300, routePoints: 17, splits: 0 }
  ]
};
const users = {
  total: 2, page: 1, size: 20, items: [
    { id: 'u1', nickname: '山路野猫', username: 'demo_cat', car: { model: 'GR86', power: '235hp' }, tracks: 2, runs: 5, bestMs: 118400, createdAt: Date.now(), lastActive: Date.now() }
  ]
};
const runs = { items: [{ nickname: '山路野猫', track: '黔灵山盘山段', ms: 118400, dist: 880, at: Date.now() }] };

window.fetch = function (url) {
  const u = String(url);
  let body = {};
  if (u.indexOf('/api/admin/overview') >= 0) body = overview;
  else if (u.indexOf('/api/admin/tracks') >= 0) body = tracks;
  else if (u.indexOf('/api/admin/users') >= 0) body = users;
  else if (u.indexOf('/api/admin/runs') >= 0) body = runs;
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
};
window.L = { map: () => ({ setView() { return this; }, remove() { }, invalidateSize() { }, fitBounds() { } }), tileLayer: () => ({ addTo() { } }), polyline: () => ({ addTo() { } }), circleMarker: () => ({ addTo() { } }), latLngBounds: () => ({}) };
window.localStorage.setItem('apex.admin.token', 'fake-token');

window.eval(fs.readFileSync(path.join(ROOT, 'js/admin.js'), 'utf8'));

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? '  ✓ ' : '  ✗ ') + n + (c || x === undefined ? '' : ' -> ' + JSON.stringify(x))); };

(async function () {
  await sleep(120);
  ok('已登录直接进后台', !doc.querySelector('#app').classList.contains('hidden'));
  ok('待审核角标显示数量', doc.querySelector('#pendingBadge').textContent === '2', doc.querySelector('#pendingBadge').textContent);
  ok('概览出现统计卡', doc.querySelector('#content').textContent.includes('用户总数'));
  ok('概览出现待审赛道', doc.querySelector('#content').textContent.includes('黔灵山盘山段'));
  ok('待审行有通过按钮', !!doc.querySelector('[data-approve]'));

  // 切到赛道页
  window.location.hash = '#tracks';
  window.dispatchEvent(new window.Event('hashchange'));
  await sleep(120);
  ok('赛道页有搜索框和状态筛选', !!doc.querySelector('#trackQ') && !!doc.querySelector('#statusSel'));
  ok('赛道表渲染两行', doc.querySelectorAll('tbody tr').length === 2, doc.querySelectorAll('tbody tr').length);
  ok('状态标签正确', doc.querySelector('.pill.pending') && doc.querySelector('.pill.approved'));

  // 用户页
  window.location.hash = '#users';
  window.dispatchEvent(new window.Event('hashchange'));
  await sleep(120);
  ok('用户页渲染', doc.querySelector('#content').textContent.includes('山路野猫'));
  ok('用户页有删除按钮', !!doc.querySelector('[data-deluser]'));

  // 成绩页
  window.location.hash = '#runs';
  window.dispatchEvent(new window.Event('hashchange'));
  await sleep(120);
  ok('成绩页渲染', doc.querySelector('#content').textContent.includes('118400') || doc.querySelector('#content').textContent.includes('01:58'));

  // 退出
  doc.querySelector('#logout').click();
  ok('退出后回到登录页', !doc.querySelector('#login').classList.contains('hidden'));

  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
