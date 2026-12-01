/* 启动时从已有成绩补出赛道路线的测试 */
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

function chain() {
  return {
    addTo() { return this; }, remove() { }, on() { return this; }, off() { return this; },
    setLatLng() { return this; }, setRadius() { return this; }, setStyle() { return this; },
    setView() { return this; }, fitBounds() { return this; }, panTo() { return this; },
    getCenter() { return { lat: 26.6, lng: 106.7 }; }, getZoom() { return 16; },
    clearLayers() { return this; }, removeLayer() { return this; },
    attributionControl: { setPrefix() { } }, setZoom() { }
  };
}
window.L = {
  map: () => chain(), tileLayer: () => chain(), layerGroup: () => chain(),
  marker: () => chain(), divIcon: (o) => o, polyline: () => chain(),
  circleMarker: () => chain(), circle: () => chain(),
  latLngBounds: (a) => ({ pad: () => ({}), pts: a })
};
window.navigator.geolocation = { watchPosition() { return 1; }, clearWatch() { }, getCurrentPosition() { } };

// 预置“老数据”：一条没有路线的赛道 + 一次带轨迹的成绩
const pts = [];
for (let i = 0; i < 40; i++) pts.push({ t: 1700000000000 + i * 1000, lat: 26.6 + i * 0.0002, lng: 106.6995 });
window.localStorage.setItem('ps.tracks.v1', JSON.stringify([{
  id: 't1', name: '老赛道', created: 1700000000000,
  start: { a: [26.6, 106.6990], b: [26.6, 106.7010], flip: false },
  finish: { a: [26.6078, 106.6990], b: [26.6078, 106.7010], flip: false },
  splits: []
}]));
window.localStorage.setItem('ps.runs.v1', JSON.stringify([{
  id: 'r1', trackId: 't1', trackName: '老赛道', ms: 39000,
  dist: 880, maxSpeed: 22, avg: 22.5, splits: [], startedAt: pts[0].t, points: pts
}]));

window.eval(fs.readFileSync(path.join(root, 'js/core.js'), 'utf8'));
window.eval(fs.readFileSync(path.join(root, 'js/app.js'), 'utf8'));

const S = window.PSAPP.S;
const tr = S.tracks[0];
let pass = 0, fail = 0;
function ok(n, c, x) { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + (x !== undefined ? ' -> ' + JSON.stringify(x) : '')); } }

ok('老赛道被加载', !!tr && tr.id === 't1');
ok('启动时自动补出了路线', !!(tr.route && tr.route.length > 5), tr.route && tr.route.length);
ok('路线长度接近成绩里程', tr.routeLen > 700 && tr.routeLen < 1000, tr.routeLen);
ok('补出的路线已写回存储', (JSON.parse(window.localStorage.getItem('ps.tracks.v1'))[0].route || []).length > 5);
ok('已就绪且不报错', S.mode === 'setup');

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
