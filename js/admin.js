/* 弯心 APEX · 管理后台脚本 */
(function () {
  'use strict';
  var KEY = 'apex.admin.token';
  var token = localStorage.getItem(KEY) || '';
  var state = { view: 'overview', tracks: { status: 'all', q: '', page: 1 }, users: { q: '', page: 1 }, pendingBadge: 0 };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var map = null, mapLayer = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[<>&"]/g, function (c) {
      return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c];
    });
  }
  function fmtTime(ms) {
    if (ms == null) return '—';
    var s = Math.floor(ms / 1000) % 60, m = Math.floor(ms / 60000) % 60, h = Math.floor(ms / 3600000);
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return (h ? h + ':' : '') + p(m) + ':' + p(s) + '.' + String(Math.floor(ms / 10) % 100).padStart(2, '0');
  }
  function fmtDate(ts) {
    if (!ts) return '—';
    var d = new Date(ts), n = new Date();
    var same = d.toDateString() === n.toDateString();
    var p = function (x) { return x < 10 ? '0' + x : '' + x; };
    return same ? (p(d.getHours()) + ':' + p(d.getMinutes()))
      : (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function api(path, opts) {
    opts = opts || {};
    var h = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    return fetch('/api/admin' + path, {
      method: opts.method || 'GET', headers: h,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401) { logout(); throw new Error(d.error || '登录已失效'); }
        if (!r.ok) throw new Error(d.error || ('请求失败 ' + r.status));
        return d;
      });
    });
  }
  function toast(msg) {
    var t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:99;' +
      'background:#121a24;border:1px solid rgba(255,255,255,.12);padding:10px 16px;border-radius:10px;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.5)';
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2200);
  }

  /* ---------- 登录 ---------- */
  function showLogin() {
    $('#login').classList.remove('hidden');
    $('#app').classList.add('hidden');
    $('#pass').focus();
  }
  function showApp() {
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
    route();
    loadBadge();
  }
  function logout() {
    token = '';
    localStorage.removeItem(KEY);
    showLogin();
  }

  $('#loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var pass = $('#pass').value;
    $('#loginErr').textContent = '';
    fetch('/api/admin/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pass })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) { $('#loginErr').textContent = res.d.error || '登录失败'; return; }
        token = res.d.token;
        localStorage.setItem(KEY, token);
        $('#pass').value = '';
        showApp();
      }).catch(function () { $('#loginErr').textContent = '连不上服务器'; });
  });

  /* ---------- 路由 ---------- */
  function route() {
    var v = (location.hash || '#overview').slice(1).split('?')[0];
    if (['overview', 'pending', 'tracks', 'users', 'runs'].indexOf(v) < 0) v = 'overview';
    state.view = v;
    Array.prototype.forEach.call(document.querySelectorAll('#nav a'), function (a) {
      a.classList.toggle('on', a.dataset.nav === v);
    });
    var titles = { overview: '概览', pending: '待审核', tracks: '赛道', users: '用户', runs: '成绩' };
    $('#title').textContent = titles[v];
    $('#tools').innerHTML = '';
    ({ overview: viewOverview, pending: viewTracks, tracks: viewTracks, users: viewUsers, runs: viewRuns })[v]();
  }
  window.addEventListener('hashchange', route);

  function loadBadge() {
    api('/overview').then(function (d) {
      state.pendingBadge = d.pending;
      $('#pendingBadge').textContent = d.pending;
      $('#pendingBadge').style.display = d.pending ? '' : 'none';
      $('#autoApprove').checked = !!d.autoApprove;
    }).catch(function () { });
  }

  /* ---------- 概览 ---------- */
  function viewOverview() {
    $('#content').innerHTML = '<div class="empty">加载中…</div>';
    Promise.all([api('/overview'), api('/tracks?status=pending&page=1'), api('/runs?limit=8')]).then(function (r) {
      var o = r[0], pend = r[1], runs = r[2];
      var html = '<div class="cards">' +
        card('用户总数', o.users, '近 7 天新增 ' + o.newUsers7d) +
        card('赛道上传', o.tracks, '待审核 ' + o.pending, o.pending ? 'warn' : '') +
        card('成绩记录', o.runs, '近 7 天 ' + o.runs7d) +
        card('审核模式', o.autoApprove ? '自动' : '人工', o.autoApprove ? '新赛道直接上线' : '新赛道需审核', o.autoApprove ? 'good' : '') +
        '</div>';

      html += '<div class="section-title">待审核赛道 · ' + pend.total + '</div>';
      html += pend.items.length ? tracksTable(pend.items, true) : '<div class="tablewrap"><div class="empty">没有待审核的赛道，干净。</div></div>';

      html += '<div class="section-title">最近成绩</div>';
      html += runsTable(runs.items);
      $('#content').innerHTML = html;
      bindActions();
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; });
  }
  function card(label, value, sub, tone) {
    return '<div class="card ' + (tone || '') + '"><span>' + label + '</span><b>' + value + '</b><span>' + sub + '</span></div>';
  }

  /* ---------- 赛道 ---------- */
  function viewTracks() {
    var t = state.tracks;
    if (state.view === 'pending') t.status = 'pending';
    $('#tools').innerHTML =
      '<select id="statusSel" class="btn" style="height:34px">' +
      ['all', 'pending', 'approved', 'rejected'].map(function (s) {
        var names = { all: '全部状态', pending: '待审核', approved: '已通过', rejected: '已驳回' };
        return '<option value="' + s + '"' + (t.status === s ? ' selected' : '') + '>' + names[s] + '</option>';
      }).join('') + '</select>' +
      '<input id="trackQ" placeholder="搜赛道 / 城市 / 作者 / 分享码" value="' + esc(t.q) + '">' +
      '<button class="btn" id="refresh">刷新</button>';

    $('#statusSel').onchange = function () { t.status = this.value; t.page = 1; viewTracks(); };
    $('#trackQ').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { t.q = this.value.trim(); t.page = 1; viewTracks(); }
    });
    $('#refresh').onclick = viewTracks;

    $('#content').innerHTML = '<div class="empty">加载中…</div>';
    api('/tracks?status=' + encodeURIComponent(t.status) + '&q=' + encodeURIComponent(t.q) + '&page=' + t.page)
      .then(function (d) {
        if (!d.items.length) { $('#content').innerHTML = '<div class="tablewrap"><div class="empty">没有符合条件的数据</div></div>'; return; }
        $('#content').innerHTML = tracksTable(d.items) + pager(d.total, d.page, d.size, function (p) { t.page = p; viewTracks(); });
        bindActions();
      }).catch(function (e) { $('#content').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; });
  }

  function statusPill(s) {
    var names = { pending: '待审核', approved: '已通过', rejected: '已驳回' };
    return '<span class="pill ' + s + '">' + (names[s] || s) + '</span>';
  }

  function tracksTable(items, compact) {
    var rows = items.map(function (t) {
      return '<tr>' +
        '<td class="name"><b>' + esc(t.name) + '</b><small>' + (t.city ? esc(t.city) + ' · ' : '') +
        '分享码 ' + esc(t.code) + '</small></td>' +
        '<td>' + esc(t.owner) + '</td>' +
        '<td>' + statusPill(t.status) + '</td>' +
        '<td class="mono">' + t.runCount + '</td>' +
        '<td class="mono">' + (t.bestMs ? fmtTime(t.bestMs) : '—') + '</td>' +
        '<td class="dim">' + t.routePoints + ' 点</td>' +
        '<td class="dim">' + fmtDate(t.createdAt) + '</td>' +
        '<td class="actions">' +
        '<button class="btn sm" data-detail="' + t.id + '">详情</button>' +
        (t.status !== 'approved' ? '<button class="btn sm primary" data-approve="' + t.id + '">通过</button>' : '') +
        (t.status !== 'rejected' ? '<button class="btn sm danger" data-reject="' + t.id + '">驳回</button>' : '') +
        '</td></tr>';
    }).join('');
    return '<div class="tablewrap"><table><thead><tr>' +
      '<th>赛道</th><th>作者</th><th>状态</th><th>挑战</th><th>最快</th><th>路线</th><th>上传</th><th></th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function viewUsers() {
    var u = state.users;
    $('#tools').innerHTML = '<input id="userQ" placeholder="搜昵称 / 用户名 / 车型" value="' + esc(u.q) + '">' +
      '<button class="btn" id="refresh">刷新</button>';
    $('#userQ').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { u.q = this.value.trim(); u.page = 1; viewUsers(); }
    });
    $('#refresh').onclick = viewUsers;
    $('#content').innerHTML = '<div class="empty">加载中…</div>';
    api('/users?q=' + encodeURIComponent(u.q) + '&page=' + u.page).then(function (d) {
      if (!d.items.length) { $('#content').innerHTML = '<div class="tablewrap"><div class="empty">没有用户</div></div>'; return; }
      var rows = d.items.map(function (x) {
        return '<tr><td class="name"><b>' + esc(x.nickname) + '</b><small>@' + esc(x.username) + '</small></td>' +
          '<td>' + (x.car && x.car.model ? esc(x.car.model) + (x.car.power ? ' · ' + esc(x.car.power) : '') : '<span class="dim">未填</span>') + '</td>' +
          '<td class="mono">' + x.tracks + '</td>' +
          '<td class="mono">' + x.runs + '</td>' +
          '<td class="mono">' + (x.bestMs ? fmtTime(x.bestMs) : '—') + '</td>' +
          '<td class="dim">' + fmtDate(x.createdAt) + '</td>' +
          '<td class="dim">' + (x.lastActive ? fmtDate(x.lastActive) : '—') + '</td>' +
          '<td class="actions"><button class="btn sm danger" data-deluser="' + x.id + '" data-name="' + esc(x.nickname) + '">删除</button></td></tr>';
      }).join('');
      $('#content').innerHTML = '<div class="tablewrap"><table><thead><tr>' +
        '<th>用户</th><th>车辆</th><th>赛道</th><th>成绩</th><th>最快</th><th>注册</th><th>最近</th><th></th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
        pager(d.total, d.page, d.size, function (p) { u.page = p; viewUsers(); });
      bindActions();
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; });
  }

  function viewRuns() {
    $('#tools').innerHTML = '<button class="btn" id="refresh">刷新</button>';
    $('#refresh').onclick = viewRuns;
    $('#content').innerHTML = '<div class="empty">加载中…</div>';
    api('/runs?limit=60').then(function (d) {
      $('#content').innerHTML = runsTable(d.items);
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>'; });
  }

  function runsTable(items) {
    if (!items.length) return '<div class="tablewrap"><div class="empty">还没有成绩</div></div>';
    var rows = items.map(function (r) {
      return '<tr><td class="name"><b>' + esc(r.track) + '</b><small>' + esc(r.nickname) + '</small></td>' +
        '<td class="mono">' + fmtTime(r.ms) + '</td>' +
        '<td class="mono dim">' + (r.dist ? (r.dist >= 1000 ? (r.dist / 1000).toFixed(2) + ' km' : r.dist + ' m') : '—') + '</td>' +
        '<td class="dim">' + fmtDate(r.at) + '</td></tr>';
    }).join('');
    return '<div class="tablewrap"><table><thead><tr><th>赛道 / 车手</th><th>用时</th><th>里程</th><th>时间</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function pager(total, page, size, go) {
    var pages = Math.max(1, Math.ceil(total / size));
    var el = document.createElement('div');
    el.className = 'pager';
    el.innerHTML = '<span>共 ' + total + ' 条 · 第 ' + page + '/' + pages + ' 页</span>' +
      '<button class="btn sm" data-p="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
      '<button class="btn sm" data-p="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>下一页</button>';
    el.querySelectorAll('[data-p]').forEach(function (b) {
      b.onclick = function () { if (!b.disabled) go(Number(b.dataset.p)); };
    });
    var wrap = document.createElement('div');
    wrap.appendChild(el);
    return wrap.innerHTML;
  }

  /* ---------- 行为 ---------- */
  function bindActions() {
    document.querySelectorAll('[data-approve]').forEach(function (b) {
      b.onclick = function () { review(b.dataset.approve, 'approve'); };
    });
    document.querySelectorAll('[data-reject]').forEach(function (b) {
      b.onclick = function () { review(b.dataset.reject, 'reject'); };
    });
    document.querySelectorAll('[data-detail]').forEach(function (b) {
      b.onclick = function () { openDetail(b.dataset.detail); };
    });
    document.querySelectorAll('[data-deluser]').forEach(function (b) {
      b.onclick = function () {
        if (!confirm('删除用户「' + b.dataset.name + '」？他的赛道和成绩也会一起删掉。')) return;
        api('/users/' + b.dataset.deluser, { method: 'DELETE' })
          .then(function () { toast('已删除'); loadBadge(); viewUsers(); })
          .catch(function (e) { toast(e.message); });
      };
    });
  }

  function review(id, action) {
    api('/tracks/' + id + '/review', { method: 'POST', body: { action: action } })
      .then(function () {
        toast(action === 'approve' ? '已通过，赛道现在能跑了' : '已驳回');
        loadBadge();
        (state.view === 'pending' ? viewTracks : route)();
      }).catch(function (e) { toast(e.message); });
  }

  /* ---------- 详情 ---------- */
  function openDetail(id) {
    $('#modal').classList.remove('hidden');
    $('#modalTitle').textContent = '赛道详情';
    $('#modalInfo').innerHTML = '<div class="empty">加载中…</div>';
    $('#modalFoot').innerHTML = '';
    api('/tracks/' + id).then(function (d) {
      var t = d.track, o = d.owner;
      $('#modalTitle').textContent = t.name;
      $('#modalInfo').innerHTML =
        '<dl class="kv">' +
        '<dt>状态</dt><dd>' + statusPill(t.status) + '</dd>' +
        '<dt>城市</dt><dd>' + (esc(t.city) || '<span class="dim">未标注</span>') + '</dd>' +
        '<dt>分享码</dt><dd class="mono">' + esc(t.code) + '</dd>' +
        '<dt>作者</dt><dd>' + (o ? esc(o.nickname) + ' <span class="dim">@' + esc(o.username) + (o.car && o.car.model ? ' · ' + esc(o.car.model) : '') + '</span>' : '已注销') + '</dd>' +
        '<dt>上传时间</dt><dd>' + new Date(t.createdAt).toLocaleString('zh-CN') + '</dd>' +
        '<dt>门宽</dt><dd>' + Math.round(distance(t.start.a, t.start.b)) + ' m / ' + Math.round(distance(t.finish.a, t.finish.b)) + ' m</dd>' +
        '<dt>路线点</dt><dd>' + (t.route || []).length + ' 个</dd>' +
        '<dt>成绩</dt><dd>' + (d.runs.length ? d.runs.map(function (r) { return fmtTime(r.ms) + ' ' + esc(r.nickname); }).join('　') : '<span class="dim">还没有</span>') + '</dd>' +
        '</dl>';
      $('#modalFoot').innerHTML =
        (t.status !== 'approved' ? '<button class="btn primary" data-mact="approve">通过</button>' : '') +
        (t.status !== 'rejected' ? '<button class="btn danger" data-mact="reject">驳回</button>' : '') +
        '<button class="btn" data-mact="close">关闭</button>';
      $('#modalFoot').querySelectorAll('[data-mact]').forEach(function (b) {
        b.onclick = function () {
          var a = b.dataset.mact;
          if (a === 'close') return closeModal();
          review(t.id, a);
          closeModal();
        };
      });
      drawMap(t);
    }).catch(function (e) { $('#modalInfo').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }

  function closeModal() {
    $('#modal').classList.add('hidden');
    if (map) { map.remove(); map = null; }
  }
  $('#modalClose').onclick = closeModal;
  $('#modal').addEventListener('click', function (e) { if (e.target.id === 'modal') closeModal(); });

  function distance(a, b) {
    if (!a || !b) return 0;
    var R = 6371000, r = Math.PI / 180;
    var dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /* 高德瓦片是 GCJ-02，需要把 WGS-84 转过去 */
  function gcj(lat, lng) {
    var A = 6378245.0, EE = 0.00669342162296594323;
    var tLat = function (x, y) {
      var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
      r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
      r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3;
      r += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
      return r;
    };
    var tLng = function (x, y) {
      var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
      r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
      r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3;
      r += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;
      return r;
    };
    var dLat = tLat(lng - 105, lat - 35), dLng = tLng(lng - 105, lat - 35);
    var rad = lat * Math.PI / 180, magic = 1 - EE * Math.sin(rad) * Math.sin(rad), sq = Math.sqrt(magic);
    dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sq)) * Math.PI);
    dLng = (dLng * 180) / ((A / sq) * Math.cos(rad) * Math.PI);
    return [lat + dLat, lng + dLng];
  }

  function drawMap(t) {
    if (map) { map.remove(); map = null; }
    map = L.map('mapPrev', { zoomControl: true, attributionControl: false }).setView([30.2, 120.1], 13);
    L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
      { subdomains: '1234', maxZoom: 18 }).addTo(map);

    var pts = [];
    if (t.route && t.route.length) {
      var line = t.route.map(function (p) { return gcj(p.lat, p.lng); });
      L.polyline(line, { color: '#57b0ff', weight: 5, opacity: .9 }).addTo(map);
      pts = pts.concat(line);
    }
    [['start', '#35e08a'], ['finish', '#ff6b57']].forEach(function (pair) {
      var g = t[pair[0]];
      if (!g || !g.a) return;
      var a = gcj(g.a[0], g.a[1]), b = gcj(g.b[0], g.b[1]);
      L.polyline([a, b], { color: pair[1], weight: 5 }).addTo(map);
      L.circleMarker(a, { radius: 4, color: '#0a1017', weight: 2, fillColor: pair[1], fillOpacity: 1 }).addTo(map);
      L.circleMarker(b, { radius: 4, color: '#0a1017', weight: 2, fillColor: pair[1], fillOpacity: 1 }).addTo(map);
      pts.push(a, b);
    });
    setTimeout(function () {
      map.invalidateSize();
      if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [24, 24] });
    }, 60);
  }

  /* ---------- 设置 ---------- */
  $('#autoApprove').onchange = function () {
    api('/settings', { method: 'PUT', body: { autoApprove: this.checked } })
      .then(function () { toast(this.checked ? '已开启自动通过' : '已切回人工审核'); }.bind(this))
      .catch(function (e) { toast(e.message); });
  };
  $('#logout').onclick = logout;
  $('#changePass').onclick = function () {
    var oldP = prompt('当前密码');
    if (!oldP) return;
    var newP = prompt('新密码（至少 8 位）');
    if (!newP) return;
    api('/password', { method: 'POST', body: { old: oldP, new: newP } })
      .then(function () { toast('密码已修改'); })
      .catch(function (e) { toast(e.message); });
  };

  /* ---------- 启动 ---------- */
  if (token) showApp(); else showLogin();
})();
