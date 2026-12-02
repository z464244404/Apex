/* 管理后台端到端测试：真实服务器 + REST
 * 覆盖：管理员登录、待审核赛道、公开列表过滤、审核通过/驳回、用户列表、删除、设置
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 8400 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-admin-'));
const BASE = 'http://127.0.0.1:' + PORT;
const PASS = 'admin-test-8888';

let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? pass++ : fail++; console.log((c ? '  ✓ ' : '  ✗ ') + n + (c || x === undefined ? '' : ' -> ' + JSON.stringify(x))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, p, body, token) {
  const r = await fetch(BASE + p, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d };
}

(async function main() {
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, ADMIN_PASSWORD: PASS }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  srv.stdout.on('data', d => log += d);
  srv.stderr.on('data', d => log += d);
  await sleep(800);

  console.log('管理员登录');
  let r = await call('POST', '/api/admin/login', { password: 'wrong-pass' });
  ok('错误密码被拒', r.status === 401, r.status);
  r = await call('POST', '/api/admin/login', { password: PASS });
  ok('正确密码可以登录', r.status === 200 && r.d.token, r);
  const admin = r.d.token;
  ok('后台接口需要登录', (await call('GET', '/api/admin/overview')).status === 401);

  console.log('用户上传 → 待审核');
  const u = await call('POST', '/api/register', { username: 'rider_a', password: 'abc123456', nickname: '测试车手' });
  const ut = u.d.token;
  const gate = { a: [26.6, 106.699], b: [26.6, 106.701], flip: false };
  const up = await call('POST', '/api/tracks', {
    name: '待审赛道', city: '贵阳', start: gate, finish: { a: [26.601, 106.699], b: [26.601, 106.701], flip: false },
    route: [{ lat: 26.6, lng: 106.7 }, { lat: 26.6005, lng: 106.7005 }]
  }, ut);
  ok('上传成功且标记待审核', up.status === 200 && up.d.pending === true, up.d);
  const tid = up.d.track.id, code = up.d.track.code;

  const pub = await call('GET', '/api/tracks');
  ok('公开列表里看不到待审赛道', !pub.d.tracks.some(t => t.id === tid), pub.d.tracks.length);
  ok('匿名打开分享码被拦', (await call('GET', '/api/tracks/by-code/' + code)).status === 403);
  ok('作者自己能打开', (await call('GET', '/api/tracks/by-code/' + code, null, ut)).status === 200);
  ok('待审赛道不能上榜', (await call('POST', '/api/tracks/' + tid + '/runs', { ms: 60000 }, ut)).status === 403);

  console.log('后台概览与列表');
  const ov = await call('GET', '/api/admin/overview', null, admin);
  ok('概览统计待审数量', ov.d.pending === 1 && ov.d.users >= 1, ov.d);
  const pend = await call('GET', '/api/admin/tracks?status=pending', null, admin);
  ok('待审核列表有这条', pend.d.items.some(t => t.id === tid), pend.d.total);
  const detail = await call('GET', '/api/admin/tracks/' + tid, null, admin);
  ok('详情带路线与作者', detail.d.track.id === tid && detail.d.owner.nickname === '测试车手', detail.d.owner);

  const users = await call('GET', '/api/admin/users?q=测试', null, admin);
  ok('用户列表能搜到', users.d.items.some(x => x.nickname === '测试车手'), users.d.total);

  console.log('审核通过');
  ok('通过接口 OK', (await call('POST', '/api/admin/tracks/' + tid + '/review', { action: 'approve' }, admin)).status === 200);
  const pub2 = await call('GET', '/api/tracks');
  ok('通过后出现在公开列表', pub2.d.tracks.some(t => t.id === tid), pub2.d.tracks.length);
  ok('通过后能上榜', (await call('POST', '/api/tracks/' + tid + '/runs', { ms: 60000, dist: 200 }, ut)).status === 200);
  ok('匿名分享链接可用', (await call('GET', '/api/tracks/by-code/' + code)).status === 200);

  console.log('驳回与删除');
  ok('驳回接口 OK', (await call('POST', '/api/admin/tracks/' + tid + '/review', { action: 'reject' }, admin)).status === 200);
  ok('驳回后公开列表看不到', !(await call('GET', '/api/tracks')).d.tracks.some(t => t.id === tid));
  ok('驳回后分享码不可用', (await call('GET', '/api/tracks/by-code/' + code)).status === 403);

  console.log('设置与用户管理');
  ok('切换自动过审', (await call('PUT', '/api/admin/settings', { autoApprove: true }, admin)).d.autoApprove === true);
  const up2 = await call('POST', '/api/tracks', {
    name: '自动通过赛道', city: '成都', start: gate,
    finish: { a: [26.602, 106.699], b: [26.602, 106.701], flip: false }
  }, ut);
  ok('自动过审生效', up2.d.pending === false && up2.d.track.status === 'approved', up2.d.track.status);
  await call('PUT', '/api/admin/settings', { autoApprove: false }, admin);

  ok('删除赛道', (await call('DELETE', '/api/admin/tracks/' + tid, null, admin)).status === 200);
  ok('删除后详情 404', (await call('GET', '/api/admin/tracks/' + tid, null, admin)).status === 404);

  const uid = u.d.user.id;
  ok('删除用户', (await call('DELETE', '/api/admin/users/' + uid, null, admin)).status === 200);
  ok('删除用户后其赛道一并删除', !(await call('GET', '/api/tracks')).d.tracks.some(t => t.ownerId === uid));
  ok('删除用户后 token 失效', (await call('GET', '/api/me', null, ut)).status === 401);

  console.log('后台页面');
  const page = await fetch(BASE + '/admin.html');
  ok('admin.html 可访问', page.status === 200 && (await page.text()).includes('管理后台'));
  const js = await fetch(BASE + '/js/admin.js');
  ok('admin.js 可访问', js.status === 200);

  srv.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  if (fail && log) console.log('服务器输出:\n' + log.slice(-600));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });

process.on('exit', function () { try { require('child_process').execSync('true'); } catch (e) { } });
