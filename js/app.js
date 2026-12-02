/* 弯心 APEX · 主程序 */
(function () {
  'use strict';

  var C = window.PSCore;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var LS = { tracks: 'ps.tracks.v1', runs: 'ps.runs.v1', cfg: 'ps.cfg.v1' };

  var S = {
    tracks: [], activeId: null,
    mode: 'setup',            // setup | ready | running | result
    draft: null,              // 正在地图上画的门
    layerKey: 'gaode',
    datum: 'gcj',
    map: null, base: null,
    gatesLayer: null, liveLayer: null,
    buf: [], lastFix: null, lastKnown: null,
    run: null, result: null,
    simActive: false, simTimer: null,
    watchId: null, timerId: null,
    audio: null, wakeLock: null,
    follow: true, spd: 0,
    user: null, token: load('ps.token.v1', ''), page: null, carEdit: false, tab: 'run',
    editMode: false, nearby: null, nearbyLoaded: false
  };

  /* ---------------- 基础工具 ---------------- */
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function load(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('存储空间不足，已忽略部分记录', true); } }

  var toastTimer = null;
  function toast(msg, bad) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast hidden'; }, 2600);
  }

  var hintTimer = null;
  function showHint(html, ms) {
    var h = $('#hint');
    h.innerHTML = '<span>' + html + '</span><button class="x">✕</button>';
    h.className = 'hint';
    h.querySelector('.x').onclick = hideHint;
    clearTimeout(hintTimer);
    if (ms) hintTimer = setTimeout(hideHint, ms);
  }
  function hideHint() { $('#hint').className = 'hint hidden'; }

  function beep(kind) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      S.audio = S.audio || new AC();
      var ac = S.audio;
      if (ac.state === 'suspended') ac.resume();
      var seq = kind === 'finish' ? [[880, .12], [1320, .18]] : kind === 'start' ? [[660, .1], [990, .16]] : [[1180, .09]];
      var t0 = ac.currentTime;
      seq.forEach(function (n, i) {
        var o = ac.createOscillator(), g = ac.createGain();
        o.type = 'sine'; o.frequency.value = n[0];
        g.gain.setValueAtTime(0.0001, t0 + i * .16);
        g.gain.exponentialRampToValueAtTime(.5, t0 + i * .16 + .02);
        g.gain.exponentialRampToValueAtTime(.0001, t0 + i * .16 + n[1]);
        o.connect(g).connect(ac.destination);
        o.start(t0 + i * .16); o.stop(t0 + i * .16 + n[1] + .02);
      });
    } catch (e) { }
  }
  function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { } }

  function keepAwake(on) {
    if (on) {
      if ('wakeLock' in navigator) {
        navigator.wakeLock.request('screen').then(function (l) { S.wakeLock = l; }).catch(function () { });
      }
    } else if (S.wakeLock) { try { S.wakeLock.release(); } catch (e) { } S.wakeLock = null; }
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 5000);
  }

  /* ---------------- 赛道数据 ---------------- */
  function activeTrack() {
    for (var i = 0; i < S.tracks.length; i++) if (S.tracks[i].id === S.activeId) return S.tracks[i];
    return null;
  }
  function ensureTrack() {
    var t = activeTrack();
    if (t) return t;
    t = newTrack();
    S.tracks.unshift(t);
    S.activeId = t.id;
    persistTracks();
    return t;
  }
  function newTrack() {
    return {
      id: uid(), name: '未命名赛道', start: null, finish: null, splits: [],
      created: Date.now(), best: null, runs: 0
    };
  }
  function persistTracks() { save(LS.tracks, S.tracks); }

  function normGate(a, b) { return { a: a, b: b, flip: false }; }

  function gateSummary(g) {
    if (!g || !g.a || !g.b) return { set: false, text: '未设置 · 点「设置」在地图上画门' };
    var len = C.gateLength(g);
    var hd = Math.round(C.gateHeading(g));
    return { set: true, text: '门宽 ' + len.toFixed(0) + ' m · 通过方向 ' + hd + '°' };
  }

  /* ---------------- 地图 ---------------- */
  var BASES = {
    gaode: {
      datum: 'gcj', label: '高德路网', note: '中文路名，山路弯道清晰',
      url: 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
      subdomains: '1234', maxZoom: 18, attr: '© 高德地图 AutoNavi'
    },
    gaodesat: {
      datum: 'gcj', label: '高德卫星', note: '看真实路面与护栏',
      url: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
      subdomains: '1234', maxZoom: 18, attr: '© 高德地图 AutoNavi'
    },
    osm: {
      datum: 'wgs', label: 'OSM 标准', note: '开源地图，无需国内服务',
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      subdomains: 'abc', maxZoom: 19, attr: '© OpenStreetMap contributors'
    }
  };

  function toMap(p) { return S.datum === 'gcj' ? C.wgs2gcj(p[0], p[1]) : [p[0], p[1]]; }
  function fromMap(ll) { return S.datum === 'gcj' ? C.gcj2wgs(ll.lat, ll.lng) : [ll.lat, ll.lng]; }

  function initMap() {
    var cfg = load(LS.cfg, {});
    S.layerKey = cfg.layerKey && BASES[cfg.layerKey] ? cfg.layerKey : 'gaode';
    S.map = L.map('map', {
      zoomControl: false, attributionControl: true, preferCanvas: false,
      doubleClickZoom: false, zoomSnap: 0.25, maxZoom: 19, minZoom: 4
    }).setView(cfg.view || [30.2405, 120.1215], cfg.zoom || 14);
    S.map.attributionControl.setPrefix(false);
    S.gatesLayer = L.layerGroup().addTo(S.map);
    S.liveLayer = L.layerGroup().addTo(S.map);
    setBase(S.layerKey, true);

    S.map.on('click', onMapClick);
    S.map.on('dragstart', function () { S.follow = false; });
    S.map.on('moveend', function () {
      var c = S.map.getCenter();
      var cfg2 = load(LS.cfg, {});
      cfg2.view = [c.lat, c.lng]; cfg2.zoom = S.map.getZoom();
      save(LS.cfg, cfg2);
    });
  }

  function setBase(key, silent) {
    var cfg = BASES[key];
    if (!cfg) return;
    if (S.base) { S.map.removeLayer(S.base); S.base = null; }
    S.datum = cfg.datum;
    S.base = L.tileLayer(cfg.url, {
      subdomains: cfg.subdomains, maxZoom: 19, maxNativeZoom: cfg.maxZoom,
      detectRetina: false, crossOrigin: true, keepBuffer: 3, attribution: cfg.attr
    });
    var errs = 0;
    S.base.on('tileerror', function () {
      errs++;
      if (errs === 6 && !silent) toast('地图瓦片加载失败，可在「图层」里换一个底图');
    });
    S.base.addTo(S.map);
    S.layerKey = key;
    var c = load(LS.cfg, {}); c.layerKey = key; save(LS.cfg, c);
    renderGates();
    if (S.lastFix) setCar(S.lastFix);
  }

  /* ---------------- 车辆标记 ---------------- */
  var carMarker = null, accCircle = null;

  function setCar(fix) {
    var ll = toMap([fix.lat, fix.lng]);
    if (!carMarker) {
      carMarker = L.marker(ll, {
        icon: L.divIcon({ className: 'car-dot', iconSize: [16, 16] }),
        interactive: false, zIndexOffset: 1000
      }).addTo(S.liveLayer);
      accCircle = L.circle(ll, { radius: fix.acc || 10, color: '#35e08a', weight: 1, opacity: .5, fillOpacity: .07, interactive: false }).addTo(S.liveLayer);
    } else {
      carMarker.setLatLng(ll);
      accCircle.setLatLng(ll);
      accCircle.setRadius(Math.max(fix.acc || 8, 8));
    }
    if (S.follow) S.map.panTo(ll, { animate: true, duration: .4 });
  }

  /* ---------------- 门的绘制 ---------------- */
  var COLORS = { start: '#35e08a', finish: '#ff6b57', split: '#4aa8ff' };
  var LABELS = { start: '起点', finish: '终点' };

  function gateObjects(g, kind, label, editable) {
    var color = COLORS[kind];
    var a = toMap(g.a), b = toMap(g.b);
    var objs = [];
    objs.push(L.polyline([a, b], { color: color, weight: 5, opacity: .95, lineCap: 'round' }));
    var mid = toMap(C.gateCenter(g));
    var hd = C.gateHeading(g);
    var icon = L.divIcon({
      className: 'arrow-icon', iconSize: [20, 20],
      html: '<div style="transform:rotate(' + hd + 'deg)"><svg width="20" height="20" viewBox="0 0 20 20">' +
        '<path d="M10 1.5 L16.5 15 L10 11.8 L3.5 15 Z" fill="' + color + '" stroke="rgba(0,0,0,.5)" stroke-width="1"/></svg></div>'
    });
    objs.push(L.marker(mid, { icon: icon, interactive: false, zIndexOffset: 500 }));
    var dirv = C.gateDirection(g);
    var labPos = C.unproject([-dirv[0] * 11, -dirv[1] * 11], mid);
    var lab = L.divIcon({ className: 'gate-label ' + kind, html: label, iconSize: [0, 0] });
    objs.push(L.marker(labPos, { icon: lab, interactive: false, zIndexOffset: 600 }));

    [[a, 'a'], [b, 'b']].forEach(function (pair) {
      var m = L.marker(pair[0], {
        draggable: !!editable, icon: L.divIcon({ className: 'ep-dot', iconSize: [14, 14], html: '<div style="width:14px;height:14px;border-radius:50%;background:' + color + ';border:2.5px solid #0a1017;box-shadow:0 0 0 1px ' + color + '"></div>' }),
        zIndexOffset: 700
      });
      m.on('drag', function (e) {
        var p = fromMap(e.target.getLatLng());
        g[pair[1]] = p;
        m.setLatLng(toMap(p));
        redrawDraftLine();
      });
      m.on('dragend', function () {
        if (gateOK(g)) persistTracks();
        renderGates(true);
      });
      objs.push(m);
    });
    return objs;
  }

  function gateOK(g) { return g && g.a && g.b && C.gateLength(g) > 0.5; }

  function renderGates(skipDraft) {
    S.gatesLayer.clearLayers();
    var freeCtx = S.mode === 'free' || (S.run && S.run.free);
    var tr = activeTrack();
    if (tr && !freeCtx) {
      drawRoute(tr);
      var canDrag = S.mode === 'setup' && !tr.shared;
      if (gateOK(tr.start)) gateObjects(tr.start, 'start', '起点', canDrag).forEach(function (o) { o.addTo(S.gatesLayer); });
      if (gateOK(tr.finish)) gateObjects(tr.finish, 'finish', '终点', canDrag).forEach(function (o) { o.addTo(S.gatesLayer); });
      (tr.splits || []).forEach(function (g, i) {
        if (gateOK(g)) gateObjects(g, 'split', '分段 ' + (i + 1), canDrag).forEach(function (o) { o.addTo(S.gatesLayer); });
      });
      drawTrackLine(tr);
    }
    drawDraft();
  }

  function drawRoute(tr) {
    if (S.mode === 'replay') return;            // 回放时用彩色轨迹，避免叠线
    if (!tr.route || tr.route.length < 2) return;
    var pts = tr.route.map(function (p) { return toMap([p.lat, p.lng]); });
    // 描边 + 主线，让路线在底图上更清楚
    L.polyline(pts, { color: '#0a1017', weight: 8, opacity: .5, interactive: false, lineCap: 'round' }).addTo(S.gatesLayer);
    L.polyline(pts, { color: '#57b0ff', weight: 4.5, opacity: .85, interactive: false, lineCap: 'round' }).addTo(S.gatesLayer);
  }

  function drawTrackLine(tr) {
    // 没有跑过的路线时，才画起终点之间的示意虚线
    if (tr.route && tr.route.length > 1) return;
    if (gateOK(tr.start) && gateOK(tr.finish)) {
      L.polyline([toMap(C.gateCenter(tr.start)), toMap(C.gateCenter(tr.finish))], {
        color: '#7f8c9b', weight: 2, opacity: .45, dashArray: '4 8', interactive: false
      }).addTo(S.gatesLayer);
    }
  }

  var draftLine = null, draftPts = [];
  function drawDraft() {
    if (draftLine) { S.gatesLayer.removeLayer(draftLine); draftLine = null; }
    if (!S.draft) return;
    if (S.draft.a && S.draft.b) {
      draftLine = L.polyline([toMap(S.draft.a), toMap(S.draft.b)], {
        color: COLORS[S.draft.kind], weight: 4, opacity: .8, dashArray: '6 6'
      }).addTo(S.gatesLayer);
    } else if (S.draft.a) {
      draftLine = L.circleMarker(toMap(S.draft.a), { radius: 6, color: COLORS[S.draft.kind], fillOpacity: .8 }).addTo(S.gatesLayer);
    }
  }
  function redrawDraftLine() { if (draftLine) { S.gatesLayer.removeLayer(draftLine); draftLine = null; } }

  /* ---------------- 画门交互 ---------------- */
  function beginSet(kind, splitId) {
    S.draft = { kind: kind, splitId: splitId || null, a: null, b: null };
    S.follow = false;
    document.getElementById('sheet').classList.add('hidden');
    showHint('点地图画计时门：<b>第一下</b>是门的一端，<b>第二下</b>是另一端。门线最好与路面垂直。');
    renderGates();
    renderSheet();
  }

  function onMapClick(e) {
    if (!S.draft) return;
    var p = fromMap(e.latlng);
    var d = S.draft;
    if (!d.a) {
      d.a = p;
      showHint('再点一下确定门的<b>另一端</b>。门宽建议 6~15 m：太窄容易漏测，太宽可能误触发。');
      renderGates();
    } else {
      d.b = p;
      var len = C.distance(d.a, d.b);
      if (len < 3) {
        // 两次点在同一个地方：按当前行进方向自动生成一条 12 m 宽的门
        var hd = currentHeading();
        var o = d.a;
        var half = 6;
        d.a = C.unproject([-Math.sin(hd * Math.PI / 180) * half, -Math.cos(hd * Math.PI / 180) * half], o);
        d.b = C.unproject([Math.sin(hd * Math.PI / 180) * half, Math.cos(hd * Math.PI / 180) * half], o);
        toast('门宽 12 m，按当前朝向生成');
      }
      commitDraft();
    }
  }

  function currentHeading() {
    if (S.buf.length >= 2) {
      var a = S.buf[S.buf.length - 2], b = S.buf[S.buf.length - 1];
      if (C.distance([a.lat, a.lng], [b.lat, b.lng]) > 3) return C.bearing([a.lat, a.lng], [b.lat, b.lng]);
    }
    return 0;
  }

  function commitDraft() {
    var d = S.draft;
    var tr = ensureTrack();
    var gate = normGate(d.a, d.b);
    if (d.kind === 'split') {
      tr.splits = tr.splits || [];
      if (d.splitId) {
        var idx = tr.splits.findIndex(function (x) { return x.id === d.splitId; });
        if (idx >= 0) tr.splits[idx] = Object.assign({ id: d.splitId }, gate);
      } else {
        tr.splits.push(Object.assign({ id: uid() }, gate));
      }
    } else {
      tr[d.kind] = gate;
    }
    S.draft = null;
    persistTracks();
    hideHint();
    endDraftUI();
    renderGates();
    renderSheet();
    toast(LABELS[d.kind] ? LABELS[d.kind] + '门已设置' : '分段门已设置');
    beep('split');
  }

  function endDraftUI() { var sh = document.getElementById('sheet'); sh.classList.remove('compact', 'hidden'); setTimeout(syncSheetHeight, 30); }
  function cancelDraft() { S.draft = null; hideHint(); endDraftUI(); renderGates(); renderSheet(); }

  /* ---------------- 语音/提示辅助 ---------------- */

  // 地图可视区域被底部面板挡住一块，全览时把内容压到上半部分
  function mapFitOpts() {
    var sh = ($('#sheet') && $('#sheet').offsetHeight) || 220;
    var tab = ($('#tabbar') && $('#tabbar').offsetHeight) || 56;
    return {
      paddingTopLeft: [28, 96],
      paddingBottomRight: [28, sh + tab + 24],
      maxZoom: 17
    };
  }

  function fitTrack() {
    var tr = activeTrack(); if (!tr) return;
    var pts = [];
    [tr.start, tr.finish].concat(tr.splits || []).forEach(function (g) { if (gateOK(g)) pts.push(toMap(g.a), toMap(g.b)); });
    (tr.route || []).forEach(function (p) { pts.push(toMap([p.lat, p.lng])); });
    S.follow = false;
    if (!pts.length) {
      if (S.lastFix) { S.map.setView(toMap([S.lastFix.lat, S.lastFix.lng]), 17); return; }
      toast('还没有设置起点/终点门');
      return;
    }
    if (pts.length === 1) {
      S.map.setView(pts[0], 18);
    } else {
      S.map.fitBounds(L.latLngBounds(pts), mapFitOpts());
    }
  }

  function locateMe() {
    if (!S.lastFix) { toast('还没拿到定位，走到开阔处等一下'); return; }
    S.follow = true;
    S.map.setView(toMap([S.lastFix.lat, S.lastFix.lng]), Math.max(S.map.getZoom(), 17), { animate: true });
  }

  /* ---------------- GPS ---------------- */
  function startGPS() {
    if (!navigator.geolocation) { setGpsChip('bad', '不支持定位'); toast('此浏览器不支持定位', true); return; }
    var first = true;
    if (S.watchId != null) { try { navigator.geolocation.clearWatch(S.watchId); } catch (e) { } }
    S.watchId = navigator.geolocation.watchPosition(function (pos) {
      onFix({
        t: pos.timestamp || Date.now(),
        lat: pos.coords.latitude, lng: pos.coords.longitude,
        acc: pos.coords.accuracy, alt: pos.coords.altitude,
        hdg: pos.coords.heading, spd: pos.coords.speed, fake: false
      });
      if (first) { first = false; setTimeout(function () { if (S.mode === 'setup') fitTrack(); }, 600); }
    }, function (err) {
      var m = err.code === 1 ? '定位权限被拒绝' : err.code === 2 ? '无定位信号' : '定位超时';
      setGpsChip('bad', m);
      if (err.code === 1) {
        var h = $('#hint');
        h.innerHTML = '<span>拿不到定位。先确认用 <b>Chrome</b> 打开本页（自带浏览器常禁用定位），' +
          '再点地址栏左边的<b>锁/信息图标</b> → 位置信息 → 允许。<button class="retry">重试</button></span>';
        h.className = 'hint warn';
        $('.retry', h).onclick = function () { hideHint(); startGPS(); };
        clearTimeout(hintTimer);
      } else if (S.mode === 'setup') {
        toast(m + '：换个开阔位置再试', true);
      }
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }

  function setGpsChip(cls, text) {
    var chip = $('#gpsChip');
    chip.className = 'gps-chip ' + (cls || '');
    $('#gpsText').textContent = text;
  }

  function onFix(fix) {
    if (S.simActive && !fix.fake) return;   // 演示模式时忽略真实 GPS
    var prev = S.lastFix;
    if (prev) {
      var dt = (fix.t - prev.t) / 1000;
      var d = C.distance([prev.lat, prev.lng], [fix.lat, fix.lng]);
      if (dt > 0 && d > 0) {
        var v = d / dt;
        if (v < 90) { S.spd = fix.spd != null && fix.spd >= 0 ? fix.spd * .35 + S.spd * .65 : S.spd * .55 + v * .45; }
      }
    } else if (fix.spd != null && fix.spd >= 0) {
      S.spd = fix.spd;
    }
    fix.speed = S.spd;
    S.lastFix = fix;

    // 统计实际定位更新频率（最近 6 个点的平均间隔）
    S.fixTimes = S.fixTimes || [];
    S.fixTimes.push(fix.t);
    if (S.fixTimes.length > 6) S.fixTimes.shift();
    if (S.fixTimes.length >= 3) {
      var span = (S.fixTimes[S.fixTimes.length - 1] - S.fixTimes[0]) / 1000;
      S.rate = span > 0 ? (S.fixTimes.length - 1) / span : 0;
    }
    S.lastKnown = fix;

    if (!fix.acc || fix.acc <= 60) {
      S.buf.push(fix);
      if (S.buf.length > 120) S.buf.shift();
    }
    updateGpsUI(fix);
    if (fix.acc == null || fix.acc <= 40) setCar(fix);
    if (!S.nearbyLoaded && (!S.nearbyT || Date.now() - S.nearbyT > 20000)) loadNearby();

    if (S.mode === 'ready') tryStart(prev, fix);
    else if (S.mode === 'running') {
      if (S.run && S.run.free) freeTick(prev, fix);
      else tryProgress(prev, fix);
    }
  }

  function updateGpsUI(fix) {
    var acc = fix.acc;
    if (acc == null) { setGpsChip('', '定位中…'); return; }
    var cls = acc <= 12 ? 'ok' : acc <= 30 ? 'warn' : 'bad';
    setGpsChip(cls, '±' + Math.round(acc) + ' m · ' + Math.round((fix.speed || 0) * 3.6) + ' km/h');
    var el = $('#accInfo');
    if (el) el.textContent = '精度 ±' + Math.round(acc) + ' m' + (S.rate ? ' · 采样 ' + S.rate.toFixed(1) + ' Hz' : '');
  }

  /* ---------------- 计时引擎 ---------------- */
  function crossInfo(prev, fix, gate) {
    if (!prev || !gateOK(gate)) return null;
    if (!(prev.acc <= 45 && fix.acc <= 45)) return null;
    var dt = (fix.t - prev.t) / 1000;
    if (dt <= 0 || dt > 20) return null;
    var dist = C.distance([prev.lat, prev.lng], [fix.lat, fix.lng]);
    var v = dist / dt;
    if (v < 0.7 || v > 80) return null;       // 静止抖动或跳点
    var r = C.segmentCrossGate([prev.lat, prev.lng], [fix.lat, fix.lng], gate);
    if (!r.hit) return null;
    var t = prev.t + (fix.t - prev.t) * r.t;
    return {
      hit: true, forward: r.forward, speed: v, time: t,
      point: { t: t, lat: r.point[0], lng: r.point[1], acc: Math.max(prev.acc, fix.acc) * 0.7, alt: lerp(prev.alt, fix.alt, r.t) }
    };
  }
  function lerp(a, b, t) { return (a == null || b == null) ? (a != null ? a : b) : a + (b - a) * t; }

  function tryStart(prev, fix) {
    var tr = activeTrack(); if (!tr || !tr.start) return;
    var x = crossInfo(prev, fix, tr.start);
    if (!x || !x.forward) return;
    startRun(x.point, x.time);
  }

  function startRun(point, time, manual) {
    var tr = ensureTrack();
    stopReplay();
    S.mode = 'running';
    S.follow = true;
    S.run = {
      trackId: tr.id, name: tr.name, startT: time || Date.now(), endT: null,
      fixes: point ? [point] : (S.lastFix ? [{ t: time || Date.now(), lat: S.lastFix.lat, lng: S.lastFix.lng, alt: S.lastFix.alt }] : []),
      splits: [], done: {}, maxSpeed: 0, dist: 0, manual: !!manual
    };
    S.result = null;
    keepAwake(true);
    beep('start'); vibrate([30, 60, 30]);
    toast('计时开始');
    renderGates();
    renderSheet();
    startHudLoop();
  }

  function tryProgress(prev, fix) {
    var run = S.run; if (!run) return;
    var tr = activeTrack(); if (!tr) return;

    // 记录轨迹
    if (fix.acc == null || fix.acc <= 45) {
      var last = run.fixes[run.fixes.length - 1];
      if (!last || fix.t - last.t >= 250) {
        var p = { t: fix.t, lat: fix.lat, lng: fix.lng, alt: fix.alt, spd: S.spd };
        if (last) run.dist += C.distance([last.lat, last.lng], [p.lat, p.lng]);
        else run.dist += 0;
        run.fixes.push(p);
        if (run.fixes.length > 6000) run.fixes.splice(1, 500);
        run.maxSpeed = Math.max(run.maxSpeed, S.spd || 0);
        updateHudLive();
      }
    }

    // 分段门
    (tr.splits || []).forEach(function (g, i) {
      if (run.done['s' + i]) return;
      var x = crossInfo(prev, fix, g);
      if (x && x.forward) {
        run.done['s' + i] = true;
        run.splits.push({ name: '分段 ' + (i + 1), ms: x.time - run.startT, time: x.time });
        beep('split'); vibrate(25);
        toast('分段 ' + (i + 1) + '  ' + C.fmtTime(x.time - run.startT));
        renderHudSplits();
      }
    });

    // 终点门
    var fx = crossInfo(prev, fix, tr.finish);
    if (fx && fx.forward) {
      if (run.fixes.length) {
        var l = run.fixes[run.fixes.length - 1];
        run.dist += C.distance([l.lat, l.lng], [fx.point.lat, fx.point.lng]);
      }
      run.fixes.push(fx.point);
      finishRun(fx.time);
    }
  }

  function finishRun(endT) {
    var run = S.run; if (!run) return;
    run.endT = endT || (S.lastFix ? S.lastFix.t : Date.now());
    if (run.endT <= run.startT) run.endT = run.startT + 1000;
    S.result = buildResult(run);
    S.result.free = !!run.free;
    if (!run.free && !S.simActive) updateTrackRoute(activeTrack(), S.result.points);
    S.mode = 'result';
    if (!run.free && !S.simActive) maybeSubmitRun(activeTrack(), S.result);
    keepAwake(false);
    stopHudLoop();
    beep('finish'); vibrate([60, 40, 60, 40, 120]);
    showHint(run.free ? '自由跑结束 · 已记录轨迹' : '计时完成 · 已自动停表', 4000);
    renderGates();
    renderSheet();
  }

  function buildResult(run) {
    var ms = run.endT - run.startT;
    var pts = run.fixes.map(function (p) { return { t: p.t, lat: p.lat, lng: p.lng, spd: p.spd }; });
    var dist = C.cumulative(pts);
    var maxSpd = run.maxSpeed || 0;
    pts.forEach(function (p) { if (p.spd > maxSpd) maxSpd = p.spd; });
    var auto = C.autoSplits(pts, 500);
    return {
      id: uid(), trackId: run.trackId, trackName: run.name,
      ms: ms, dist: dist, maxSpeed: maxSpd, avg: C.avgSpeed(dist, ms),
      splits: run.splits.slice(), autoSplits: auto,
      startedAt: run.startT, points: decimate(pts, 1), manual: run.manual
    };
  }

  function decimate(pts, stepSec) {
    var out = [], lastT = -1e9;
    pts.forEach(function (p) {
      if (p.t - lastT >= stepSec * 1000) { out.push(p); lastT = p.t; }
    });
    if (out.length > 3000) out = out.filter(function (_, i) { return i % 2 === 0; });
    return out;
  }

  /* ---------------- 赛道全程路线（来自跑过的记录） ---------------- */
  function routeLength(route) {
    var d = 0;
    for (var i = 1; i < route.length; i++) {
      d += C.distance([route[i - 1].lat, route[i - 1].lng], [route[i].lat, route[i].lng]);
    }
    return d;
  }

  // 抽稀到 ~3 秒一个点，最多 900 点，只保留坐标
  function decimateRoute(points) {
    var out = [], lastT = -1e9;
    (points || []).forEach(function (p) {
      if (!p || !isFinite(p.lat) || !isFinite(p.lng)) return;
      if (p.t - lastT >= 3000) {
        out.push({ lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6) });
        lastT = p.t;
      }
    });
    var last = points[points.length - 1];
    if (last && out.length && (out[out.length - 1].lat !== +last.lat.toFixed(6) || out[out.length - 1].lng !== +last.lng.toFixed(6))) {
      out.push({ lat: +last.lat.toFixed(6), lng: +last.lng.toFixed(6) });
    }
    if (out.length > 900) {
      var step = out.length / 900, slim = [];
      for (var i = 0; i < out.length; i += step) slim.push(out[Math.floor(i)]);
      out = slim;
    }
    return out;
  }

  // 用一次跑完的轨迹更新赛道路线；新轨迹明显更短（没跑完/信号丢了）就保留旧路线
  function updateTrackRoute(tr, points) {
    if (!tr || !points || points.length < 5) return;
    var route = decimateRoute(points);
    if (route.length < 3) return;
    var len = routeLength(route);
    if (len < 50) return;
    if (tr.route && tr.route.length > 3) {
      var oldLen = routeLength(tr.route);
      if (len < oldLen * 0.7) return;   // 这次只跑了一小段，别覆盖完整路线
    }
    tr.route = route;
    tr.routeLen = Math.round(len);
    tr.routeAt = Date.now();
    persistTracks();
  }

  // 老数据兼容：已有的成绩记录里如果有轨迹，自动补成赛道路线
  function backfillRoutes() {
    var runs = load(LS.runs, []);
    if (!runs.length) return;
    var changed = false;
    S.tracks.forEach(function (t) {
      if (t.route && t.route.length > 2) return;
      var best = null;
      runs.forEach(function (r) {
        if (r.trackId !== t.id || !r.points || r.points.length < 5) return;
        if (!best || (r.dist || 0) > (best.dist || 0)) best = r;
      });
      if (!best) return;
      var route = decimateRoute(best.points);
      if (route.length > 2) {
        t.route = route;
        t.routeLen = Math.round(routeLength(route));
        t.routeAt = best.startedAt;
        changed = true;
      }
    });
    if (changed) persistTracks();
  }

  function saveResult() {
    var r = S.result; if (!r) return;
    var runs = load(LS.runs, []);
    runs.unshift({
      id: r.id, trackId: r.trackId || 'free', trackName: r.free ? '自由跑' : r.trackName,
      ms: r.ms, dist: r.dist, maxSpeed: r.maxSpeed, avg: r.avg,
      splits: r.splits || [], startedAt: r.startedAt, points: r.points
    });
    while (runs.length > 8) runs.pop();
    save(LS.runs, runs);

    var tr = r.trackId ? activeTrack() : null;
    if (tr) {
      tr.runs = (tr.runs || 0) + 1;
      if (!tr.best || r.ms < tr.best.ms) {
        tr.best = { ms: r.ms, at: r.startedAt };
        persistTracks();
        toast('已保存，新的赛道最佳成绩！');
      } else {
        persistTracks();
        toast('成绩已保存');
      }
    }
    renderSheet();
  }

  /* ---------------- HUD ---------------- */
  function startHudLoop() {
    stopHudLoop();
    updateHudLive();
    S.timerId = setInterval(updateHudLive, 100);
  }
  function stopHudLoop() { if (S.timerId) clearInterval(S.timerId); S.timerId = null; }

  function updateHudLive() {
    var run = S.run; if (!run) return;
    var ms = (run.endT || Date.now()) - run.startT;
    var e = $('#hudTime'); if (e) e.textContent = C.fmtTime(ms);
    var sp = $('#hudSpeed'); if (sp) sp.textContent = Math.round((S.lastFix && S.lastFix.speed || 0) * 3.6);
    var di = $('#hudDist'); if (di) di.textContent = Math.round(run.dist);
    var al = $('#hudAlt'); if (al) al.textContent = S.lastFix && S.lastFix.alt != null ? Math.round(S.lastFix.alt) : '—';
    var nx = $('#hudNext');
    var lbl = $('#hudNextLbl');
    if (nx && run.free) {
      var el2 = (Date.now() - run.startT) / 1000;
      nx.textContent = el2 > 1 ? Math.round(run.dist / el2 * 3.6) : 0;
      if (lbl) lbl.textContent = '均速 km/h';
      return;
    }
    if (lbl && lbl.textContent !== '距终点') lbl.textContent = '距终点';
    var tr = activeTrack();
    if (nx && tr && gateOK(tr.finish) && S.lastFix) {
      var d = C.distance([S.lastFix.lat, S.lastFix.lng], C.gateCenter(tr.finish));
      nx.textContent = d > 1000 ? (d / 1000).toFixed(1) + 'k' : Math.round(d);
    }
  }

  function renderHudSplits() {
    var run = S.run; if (!run) return;
    var ol = $('#hudSplits'); if (!ol) return;
    ol.innerHTML = run.splits.slice(-4).reverse().map(function (s) {
      return '<li><span>' + s.name + '</span><b>' + C.fmtTime(s.ms) + '</b></li>';
    }).join('');
  }

  /* ---------------- 轨迹回放 ---------------- */
  var SPEED_BANDS = ['#2f6fd0', '#2fa8d8', '#35e08a', '#ffc93f', '#ff8a3d', '#ff4d4d'];

  function openReplay(src) {
    var pts = ((src && src.points) || []).filter(function (p) {
      return p && isFinite(p.lat) && isFinite(p.lng) && isFinite(p.t);
    });
    if (pts.length < 2) { toast('这次没有录到轨迹点，无法回放', true); return; }
    stopReplay();
    S.replayFrom = S.mode === 'result' ? 'result' : 'history';
    var cum = [0];
    for (var i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + C.distance([pts[i - 1].lat, pts[i - 1].lng], [pts[i].lat, pts[i].lng]));
    }
    S.replay = {
      pts: pts, cum: cum, total: cum[cum.length - 1],
      t0: pts[0].t, dur: Math.max(1000, pts[pts.length - 1].t - pts[0].t),
      frac: 0, playing: false, mul: 1, raf: null, src: src, marker: null, maxSpd: 1
    };
    S.mode = 'replay';
    S.follow = false;
    drawReplayPath();
    renderGates();
    var b = L.latLngBounds(pts.map(function (p) { return toMap([p.lat, p.lng]); }));
    S.map.fitBounds(b, mapFitOpts());
    renderSheet();
  }

  function drawReplayPath() {
    if (!S.replayGroup) S.replayGroup = L.layerGroup().addTo(S.map);
    S.replayGroup.clearLayers();
    var R2 = S.replay; if (!R2) return;
    var pts = R2.pts, maxSpd = 0;
    pts.forEach(function (p) { if ((p.spd || 0) > maxSpd) maxSpd = p.spd || 0; });
    if (maxSpd < 1) maxSpd = 1;
    R2.maxSpd = maxSpd;

    var bands = [];
    for (var k = 0; k < SPEED_BANDS.length; k++) bands.push([]);
    for (var i = 1; i < pts.length; i++) {
      var v = ((pts[i - 1].spd || 0) + (pts[i].spd || 0)) / 2;
      var bi = Math.floor((v / maxSpd) * SPEED_BANDS.length);
      if (bi > SPEED_BANDS.length - 1) bi = SPEED_BANDS.length - 1;
      if (bi < 0) bi = 0;
      bands[bi].push([toMap([pts[i - 1].lat, pts[i - 1].lng]), toMap([pts[i].lat, pts[i].lng])]);
    }
    bands.forEach(function (segs, idx) {
      if (segs.length) {
        L.polyline(segs, { color: SPEED_BANDS[idx], weight: 6, opacity: .95, lineCap: 'round', interactive: false })
          .addTo(S.replayGroup);
      }
    });

    L.circleMarker(toMap([pts[0].lat, pts[0].lng]), {
      radius: 6, color: '#0a1017', weight: 2, fillColor: '#35e08a', fillOpacity: 1, interactive: false
    }).addTo(S.replayGroup);
    L.circleMarker(toMap([pts[pts.length - 1].lat, pts[pts.length - 1].lng]), {
      radius: 6, color: '#0a1017', weight: 2, fillColor: '#ff6b57', fillOpacity: 1, interactive: false
    }).addTo(S.replayGroup);

    var base = R2.src.startedAt || pts[0].t;
    (R2.src.splits || []).forEach(function (sp) {
      var target = base + sp.ms, idx = 0, best = Infinity;
      for (var j = 0; j < pts.length; j++) {
        var dd = Math.abs(pts[j].t - target);
        if (dd < best) { best = dd; idx = j; }
      }
      L.circleMarker(toMap([pts[idx].lat, pts[idx].lng]), {
        radius: 5, color: '#0a1017', weight: 2, fillColor: '#4aa8ff', fillOpacity: 1, interactive: false
      }).addTo(S.replayGroup);
    });

    R2.marker = L.marker(toMap([pts[0].lat, pts[0].lng]), {
      icon: L.divIcon({
        className: 'replay-dot', iconSize: [18, 18],
        html: '<div style="width:16px;height:16px;border-radius:50%;background:#ff3b30;border:3px solid #fff;box-shadow:0 0 14px rgba(255,59,48,.85)"></div>'
      }),
      interactive: false, zIndexOffset: 1200
    }).addTo(S.replayGroup);
  }

  function replayAt(frac) {
    var R2 = S.replay; if (!R2) return null;
    var pts = R2.pts, target = frac * R2.dur, i = 0;
    while (i < pts.length - 2 && pts[i + 1].t - R2.t0 < target) i++;
    var a = pts[i], b = pts[i + 1] || a;
    var span = Math.max(1, b.t - a.t);
    var r = Math.max(0, Math.min(1, (target - (a.t - R2.t0)) / span));
    var altA = a.alt == null ? null : a.alt, altB = b.alt == null ? altA : b.alt;
    return {
      lat: a.lat + (b.lat - a.lat) * r,
      lng: a.lng + (b.lng - a.lng) * r,
      spd: (a.spd || 0) + ((b.spd || 0) - (a.spd || 0)) * r,
      alt: altA == null ? null : altA + (altB - altA) * r,
      dist: R2.cum[i] + ((R2.cum[i + 1] == null ? R2.cum[i] : R2.cum[i + 1]) - R2.cum[i]) * r,
      ms: target
    };
  }

  function seekReplay(frac) {
    var R2 = S.replay; if (!R2) return;
    R2.frac = Math.max(0, Math.min(1, frac));
    var st = replayAt(R2.frac);
    if (!st) return;
    if (R2.marker) R2.marker.setLatLng(toMap([st.lat, st.lng]));
    var el;
    if ((el = $('#rTime'))) el.textContent = C.fmtTime(st.ms);
    if ((el = $('#rSpeed'))) el.textContent = Math.round(st.spd * 3.6);
    if ((el = $('#rDist'))) el.textContent = Math.round(st.dist);
    if ((el = $('#rAlt'))) el.textContent = st.alt == null ? '—' : Math.round(st.alt);
    if ((el = $('#rSlider')) && document.activeElement !== el) el.value = Math.round(R2.frac * 1000);
    if ((el = $('#rCursor'))) {
      el.setAttribute('x1', (R2.frac * 300).toFixed(1));
      el.setAttribute('x2', (R2.frac * 300).toFixed(1));
    }
  }

  function toggleReplay() {
    var R2 = S.replay; if (!R2) return;
    if (R2.playing) { pauseReplay(); return; }
    if (R2.frac >= 1) R2.frac = 0;
    R2.playing = true;
    var last = performance.now();
    var step = function (now) {
      if (!R2.playing) return;
      var dt = now - last; last = now;
      R2.frac += (dt * R2.mul) / R2.dur;
      if (R2.frac >= 1) { R2.frac = 1; seekReplay(1); pauseReplay(); return; }
      seekReplay(R2.frac);
      R2.raf = requestAnimationFrame(step);
    };
    R2.raf = requestAnimationFrame(step);
    var b = $('#rPlay'); if (b) b.textContent = '⏸ 暂停';
  }

  function pauseReplay() {
    var R2 = S.replay; if (!R2) return;
    R2.playing = false;
    if (R2.raf) cancelAnimationFrame(R2.raf);
    R2.raf = null;
    var b = $('#rPlay'); if (b) b.textContent = '▶ 播放';
  }

  function stopReplay() {
    pauseReplay();
    S.replay = null;
    if (S.replayGroup) S.replayGroup.clearLayers();
  }

  function closeReplay() {
    var from = S.replayFrom;
    stopReplay();
    S.mode = from === 'history' ? 'setup' : 'result';
    renderGates(); renderSheet();
  }

  function sheetReplay() {
    var R2 = S.replay || {}, src = R2.src || {}, pts = R2.pts || [];
    var w = 300, h = 54, maxSpd = R2.maxSpd || 1;
    var d = '';
    for (var i = 0; i < pts.length; i++) {
      var x = R2.dur > 0 ? ((pts[i].t - R2.t0) / R2.dur) * w : 0;
      var y = h - 3 - Math.min(1, (pts[i].spd || 0) / maxSpd) * (h - 8);
      d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
    }
    var area = d + 'L' + w + ' ' + h + ' L0 ' + h + ' Z';
    return '<div class="ready-head"><i class="dotlive"></i><b>轨迹回放</b><span>' +
      esc(src.trackName || '') + ' · ' + C.fmtTime(src.ms) + '</span></div>' +
      '<div class="rchart"><svg viewBox="0 0 300 54" preserveAspectRatio="none">' +
      '<path d="' + area + '" fill="rgba(53,224,138,.13)"/>' +
      '<path d="' + d + '" fill="none" stroke="#35e08a" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<line id="rCursor" x1="0" y1="0" x2="0" y2="54" stroke="#fff" stroke-width="1.4" opacity=".85"/>' +
      '</svg><div class="rchart-lbl">速度曲线 · 峰值 ' + Math.round(maxSpd * 3.6) + ' km/h</div></div>' +
      '<div class="rread">' +
      '<div><b id="rTime">00:00.00</b><span>用时</span></div>' +
      '<div><b id="rSpeed">0</b><span>km/h</span></div>' +
      '<div><b id="rDist">0</b><span>米</span></div>' +
      '<div><b id="rAlt">—</b><span>海拔 m</span></div>' +
      '</div>' +
      '<input class="rslider" id="rSlider" type="range" min="0" max="1000" step="1" value="0">' +
      '<div class="legend"><span>慢</span><i></i><span>快</span></div>' +
      '<div class="btnrow foot">' +
      '<button class="btn primary" id="rPlay" data-act="rplay">▶ 播放</button>' +
      '<button class="btn ghost" data-act="rmul">' + (R2.mul || 1) + '×</button>' +
      '<button class="btn ghost" data-act="rclose">返回</button></div>';
  }

  /* ---------------- 面板渲染 ---------------- */
  function renderSheet() {
    var body = $('#sheetBody');
    var html = '';
    if (S.mode === 'setup') {
      var t0 = activeTrack();
      var canEdit = !(t0 && t0.shared);
      var virgin = t0 && !t0.start && !t0.finish && !(t0.route && t0.route.length);
      html = ((S.editMode && canEdit) || virgin) ? sheetSetup() : sheetHome();
    }
    else if (S.mode === 'ready') html = sheetReady();
    else if (S.mode === 'running') html = sheetRunning();
    else if (S.mode === 'replay') html = sheetReplay();
    else if (S.mode === 'free') html = sheetFree();
    else html = sheetResult();
    body.innerHTML = html;
    // 把主操作按钮拿出来固定在面板底部（原生 App 的底部操作栏）
    var footBox = $('#sheetFoot');
    footBox.innerHTML = '';
    var foot = body.querySelector('.btnrow.foot');
    if (foot) footBox.appendChild(foot);
    var hud = $('#hud');
    hud.className = 'hud' + (S.mode === 'running' ? '' : ' hidden');
    document.body.classList.toggle('running', S.mode === 'running' || S.mode === 'replay');
    setTimeout(syncSheetHeight, 0);
    if (S.mode === 'running') renderHudSplits();
    if (S.mode === 'replay') {
      var sl = $('#rSlider');
      if (sl) {
        sl.addEventListener('input', function () { pauseReplay(); seekReplay(Number(sl.value) / 1000); });
      }
      seekReplay(S.replay ? S.replay.frac : 0);
    }
  }

  function syncSheetHeight() {
    var h = $('#sheet').offsetHeight || 220;
    document.documentElement.style.setProperty('--sheet-h', h + 'px');
  }

  function gateRow(kind, gate, flip, extra) {
    var sum = gateSummary(gate);
    var label = kind === 'start' ? '起点门' : kind === 'finish' ? '终点门' : '分段门';
    var cls = kind === 'start' ? 'start' : kind === 'finish' ? 'finish' : 'split';
    var tagTxt = kind === 'start' ? '起' : kind === 'finish' ? '终' : '分';
    return '<div class="gate-row">' +
      '<span class="tag ' + cls + '">' + tagTxt + '</span>' +
      '<div class="gate-info"><b>' + label + '</b><small class="' + (sum.set ? 'set' : '') + '">' + sum.text + '</small></div>' +
      (sum.set ? '<button class="gbtn" data-act="flip" data-kind="' + kind + '" data-id="' + (extra || '') + '">反向</button>' : '') +
      '<button class="gbtn ' + (sum.set ? '' : 'primary') + '" data-act="set" data-kind="' + kind + '" data-id="' + (extra || '') + '">' + (sum.set ? '重设' : '设置') + '</button>' +
      (extra ? '<button class="gbtn danger" data-act="delsplit" data-id="' + extra + '">删</button>' : '') +
      '</div>';
  }


  function sheetHome() {
    var tr = ensureTrack();
    var hasGates = gateOK(tr.start) && gateOK(tr.finish);
    var best = tr.best ? C.fmtTime(tr.best.ms) : '—';
    var runs = load(LS.runs, []).slice(0, 3);
    var near = (S.nearby || []).slice(0, 2);

    var h = '<div class="sec">当前赛道</div>' +
      '<div class="track-card" data-act="' + (tr.shared ? 'board' : 'edit') + '">' +
      '<div class="tc"><b>' + esc(tr.name || '未命名赛道') +
      (tr.city ? '<span class="city-pill">' + esc(tr.city) + '</span>' : '') + '</b>' +
      '<small>' + (tr.shared ? '共享赛道 · 起终点由作者设定 · ' : '') +
      (hasGates ? '起点 ' + Math.round(C.gateLength(tr.start)) + ' m · 终点 ' + Math.round(C.gateLength(tr.finish)) + ' m' : '还没画起终点门') +
      (tr.route && tr.route.length > 1 ? ' · 路线 ' + C.fmtDist(routeLength(tr.route)) : '') + '</small></div>' +
      '<div class="best"><b>' + (hasGates ? best : '→') + '</b><span>' + (tr.best ? '最佳' : (hasGates ? '未跑过' : '去设置')) + '</span></div>' +
      '</div>' +
      (hasGates ? (function () {
        var c = C.gateCenter(tr.start);
        return '<div class="btnrow" style="margin:0 0 10px"><button class="btn ghost sm" data-navlat="' + c[0] + '" data-navlng="' + c[1] +
          '" data-navname="' + esc(tr.name || '起点') + '">➤ 导航到起点</button></div>';
      })() : '');

    h += '<div class="quick-grid">' +
      '<button class="quick" data-act="nearby"><b>附近赛道</b><small>' +
      (S.nearby ? S.nearby.length + ' 条可跑' : '加载中…') + '</small></button>' +
      '<button class="quick" data-act="boardtab"><b>排行榜</b><small>' +
      (S.boardData ? S.boardData.tracks.length + ' 条赛道' : '看全国') + '</small></button>' +
      '<button class="quick" data-act="metab"><b>我的</b><small>' +
      (S.user ? esc(S.user.nickname) : '登录 / 车辆') + '</small></button>' +
      '</div>';

    if (near.length) {
      h += '<div class="sec">离你最近</div>' + near.map(function (t) {
        return '<div class="recent-row" data-act="opennear" data-code="' + esc(t.code) + '">' +
          '<div class="rmeta"><b>' + esc(t.name) + ' <span class="city-pill">' + esc(t.city || '未标注') + '</span></b>' +
          '<small>' + (t._d < 1000 ? Math.round(t._d) + ' m' : (t._d / 1000).toFixed(1) + ' km') +
          ' · ' + (t.bestMs ? '最快 ' + C.fmtTime(t.bestMs) : '还没成绩') + '</small></div>' +
          '<span class="rgo">去跑</span></div>';
      }).join('');
    }

    if (runs.length) {
      h += '<div class="sec">最近成绩</div>' + runs.map(function (r, i) {
        return '<div class="recent-row" data-act="replayRun" data-idx="' + i + '">' +
          '<div class="rmeta"><b>' + C.fmtTime(r.ms) + '</b><small>' + esc(r.trackName || '') + ' · ' + C.fmtDist(r.dist) + '</small></div>' +
          '<span class="rgo">回放</span></div>';
      }).join('');
    }

    h += '<div class="btnrow foot">' +
      (tr.shared
        ? '<button class="btn ghost" data-act="board">排行榜</button>'
        : '<button class="btn ghost" data-act="edit">编辑赛道</button>') +
      '<button class="btn primary" data-act="ready"' + (hasGates ? '' : ' disabled') + '>开始计时</button>' +
      '</div>';
    return h;
  }

  /* ---------------- 自由跑 ---------------- */
  function sheetFree() {
    var runs = load(LS.runs, []).filter(function (r) { return r.trackId === 'free'; }).slice(0, 3);
    var spd = S.lastFix && S.lastFix.speed ? Math.round(S.lastFix.speed * 3.6) : 0;
    var h = '<div class="sec">自由跑</div>' +
      '<div class="track-card" style="background:linear-gradient(135deg,rgba(74,168,255,.12),rgba(74,168,255,.03));border-color:rgba(74,168,255,.25)">' +
      '<div class="tc"><b>不设起终点，随便跑</b>' +
      '<small>点开始就计时，记录路线和速度；停下来能看回放</small></div>' +
      '<div class="best"><b>' + spd + '</b><span>当前 km/h</span></div>' +
      '</div>' +
      '<div class="btnrow foot">' +
      '<button class="btn primary" data-act="freestart">开始自由跑</button></div>';

    if (runs.length) {
      h += '<div class="sec">最近自由跑</div>' + runs.map(function (r, i) {
        var when = new Date(r.startedAt);
        return '<div class="recent-row" data-act="freereplay" data-idx="' + i + '">' +
          '<div class="rmeta"><b>' + C.fmtTime(r.ms) + ' · ' + C.fmtDist(r.dist) + '</b>' +
          '<small>' + (when.getMonth() + 1) + '/' + when.getDate() + ' ' +
          ('0' + when.getHours()).slice(-2) + ':' + ('0' + when.getMinutes()).slice(-2) +
          ' · 均速 ' + Math.round((r.avg || 0) * 3.6) + ' · 极速 ' + Math.round((r.maxSpeed || 0) * 3.6) + ' km/h</small></div>' +
          '<span class="rgo">回放</span></div>';
      }).join('');
    } else {
      h += '<div class="tip">自由跑不会占用赛道和排行榜。适合平时练手，或者先探路记下整条路线。</div>';
    }
    return h;
  }

  function startFreeRun() {
    var now = Date.now();
    var p = S.lastFix
      ? { t: now, lat: S.lastFix.lat, lng: S.lastFix.lng, alt: S.lastFix.alt, spd: 0 }
      : null;
    S.run = {
      free: true, trackId: null, name: '自由跑', startT: now, endT: null,
      fixes: p ? [p] : [], splits: [], done: {}, maxSpeed: 0, dist: 0, manual: true
    };
    S.result = null;
    S.mode = 'running';
    S.follow = true;
    keepAwake(true);
    beep('start'); vibrate([30, 60, 30]);
    toast('自由跑开始');
    renderGates();
    renderSheet();
    startHudLoop();
  }

  function freeTick(prev, fix) {
    var run = S.run; if (!run) return;
    if (fix.acc != null && fix.acc > 45) return;
    var last = run.fixes[run.fixes.length - 1];
    if (last && fix.t - last.t < 250) return;
    var p = { t: fix.t, lat: fix.lat, lng: fix.lng, alt: fix.alt, spd: S.spd };
    if (last) run.dist += C.distance([last.lat, last.lng], [p.lat, p.lng]);
    run.fixes.push(p);
    if (run.fixes.length > 9000) run.fixes.splice(1, 500);
    run.maxSpeed = Math.max(run.maxSpeed, S.spd || 0);
    updateHudLive();
  }

  function sheetSetup() {
    var tr = ensureTrack();
    if (tr.shared) return sheetHome();
    var h = '<div class="sec">赛道</div>' +
      '<input class="nameinput" id="trackName" data-role="name" maxlength="24" value="' +
      String(tr.name || '').replace(/"/g, '&quot;') + '" placeholder="给这条山路起个名字，如：龙井—九溪">' +
      '<div class="sec">计时门</div>' +
      gateRow('start', tr.start, tr.start && tr.start.flip, '') +
      gateRow('finish', tr.finish, tr.finish && tr.finish.flip, '');
    (tr.splits || []).forEach(function (g, i) { h += gateRow('split', g, g.flip, g.id); });
    if (tr.route && tr.route.length > 1) {
      h += '<div class="gate-row">' +
        '<span class="tag" style="background:rgba(87,176,255,.16);color:#57b0ff">路</span>' +
        '<div class="gate-info"><b>全程路线</b><small class="set">' +
        C.fmtDist(routeLength(tr.route)) + ' · ' + tr.route.length + ' 个点' +
        (tr.routeAt ? ' · ' + new Date(tr.routeAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) + ' 更新' : '') +
        '</small></div>' +
        '<button class="gbtn danger" data-act="clearroute">清除</button></div>';
    }
    if (tr.city) {
      h += '<div class="gate-row"><span class="tag" style="background:rgba(53,224,138,.14);color:var(--accent)">城</span>' +
        '<div class="gate-info"><b>城市 · ' + esc(tr.city) + '</b><small>排行榜按城市分类</small></div>' +
        '<button class="gbtn" data-act="city">改</button></div>';
    }
    if (gateOK(tr.start)) {
      var sc = C.gateCenter(tr.start);
      h += '<div class="btnrow"><button class="btn ghost sm" data-navlat="' + sc[0] + '" data-navlng="' + sc[1] +
        '" data-navname="' + esc(tr.name || '起点') + '">➤ 导航到起点门</button></div>';
    }
    if (tr.shared) {
      h += '<div class="gate-row"><span class="shared-tag">共享</span>' +
        '<div class="gate-info"><b>' + esc(tr.shared.owner || '共享赛道') + ' 的赛道</b>' +
        '<small class="set">' + (tr.city ? esc(tr.city) + ' · ' : '') + '分享码 ' + tr.shared.code + ' · 跑完自动上榜</small></div>' +
        '<button class="gbtn" data-act="board">排行榜</button></div>';
    }
    h += '<div class="btnrow"><button class="btn ghost sm" data-act="share">' +
      (tr.shared ? '分享码 ' + tr.shared.code + ' · 邀请好友' : '上传到排行榜') + '</button></div>' +
      '<div class="btnrow"><button class="btn ghost sm" data-act="addsplit">+ 加一个分段计时点</button></div>' +
      '<div class="tip">在地图上点两下就能画出门线（可拖动两端微调）。门线尽量与路面垂直、宽度 6~15 m；箭头是允许通过的方向，车必须<b>顺着箭头</b>穿过才会触发。</div>' +
      '<div class="btnrow foot">' +
      '<button class="btn ghost" data-act="doneEdit">完成</button>' +
      '<button class="btn ghost" data-act="saveTrack">保存</button>' +
      '<button class="btn primary" data-act="ready"' + (gateOK(tr.start) && gateOK(tr.finish) ? '' : ' disabled') + '>开始计时</button>' +
      '</div>';
    return h;
  }

  function sheetReady() {
    var tr = ensureTrack();
    var nsp = (tr.splits || []).filter(gateOK).length;
    return '<div class="ready-head"><i class="dotlive"></i><b>过起点门自动开始</b><span id="accInfo">精度 ±-- m</span></div>' +
      '<div class="tip">把车停在起点门<b>前 10~30 m</b>、朝着箭头方向，穿过门线的瞬间自动开始计时；到达终点门自动停表。' +
      (nsp ? '途中有 ' + nsp + ' 个分段点会自动记圈。' : '') + '</div>' +
      '<div class="btnrow"><button class="btn primary big" data-act="manualStart">手动开始计时</button></div>' +
      '<div class="btnrow">' +
      '<button class="btn ghost sm" data-act="edit">编辑赛道</button>' +
      '<button class="btn ghost sm" data-act="fit">全览</button>' +
      '<button class="btn ghost sm" data-act="demo">演示跑一遍</button>' +
      '</div>';
  }

  function sheetFreeResult(r) {
    var when = new Date(r.startedAt);
    return '<div class="result-time">' + C.fmtTime(r.ms) + '</div>' +
      '<div class="result-sub">自由跑 · ' + (when.getMonth() + 1) + '月' + when.getDate() + '日 ' +
      ('0' + when.getHours()).slice(-2) + ':' + ('0' + when.getMinutes()).slice(-2) + '</div>' +
      '<div class="grid4">' +
      '<div class="cell"><b>' + C.fmtDist(r.dist) + '</b><span>里程</span></div>' +
      '<div class="cell"><b>' + Math.round(r.avg * 3.6) + '</b><span>均速 km/h</span></div>' +
      '<div class="cell"><b>' + Math.round(r.maxSpeed * 3.6) + '</b><span>极速 km/h</span></div>' +
      '<div class="cell"><b>' + r.points.length + '</b><span>轨迹点</span></div>' +
      '</div>' +
      '<div class="btnrow foot"><button class="btn primary" data-act="saveRun">保存这次</button>' +
      '<button class="btn ghost" data-act="replay">🎬 回放轨迹</button></div>' +
      '<div class="btnrow"><button class="btn ghost" data-act="shareResult">分享</button>' +
      '<button class="btn ghost" data-act="freeagain">再跑一次</button></div>';
  }

  function sheetRunning() {
    var run = S.run || {};
    return '<div class="ready-head"><i class="dotlive"></i><b>计时中</b><span>' + (run.name || '') + '</span></div>' +
      '<div class="btnrow"><button class="btn danger big" data-act="stop">结束计时</button></div>' +
      '<div class="btnrow"><button class="btn ghost sm" data-act="cancel">放弃本次</button>' +
      '<button class="btn ghost sm" data-act="fit">看全图</button></div>';
  }

  function sheetResult() {
    var r = S.result; if (!r) return sheetReady();
    if (r.free) return sheetFreeResult(r);
    var tr = activeTrack();
    var isPB = tr && tr.best && tr.best.ms === r.ms;
    var at = activeTrack();
    var shareRow = '';
    if (at && at.shared) {
      var info = r.submitted
        ? ('本赛道上榜第 ' + r.submitted.rank + ' 名 · 共 ' + r.submitted.total + ' 人')
        : r.noLogin ? '登录后成绩才能上榜' : '成绩提交中…';
      shareRow = '<div class="gate-row"><span class="shared-tag">榜</span>' +
        '<div class="gate-info"><b>' + esc(info) + '</b><small>分享码 ' + at.shared.code + '</small></div>' +
        (r.noLogin ? '<button class="gbtn primary" data-act="login">登录</button>'
          : '<button class="gbtn" data-act="board">看榜</button>') + '</div>';
    }
    var rows = r.splits.map(function (s) {
      return '<tr><td>' + s.name + '</td><td>' + C.fmtTime(s.ms) + '</td><td>—</td></tr>';
    });
    if (!rows.length) {
      r.autoSplits.slice(0, 8).forEach(function (s, i, arr) {
        var prev = i ? arr[i - 1].ms : 0;
        rows.push('<tr><td>' + s.d + ' m</td><td>' + C.fmtTime(s.ms) + '</td><td>' + C.fmtTime(s.ms - prev) + '</td></tr>');
      });
    }
    return '<div class="result-time">' + C.fmtTime(r.ms) + '</div>' +
      '<div class="result-sub">' + (r.trackName || '赛道') + (isPB ? ' · <span class="pb">赛道最佳</span>' : '') + '</div>' +
      '<div class="grid4">' +
      '<div class="cell"><b>' + C.fmtDist(r.dist) + '</b><span>里程</span></div>' +
      '<div class="cell"><b>' + Math.round(r.avg * 3.6) + '</b><span>均速 km/h</span></div>' +
      '<div class="cell"><b>' + Math.round(r.maxSpeed * 3.6) + '</b><span>最高 km/h</span></div>' +
      '<div class="cell"><b>' + (r.splits.length || r.autoSplits.length) + '</b><span>分段</span></div>' +
      '</div>' +
      (rows.length ? '<table class="split-table">' + rows.join('') + '</table>' : '') +
      shareRow +
      '<div class="btnrow"><button class="btn primary" data-act="saveRun">保存成绩</button>' +
      '<button class="btn ghost" data-act="gpx">导出 GPX</button></div>' +
      '<div class="btnrow"><button class="btn ghost" data-act="replay">🎬 轨迹回放</button>' +
      '<button class="btn ghost" data-act="shareResult">分享成绩</button></div>' +
      '<div class="btnrow"><button class="btn ghost sm" data-act="again">再跑一次</button></div>';
  }

  /* ---------------- 面板事件 ---------------- */
  function bindSheet() {
    $('#sheet').addEventListener('input', function (e) {
      var t = e.target;
      if (t && t.dataset.role === 'name') {
        var tr = ensureTrack();
        tr.name = t.value;
        persistTracks();
      }
    });
    $('#sheet').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var act = btn.dataset.act;
      var kind = btn.dataset.kind;
      var id = btn.dataset.id;
      var tr = ensureTrack();
      if (act === 'set') beginSet(kind, id);
      else if (act === 'flip') {
        var g = kind === 'split' ? (tr.splits || []).find(function (x) { return x.id === id; }) : tr[kind];
        if (g) { g.flip = !g.flip; persistTracks(); renderGates(); renderSheet(); toast('通过方向已翻转'); }
      } else if (act === 'addsplit') {
        tr.splits = tr.splits || [];
        tr.splits.push(Object.assign({ id: uid() }, normGate(null, null)));
        tr.splits = tr.splits; persistTracks(); renderSheet();
        beginSet('split', tr.splits[tr.splits.length - 1].id);
      } else if (act === 'clearroute') {
        tr.route = null; tr.routeLen = null; tr.routeAt = null;
        persistTracks(); renderGates(); renderSheet(); toast('路线已清除');
      } else if (act === 'delsplit') {
        tr.splits = (tr.splits || []).filter(function (x) { return x.id !== id; });
        persistTracks(); renderGates(); renderSheet();
      } else if (act === 'saveTrack') {
        if (!tr.name || tr.name === '未命名赛道') tr.name = '山路 ' + new Date().toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
        persistTracks(); toast('赛道已保存');
      } else if (act === 'ready') {
        if (!gateOK(tr.start) || !gateOK(tr.finish)) { toast('起点门和终点门都要先设置', true); return; }
        if (!tr.name || tr.name === '未命名赛道') { tr.name = '山路 ' + new Date().toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }); persistTracks(); }
        S.mode = 'ready'; S.result = null; S.run = null; S.draft = null; hideHint();
        keepAwake(true);
        renderGates(); renderSheet();
        showHint('已就绪：朝着起点门箭头方向开过去，穿门自动开始计时', 5000);
      } else if (act === 'freestart') {
        startFreeRun();
      } else if (act === 'freeagain') {
        S.result = null; S.mode = 'free'; renderSheet();
      } else if (act === 'freereplay') {
        var fr = load(LS.runs, []).filter(function (x) { return x.trackId === 'free'; })[Number(btn.dataset.idx)];
        if (fr) openReplay(fr);
      } else if (act === 'manualStart') {
        startRun(S.lastFix ? { t: Date.now(), lat: S.lastFix.lat, lng: S.lastFix.lng, alt: S.lastFix.alt } : null, Date.now(), true);
      } else if (act === 'stop') {
        finishRun();
      } else if (act === 'cancel') {
        S.mode = 'ready'; S.run = null; S.result = null; keepAwake(true); renderSheet(); toast('本次已放弃');
      } else if (act === 'saveRun') {
        saveResult();
      } else if (act === 'gpx') {
        var r = S.result; if (!r) return;
        download('跑山-' + (r.trackName || 'track') + '-' + new Date(r.startedAt).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.gpx',
          C.toGPX(r.points, r.trackName), 'application/gpx+xml');
        toast('GPX 已导出到下载目录');
      } else if (act === 'shareResult') {
        shareResult();
      } else if (act === 'share') {
        if (tr.shared) openShareModal({ code: tr.shared.code, name: tr.name });
        else shareCurrentTrack();
      } else if (act === 'edit') {
        S.editMode = true; S.mode = 'setup'; keepAwake(false);
        renderGates(); renderSheet();
      } else if (act === 'doneEdit') {
        S.editMode = false; persistTracks(); renderSheet();
      } else if (act === 'nearby') {
        var nb = (S.nearby || [])[0];
        S.boardFilter = { q: '', city: nb ? (nb.city || '') : '', mine: false };
        goTab('board');
      } else if (act === 'boardtab') {
        goTab('board');
      } else if (act === 'metab') {
        goTab('me');
      } else if (act === 'opennear') {
        loadSharedByCode(btn.dataset.code).catch(function (e) { toast('打开失败：' + e.message, true); });
      } else if (act === 'replayRun') {
        var rr = load(LS.runs, [])[Number(btn.dataset.idx)];
        if (rr) openReplay(rr);
      } else if (act === 'city') {
        openCityPicker(tr, true);
      } else if (act === 'board') {
        if (tr.shared) openPage('boardDetail', tr.shared.code);
      } else if (act === 'login') {
        openPage('auth', 'login');
      } else if (act === 'replay') {
        openReplay(S.result);
      } else if (act === 'rplay') {
        toggleReplay();
      } else if (act === 'rmul') {
        if (!S.replay) return;
        S.replay.mul = S.replay.mul === 1 ? 2 : S.replay.mul === 2 ? 4 : 1;
        btn.textContent = S.replay.mul + '×';
      } else if (act === 'rclose') {
        closeReplay();
      } else if (act === 'again') {
        S.mode = 'ready'; S.result = null; S.run = null; keepAwake(true);
        renderGates(); renderSheet();
      } else if (act === 'fit') {
        fitTrack();
      } else if (act === 'demo') {
        startDemo();
      }
    });
  }

  function shareResult() {
    var r = S.result; if (!r) return;
    var txt = '【弯心 APEX】' + (r.trackName || '') + '\n用时 ' + C.fmtTime(r.ms) +
      '\n里程 ' + C.fmtDist(r.dist) + ' · 均速 ' + Math.round(r.avg * 3.6) + ' km/h · 极速 ' + Math.round(r.maxSpeed * 3.6) + ' km/h';
    if (navigator.share) {
      navigator.share({ title: '跑山成绩', text: txt }).catch(function () { });
    } else {
      navigator.clipboard && navigator.clipboard.writeText(txt).then(function () { toast('成绩已复制'); },
        function () { toast('复制失败，请手动长按选择'); });
    }
  }

  /* ---------------- 弹层 ---------------- */
  function openModal(html) {
    $('#modalBody').innerHTML = html;
    $('#modal').className = 'modal';
  }
  function closeModal() { $('#modal').className = 'modal hidden'; }

  function openLayers() {
    var h = '<h3>底图<button data-close>✕</button></h3>';
    Object.keys(BASES).forEach(function (k) {
      h += '<div class="mrow ' + (k === S.layerKey ? 'on' : '') + '" data-layer="' + k + '">' +
        '<div class="mi"><b>' + BASES[k].label + '</b><small>' + BASES[k].note + '</small></div>' +
        (k === S.layerKey ? '<span class="check">✓</span>' : '') + '</div>';
    });
    h += '<div class="tip">高德底图使用 GCJ-02 坐标，程序已自动把 GPS 的 WGS-84 坐标换算后再显示，<b>不影响计时精度</b>。若瓦片加载不出来，改用 OSM。</div>';
    openModal(h);
  }

  function openTracks() {
    var h = '<h3>赛道<button data-close>✕</button></h3>' +
      '<div class="mrow" data-layers><div class="mi"><b>底图 · ' + BASES[S.layerKey].label + '</b>' +
      '<small>' + BASES[S.layerKey].note + ' · 点这里切换</small></div><span class="check">›</span></div>';
    if (!S.tracks.length) h += '<div class="tip">还没有赛道。</div>';
    S.tracks.forEach(function (t) {
      var ok = gateOK(t.start) && gateOK(t.finish);
      h += '<div class="mrow ' + (t.id === S.activeId ? 'on' : '') + '" data-track="' + t.id + '">' +
        '<div class="mi"><b>' + esc(t.name) + '</b><small>' +
        (ok ? '已就绪' : '未完成设置') +
        (t.route ? ' · 路线 ' + C.fmtDist(routeLength(t.route)) : '') +
        (t.best ? ' · 最佳 ' + C.fmtTime(t.best.ms) : '') +
        (t.runs ? ' · ' + t.runs + ' 次' : '') + '</small></div>' +
        '<button class="gbtn danger" data-deltrack="' + t.id + '">删除</button></div>';
    });
    h += '<div class="btnrow"><button class="btn primary" data-newtrack>新建赛道</button></div>';

    var runs = load(LS.runs, []);
    if (runs.length) {
      h += '<div class="sec">最近成绩</div>';
      runs.slice(0, 6).forEach(function (r, i) {
        var when = new Date(r.startedAt);
        h += '<div class="mrow"><div class="mi"><b>' + C.fmtTime(r.ms) + ' · ' + esc(r.trackName || '') + '</b><small>' +
          (when.getMonth() + 1) + '/' + when.getDate() + ' ' +
          ('0' + when.getHours()).slice(-2) + ':' + ('0' + when.getMinutes()).slice(-2) +
          ' · ' + C.fmtDist(r.dist) + '</small></div>' +
          '<button class="gbtn primary" data-replayrun="' + i + '">回放</button></div>';
      });
    } else {
      h += '<div class="tip">跑完一次后，成绩会出现在这里，可以点「回放」看全程路径和速度。</div>';
    }
    openModal(h);
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[<>&"]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]; }); }

  function bindModal() {
    $('#modal').addEventListener('click', function (e) {
      if (e.target === $('#modal') || e.target.hasAttribute('data-close')) { closeModal(); return; }
      var navApp = e.target.closest('[data-nav-app]');
      if (navApp) { navToScheme(navApp.dataset.navApp); return; }
      if (e.target.closest('[data-layers]')) { closeModal(); setTimeout(openLayers, 60); return; }
      var lay = e.target.closest('[data-layer]');
      if (lay) { setBase(lay.dataset.layer); closeModal(); return; }
      var trk = e.target.closest('[data-track]');
      if (trk) {
        S.activeId = trk.dataset.track;
        S.mode = 'setup'; S.run = null; S.result = null;
        renderGates(); renderSheet(); closeModal(); fitTrack();
        return;
      }
      var del = e.target.closest('[data-deltrack]');
      if (del) {
        var id = del.dataset.deltrack;
        S.tracks = S.tracks.filter(function (t) { return t.id !== id; });
        if (S.activeId === id) { S.activeId = S.tracks[0] ? S.tracks[0].id : null; }
        persistTracks(); openTracks(); renderGates(); renderSheet();
        toast('赛道已删除');
        return;
      }
      var rp = e.target.closest('[data-replayrun]');
      if (rp) {
        var runs2 = load(LS.runs, []);
        var item = runs2[Number(rp.dataset.replayrun)];
        if (item) { closeModal(); openReplay(item); }
        return;
      }
      if (e.target.closest('[data-newtrack]')) {
        var t = newTrack();
        S.tracks.unshift(t); S.activeId = t.id;
        persistTracks(); S.mode = 'setup'; closeModal(); renderGates(); renderSheet();
        S.map.setView(S.lastFix ? toMap([S.lastFix.lat, S.lastFix.lng]) : S.map.getCenter(), 17);
        return;
      }
    });
  }

  /* ---------------- 演示模式 ---------------- */
  function startDemo() {
    var tr = activeTrack();
    if (!gateOK(tr.start) || !gateOK(tr.finish)) { toast('先设置起点和终点门', true); return; }
    if (S.mode !== 'ready') { S.mode = 'ready'; renderSheet(); }

    var A = C.gateCenter(tr.start), B = C.gateCenter(tr.finish);
    var hS = C.gateHeading(tr.start) * Math.PI / 180;
    var hF = C.gateHeading(tr.finish) * Math.PI / 180;
    var dS = [Math.sin(hS), Math.cos(hS)], dF = [Math.sin(hF), Math.cos(hF)];
    var path = [
      C.unproject([-dS[0] * 120, -dS[1] * 120], A),
      A,
      C.unproject([-dF[0] * 70, -dF[1] * 70], B),
      B,
      C.unproject([dF[0] * 50, dF[1] * 50], B)
    ];
    var segs = [], total = 0;
    for (var i = 1; i < path.length; i++) {
      var d = C.distance(path[i - 1], path[i]);
      segs.push({ a: path[i - 1], b: path[i], len: d, from: total });
      total += d;
    }
    var speed = 16, dur = total / speed * 1000, t0 = Date.now();

    S.simActive = true;
    S.lastFix = null;
    S.buf = [];
    S.follow = true;
    S.map.fitBounds(L.latLngBounds(path.map(toMap)).pad(0.25));
    toast('演示：模拟一辆车以 58 km/h 跑完整条赛道');

    function at(metre) {
      var seg = segs[segs.length - 1];
      for (var i = 0; i < segs.length; i++) {
        if (metre <= segs[i].from + segs[i].len) { seg = segs[i]; break; }
      }
      var r = seg.len > 0 ? Math.max(0, Math.min(1, (metre - seg.from) / seg.len)) : 0;
      return [seg.a[0] + (seg.b[0] - seg.a[0]) * r, seg.a[1] + (seg.b[1] - seg.a[1]) * r];
    }

    var tick = function () {
      if (!S.simActive) return;
      var el = Math.min(Date.now() - t0, dur);
      var pos = at((el / 1000) * speed);
      var n = 1.1;
      onFix({
        t: Date.now(),
        lat: pos[0] + (Math.random() - .5) * n * 1e-5,
        lng: pos[1] + (Math.random() - .5) * n * 1e-5,
        acc: 4, alt: 300 + (el / 1000) * 1.5, spd: speed, fake: true
      });
      if (el >= dur + 600) { finishDemo(); return; }
      S.simTimer = setTimeout(tick, 200);
    };
    tick();
  }

  function finishDemo() {
    S.simActive = false;
    if (S.simTimer) clearTimeout(S.simTimer);
    S.simTimer = null;
    if (S.mode === 'running') finishRun();
    else if (S.mode === 'ready') toast('演示结束（没有触发门，检查一下箭头方向）', true);
  }

  /* ---------------- 账号 / 我的 / 排行榜 / 共享 ---------------- */
  var TOKEN_KEY = 'ps.token.v1';

  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (S.token) headers.Authorization = 'Bearer ' + S.token;
    return fetch('/api' + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || ('请求失败 ' + r.status)); e.status = r.status; throw e; }
        return d;
      });
    });
  }

  function updateAva() {
    var a = $('#tabAva'); if (!a) return;
    a.textContent = S.user ? (S.user.nickname || '我').slice(0, 1) : '登';
    a.title = S.user ? S.user.nickname : '登录';
  }

  function setTab(tab) {
    S.tab = tab;
    var list = document.querySelectorAll('#tabbar .tab');
    for (var i = 0; i < list.length; i++) {
      list[i].classList.toggle('on', list[i].dataset.tab === tab);
    }
    if (tab === 'run') $('#page').className = 'page hidden';
  }

  function goTab(tab) {
    if (tab === 'run' || tab === 'free') {
      S.page = null;
      setTab(tab);
      if (tab === 'free') {
        if (S.mode !== 'running') { S.mode = 'free'; renderGates(); renderSheet(); }
      } else {
        if (S.mode === 'free') { S.mode = 'setup'; S.editMode = false; renderSheet(); }
        if (!S.nearby) setTimeout(loadNearby, 50);
      }
      setTimeout(syncSheetHeight, 20);
      return;
    }
    setTab(tab);
    $('#page').className = 'page';
    if (tab === 'board') { S.page = { kind: 'board', arg: null }; }
    else { S.page = S.user ? { kind: 'me', arg: null } : { kind: 'auth', arg: 'login' }; }
    renderPage();
    if (tab === 'me') { /* 渲染后再取一次资料 */ }
  }

  function openPage(kind, arg) {
    S.page = { kind: kind, arg: arg || null };
    setTab(kind === 'board' || kind === 'boardDetail' ? 'board' : 'me');
    $('#page').className = 'page';
    renderPage();
  }
  function closePage() { S.page = null; $('#page').className = 'page hidden'; setTab('run'); }

  function setHead(title, rightText, onRight) {
    $('#pageTitle').textContent = title;
    var r = $('#pageRight');
    r.textContent = rightText || '';
    r.style.color = onRight ? 'var(--accent)' : 'var(--dim)';
    r.style.fontSize = '13px';
    r.style.cursor = onRight ? 'pointer' : 'default';
    r.onclick = onRight || null;
  }

  function renderPage() {
    var p = S.page; if (!p) return;
    if (p.kind === 'auth') renderAuth();
    else if (p.kind === 'me') renderMe();
    else if (p.kind === 'board') renderBoard();
    else if (p.kind === 'boardDetail') renderBoardDetail(p.arg);
  }

  function captureAuthDraft() {
    var d = S.authDraft || (S.authDraft = {});
    if ($('#au')) d.u = $('#au').value;
    if ($('#ap')) d.p = $('#ap').value;
    if ($('#an')) d.n = $('#an').value;
  }

  function renderAuth() {
    var reg = S.page.arg === 'reg';
    captureAuthDraft();
    var d = S.authDraft || {};
    setHead(reg ? '注册' : '登录', reg ? '去登录' : '注册', function () {
      S.page.arg = reg ? 'login' : 'reg';
      renderPage();
    });
    $('#pageBody').innerHTML =
      '<div class="pcard">' +
      '<div class="prow"><label>用户名</label><input id="au" maxlength="16" autocomplete="username" value="' + esc(d.u || '') + '" placeholder="字母数字，3~16 位"></div>' +
      '<div class="prow"><label>密码</label><input id="ap" type="password" autocomplete="current-password" value="' + esc(d.p || '') + '" placeholder="至少 6 位"></div>' +
      (reg ? '<div class="prow"><label>昵称</label><input id="an" maxlength="16" value="' + esc(d.n || '') + '" placeholder="排行榜上显示的名字"></div>' : '') +
      '<div class="perr" id="aerr"></div>' +
      '<button class="btn primary pbtn" id="asubmit">' + (reg ? '注册并登录' : '登录') + '</button>' +
      '<div class="ptip">账号只存在这台手机的服务里（data/db.json），不会上传到别处。</div>' +
      '</div>';
    ['au', 'ap', 'an'].forEach(function (id) {
      var el = $('#' + id);
      if (el) el.addEventListener('input', function () { captureAuthDraft(); });
    });
    $('#asubmit').onclick = submitAuth;
    $('#ap').addEventListener('keydown', function (e) { if (e.key === 'Enter') submitAuth(); });
  }

  function submitAuth() {
    var reg = S.page.arg === 'reg';
    var u = ($('#au').value || '').trim();
    var pw = $('#ap').value || '';
    var nick = reg ? (($('#an').value || '').trim()) : '';
    var errEl = $('#aerr'), btn = $('#asubmit');
    errEl.textContent = '';
    if (!u || !pw) { errEl.textContent = '用户名和密码都要填'; return; }
    btn.disabled = true;
    var old = btn.textContent;
    btn.textContent = '请稍候…';
    api(reg ? '/register' : '/login', { method: 'POST', body: reg ? { username: u, password: pw, nickname: nick } : { username: u, password: pw } })
      .then(function (d) {
        S.token = d.token; S.user = d.user; save(TOKEN_KEY, d.token);
        updateAva();
        toast((reg ? '注册成功，' : '欢迎回来，') + d.user.nickname);
        openPage('me');
        renderSheet();
      })
      .catch(function (e) {
        errEl.textContent = e.message;
        btn.disabled = false; btn.textContent = old;
      });
  }

  function renderMe() {
    if (!S.user) { S.page = { kind: 'auth', arg: 'login' }; return renderAuth(); }
    setHead('我的', '排行榜', function () { openPage('board'); });
    var u = S.user;
    $('#pageBody').innerHTML =
      '<div class="me-head"><div class="avatar">' + esc((u.nickname || '我').slice(0, 1)) + '</div>' +
      '<div class="who"><b>' + esc(u.nickname) + '</b><small>@' + esc(u.username) + '</small></div>' +
      '<button class="gbtn" data-act="logout">退出</button></div>' +
      '<div class="pcard"><h4>我的战绩</h4><div class="stat3" id="mystats">' +
      '<div><b>—</b><span>总次数</span></div><div><b>—</b><span>最快</span></div><div><b>—</b><span>共享赛道</span></div></div></div>' +
      '<div class="pcard" id="carcard"></div>' +
      '<div class="pcard" id="mytracks"><h4>我共享的赛道</h4><div class="ptip">加载中…</div></div>' +
      '<div class="btnrow"><button class="btn ghost sm" data-act="boardpage">打开排行榜</button></div>';
    renderCarCard();
    api('/me').then(function (d) {
      S.user = d.user;
      var st = d.stats, el = $('#mystats');
      if (el) el.innerHTML =
        '<div><b>' + st.runs + '</b><span>总次数</span></div>' +
        '<div><b>' + (st.bestMs ? C.fmtTime(st.bestMs) : '—') + '</b><span>最快</span></div>' +
        '<div><b>' + st.tracks + '</b><span>共享赛道</span></div>';
      return api('/my/tracks');
    }).then(function (r) {
      var box = $('#mytracks'); if (!box || !r) return;
      var rows = r.tracks.map(function (t) {
        return '<div class="brow" data-share="' + t.code + '"><div class="bmeta"><b>' + esc(t.name) + '</b><small>分享码 ' + t.code +
          ' · ' + t.runCount + ' 人挑战 · 最快 ' + (t.bestMs ? C.fmtTime(t.bestMs) : '—') + '</small></div>' +
          '<span class="btime">' + (t.myBest ? C.fmtTime(t.myBest) : '') + '</span></div>';
      }).join('');
      box.innerHTML = '<h4>我共享的赛道</h4>' + (rows || '<div class="ptip">还没共享过。回到赛道面板点「共享到排行榜」。</div>');
    }).catch(function (e) {
      if (e.status === 401) logout();
    });
  }

  function carRow(label, id, val, ph) {
    return '<div class="prow"><label>' + label + '</label><input id="' + id + '" maxlength="24" value="' +
      String(val || '').replace(/"/g, '&quot;') + '" placeholder="' + (ph || '') + '"></div>';
  }
  function carLine(label, val) {
    return '<div class="prow"><label>' + label + '</label><span class="val" style="' +
      (val ? '' : 'color:var(--dim)') + '">' + esc(val || '未填写') + '</span></div>';
  }

  function renderCarCard() {
    var box = $('#carcard'); if (!box) return;
    var car = (S.user && S.user.car) || {};
    if (S.carEdit) {
      box.innerHTML = '<h4>车辆信息</h4>' +
        carRow('车型', 'cm', car.model, 'GR86 / 思域 / 338') +
        carRow('马力', 'cp', car.power, '235hp') +
        carRow('驱动', 'cd', car.drive, '前驱 / 后驱 / 四驱') +
        carRow('轮胎', 'ct', car.tires, 'PS4S / RE71R') +
        carRow('改装', 'cx', car.mods, '避震、刹车、轻量化…') +
        '<div class="btnrow"><button class="btn ghost sm" id="carCancel">取消</button>' +
        '<button class="btn primary sm" id="carSave">保存</button></div>';
      $('#carCancel').onclick = function () { S.carEdit = false; renderCarCard(); };
      $('#carSave').onclick = saveCar;
    } else {
      box.innerHTML = '<h4>车辆信息</h4>' +
        carLine('车型', car.model) + carLine('马力', car.power) + carLine('驱动', car.drive) +
        carLine('轮胎', car.tires) + carLine('改装', car.mods) +
        '<div class="btnrow"><button class="btn ghost sm" id="carEdit">编辑车辆</button></div>';
      $('#carEdit').onclick = function () { S.carEdit = true; renderCarCard(); };
    }
  }

  function saveCar() {
    var car = {
      model: $('#cm').value, power: $('#cp').value, drive: $('#cd').value,
      tires: $('#ct').value, mods: $('#cx').value
    };
    api('/me', { method: 'PUT', body: { car: car } }).then(function (d) {
      S.user = d.user; S.carEdit = false; renderCarCard(); toast('车辆信息已保存');
    }).catch(function (e) { toast('保存失败：' + e.message, true); });
  }

  function logout() {
    api('/logout', { method: 'POST' }).catch(function () { });
    S.token = ''; S.user = null; save(TOKEN_KEY, ''); S.carEdit = false;
    updateAva();
    toast('已退出登录');
    openPage('auth', 'login');
    renderSheet();
  }

  function ensureBoardFilter() {
    if (!S.boardFilter) S.boardFilter = { q: '', city: '', mine: false };
    if (S.boardFilter.q == null) S.boardFilter.q = '';
    return S.boardFilter;
  }

  function distText(t) {
    if (!S.lastFix || !t || !t.start || !t.start.a) return '';
    var d = C.distance([S.lastFix.lat, S.lastFix.lng], C.gateCenter(t.start));
    if (!isFinite(d)) return '';
    return d < 1000 ? '距你 ' + Math.round(d) + ' m' : '距你 ' + (d / 1000).toFixed(1) + ' km';
  }

  function renderBoard() {
    setHead('排行榜', '刷新', renderBoard);
    $('#pageBody').innerHTML = '<div class="ptip">加载中…</div>';
    api('/tracks').then(function (d) {
      S.boardData = d;
      ensureBoardFilter();
      renderBoardChrome();
    }).catch(function (e) {
      $('#pageBody').innerHTML = '<div class="emptystate"><span class="ico">⚠️</span>加载失败：' + esc(e.message) + '</div>';
    });
  }

  function renderBoardChrome() {
    var d = S.boardData || { tracks: [], cities: [] };
    var f = ensureBoardFilter();
    var opts = '<option value="">全部城市（' + d.tracks.length + '）</option>' +
      d.cities.map(function (c) {
        return '<option value="' + esc(c.city) + '"' + (f.city === c.city ? ' selected' : '') + '>' +
          esc(c.city) + '（' + c.count + '）</option>';
      }).join('');
    $('#pageBody').innerHTML =
      '<div class="filters">' +
      '<input id="boardSearch" placeholder="搜赛道 / 城市 / 车手" value="' + esc(f.q) + '">' +
      '<select id="boardCity">' + opts + '</select>' +
      '</div>' +
      '<div class="filter-row"><button class="selMine' + (f.mine ? ' on' : '') + '" id="boardMine">我上传的</button>' +
      '<span class="count" id="boardCount"></span></div>' +
      '<div id="boardList"></div>';
    var si = $('#boardSearch'), sc = $('#boardCity');
    si.addEventListener('input', function () { f.q = si.value; renderBoardList(); });
    sc.addEventListener('change', function () { f.city = sc.value; renderBoardList(); });
    $('#boardMine').onclick = function () { f.mine = !f.mine; this.classList.toggle('on'); renderBoardList(); };
    renderBoardList();
  }

  function renderBoardList() {
    var d = S.boardData || { tracks: [], cities: [] };
    var f = ensureBoardFilter();
    var q = (f.q || '').trim().toLowerCase();
    var list = d.tracks.filter(function (t) {
      if (f.city && t.city !== f.city) return false;
      if (f.mine && !t.mine) return false;
      if (!q) return true;
      return (t.name + ' ' + (t.city || '') + ' ' + (t.owner || '')).toLowerCase().indexOf(q) >= 0;
    });
    var cnt = $('#boardCount');
    if (cnt) cnt.textContent = list.length + ' 条';
    var box = $('#boardList');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<div class="emptystate"><span class="ico">🏁</span>' +
        (q || f.city || f.mine ? '没有匹配的赛道，换个关键词或城市试试。' : '还没有人上传赛道。') + '</div>';
      return;
    }
    box.innerHTML = '<div class="pcard" style="padding-top:4px">' + list.map(function (t) {
      var sub = [t.city || '未标注城市', esc(t.owner) + ' 上传', t.runCount + ' 人挑战'];
      var dt = distText(t);
      if (dt) sub.push(dt);
      return '<div class="brow" data-open="' + t.code + '"><div class="bmeta"><b>' + esc(t.name) + '</b>' +
        '<small>' + sub.join(' · ') + '</small></div>' +
        '<span class="btime">' + (t.bestMs ? C.fmtTime(t.bestMs) : '—') + '</span></div>';
    }).join('') + '</div>' +
      '<div class="ptip">点一条赛道看榜单，也可以直接在地图上跑。</div>';
  }

  function loadNearby() {
    if (!S.lastFix) return;
    S.nearbyT = Date.now();
    api('/tracks').then(function (d) {
      S.boardData = d;
      S.nearby = (d.tracks || []).map(function (t) {
        var dist = (t.start && t.start.a)
          ? C.distance([S.lastFix.lat, S.lastFix.lng], C.gateCenter(t.start)) : Infinity;
        return Object.assign({}, t, { _d: dist });
      }).filter(function (t) { return isFinite(t._d); }).sort(function (a, b) { return a._d - b._d; });
      S.nearbyLoaded = true;
      if (S.mode === 'setup' && !S.editMode) renderSheet();
    }).catch(function () { });
  }

  function renderBoardDetail(code) {
    setHead('排行榜', '', null);
    $('#pageBody').innerHTML = '<div class="ptip">加载中…</div>';
    api('/tracks/by-code/' + encodeURIComponent(code)).then(function (d) {
      var t = d.track, board = d.board;
      var rows = board.map(function (r) {
        var g = r.rank <= 3 ? ' g' + r.rank : '';
        var mine = r.mine || (S.user && r.userId === S.user.id);
        return '<div class="brow ' + (mine ? 'me' : '') + '"><span class="rank' + g + '">' + r.rank + '</span>' +
          '<div class="bmeta"><b>' + esc(r.nickname) + (mine ? ' · 我' : '') + '</b>' +
          '<small>' + esc((r.car && r.car.model) || '未填车型') + (r.car && r.car.power ? ' · ' + esc(r.car.power) : '') + '</small></div>' +
          '<span class="btime">' + C.fmtTime(r.ms) + '</span></div>';
      }).join('');
      $('#pageBody').innerHTML =
        '<div class="pcard"><h4>' + esc(t.name) + '</h4>' +
        '<div class="ptip" style="margin-top:0">' + (t.city ? esc(t.city) + ' · ' : '') + esc(t.owner) + ' 上传 · ' + t.runCount + ' 人挑战' +
        (t.bestMs ? ' · 最快 ' + C.fmtTime(t.bestMs) : '') + '</div>' +
        '<div class="btnrow"><button class="btn primary" data-act="openmap">在地图上跑这条</button></div>' +
        (t.start && t.start.a ? '<div class="btnrow"><button class="btn ghost" data-navlat="' + t.start.a[0] +
          '" data-navlng="' + t.start.a[1] + '" data-navname="' + esc(t.name) + '">➤ 导航到起点</button></div>' : '') +
        '</div>' +
        '<div class="pcard"><h4>排行榜</h4>' + (rows || '<div class="ptip">还没有人跑过，来做第一个。</div>') + '</div>';
    }).catch(function (e) {
      $('#pageBody').innerHTML = '<div class="ptip">加载失败：' + esc(e.message) + '</div>';
    });
  }

  function loadSharedTrack(t) {
    var id = 's_' + t.code;
    var tr = null;
    S.tracks.forEach(function (x) { if (x.id === id) tr = x; });
    if (!tr) {
      tr = {
        id: id, name: t.name, start: t.start, finish: t.finish, splits: t.splits || [],
        route: t.route || [], created: Date.now(), best: null, runs: 0,
        shared: { id: t.id, code: t.code, owner: t.owner }
      };
      S.tracks.unshift(tr);
    } else {
      tr.name = t.name; tr.start = t.start; tr.finish = t.finish;
      tr.splits = t.splits || []; tr.route = t.route || [];
      tr.shared = { id: t.id, code: t.code, owner: t.owner };
    }
    S.activeId = tr.id;
    S.mode = 'setup';
    S.follow = false;
    persistTracks();
    closePage();
    renderGates(); renderSheet(); fitTrack();
    toast('已加载共享赛道：' + t.name);
  }

  function loadSharedByCode(code) {
    return api('/tracks/by-code/' + encodeURIComponent(code)).then(function (d) {
      loadSharedTrack(d.track);
      return d;
    });
  }

  function copyText(txt) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { toast('已复制'); }, function () { toast('复制失败，长按链接手动复制'); });
    } else {
      var i = document.createElement('textarea');
      i.value = txt; document.body.appendChild(i); i.select();
      try { document.execCommand('copy'); toast('已复制'); } catch (e) { toast('复制失败，长按链接手动复制'); }
      i.remove();
    }
  }

  function openShareModal(t, pending) {
    var link = location.origin + '/?s=' + t.code;
    openModal('<h3>赛道已共享<button data-close>✕</button></h3>' +
      '<div class="share-code">' + t.code + '</div>' +
      '<div class="ptip" style="text-align:center;margin:0 0 10px">' +
      (t.city ? '已归到「' + esc(t.city) + '」<br>' : '') +
      (pending ? '<b style="color:var(--warn)">正在审核中</b>，通过后别人才能打开这一页。<br>' : '') +
      '把链接发给朋友，打开就能跑同一条山路、一起上排行榜。</div>' +
      '<div class="copyline"><input id="shareLink" readonly value="' + esc(link) + '">' +
      '<button class="gbtn primary" id="copyLink">复制</button></div>' +
      '<div class="btnrow"><button class="btn ghost sm" id="shareSys">分享</button>' +
      '<button class="btn primary sm" id="shareBoard">看排行榜</button></div>' +
      '<div class="tip">链接要服务器能访问才打得开。现在服务跑在手机本机（127.0.0.1），同一台手机上有效；发给别人需要把服务放到局域网或公网。</div>');
    $('#copyLink').onclick = function () { copyText(link); };
    $('#shareSys').onclick = function () {
      if (navigator.share) {
        navigator.share({ title: '弯心 · ' + t.name, text: '来跑这条山路：' + link }).catch(function () { });
      } else copyText(link);
    };
    $('#shareBoard').onclick = function () { closeModal(); openPage('boardDetail', t.code); renderPage(); };
  }

  function uploadTrack(tr) {
    var body = {
      name: tr.name, city: tr.city || '', start: tr.start, finish: tr.finish,
      splits: tr.splits || [], route: tr.route || []
    };
    api('/tracks', { method: 'POST', body: body }).then(function (d) {
      tr.shared = { id: d.track.id, code: d.track.code, owner: d.track.owner };
      persistTracks(); renderSheet(); openShareModal(d.track, d.pending);
      toast(d.pending ? '已提交，审核通过后会出现在排行榜' : '已上传到「' + (tr.city || '未标注城市') + '」排行榜');
    }).catch(function (e) { toast('上传失败：' + e.message, true); });
  }

  function openCityPicker(tr, editOnly) {
    var known = [];
    ((S.boardData && S.boardData.cities) || []).forEach(function (c) { known.push(c.city); });
    S.tracks.forEach(function (t) { if (t.city && known.indexOf(t.city) < 0) known.push(t.city); });
    var cur = tr.city || load('ps.city.v1', '') || '';
    var chips = known.slice(0, 10).map(function (c) {
      return '<button class="chip" data-pickcity="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('');
    openModal('<h3>这条赛道在哪个城市<button data-close>✕</button></h3>' +
      '<div class="prow" style="border:0;padding-top:2px"><input id="cityInput" maxlength="12" placeholder="如 贵阳 / 杭州 / 成都" value="' + esc(cur) + '"></div>' +
      (chips ? '<div class="chips">' + chips + '</div>' : '') +
      '<div class="tip">城市用来在排行榜里分类和筛选，同城的赛道会排在一起。之后也能改。</div>' +
      '<div class="btnrow"><button class="btn ghost" data-close>取消</button>' +
      '<button class="btn primary" id="cityOk">' + (editOnly ? '保存' : '上传到排行榜') + '</button></div>');
    var input = $('#cityInput');
    if (input) input.focus();
    Array.prototype.forEach.call(document.querySelectorAll('[data-pickcity]'), function (b) {
      b.onclick = function () { if (input) input.value = b.dataset.pickcity; };
    });
    $('#cityOk').onclick = function () {
      var city = (input && input.value || '').trim();
      if (!city) { toast('填一个城市名', true); return; }
      tr.city = city.slice(0, 12);
      save('ps.city.v1', tr.city);
      persistTracks();
      closeModal();
      if (editOnly) {
        if (tr.shared) {
          api('/tracks/' + tr.shared.id, { method: 'PUT', body: { city: tr.city } })
            .then(function () { toast('城市已改为 ' + tr.city); })
            .catch(function (e) { toast('同步失败：' + e.message, true); });
        } else {
          toast('城市已设为 ' + tr.city);
        }
        renderSheet();
      } else {
        uploadTrack(tr);
      }
    };
  }

  function shareCurrentTrack() {
    var tr = ensureTrack();
    if (!gateOK(tr.start) || !gateOK(tr.finish)) { toast('先把起点和终点门设好', true); return; }
    if (!S.user) { openPage('auth', 'login'); toast('先登录，才能把赛道传到排行榜'); return; }
    if (!tr.city) { openCityPicker(tr); return; }
    uploadTrack(tr);
  }

  /* ---------------- 导航到起点 ---------------- */
  function openNav(lat, lng, name) {
    if (!isFinite(lat) || !isFinite(lng)) { toast('这个赛道还没有起点坐标', true); return; }
    var g = C.wgs2gcj(lat, lng);
    var label = name || '起点';
    openModal('<h3>导航到起点<button data-close>✕</button></h3>' +
      '<div class="mrow" data-nav-app="amap"><div class="mi"><b>高德地图</b><small>启动车机导航，山路最全</small></div><span class="list-chev">›</span></div>' +
      '<div class="mrow" data-nav-app="baidu"><div class="mi"><b>百度地图</b><small>备选路线</small></div><span class="list-chev">›</span></div>' +
      '<div class="ptip">目标：' + esc(label) + ' · ' + lat.toFixed(5) + ', ' + lng.toFixed(5) +
      '<br>门线中心的坐标，到了附近再微调停车位置。</div>');
    S.nav = { lat: lat, lng: lng, gcj: g, name: label };
  }

  function launchScheme(url) {
    try {
      var a = document.createElement('a');
      a.href = url; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { }
  }

  function navToScheme(app) {
    var n = S.nav; if (!n) return;
    var nm = encodeURIComponent(n.name);
    var url = '';
    if (app === 'amap') {
      url = 'androidamap://navi?sourceApplication=apex&poiname=' + nm +
        '&lat=' + n.gcj[0].toFixed(6) + '&lon=' + n.gcj[1].toFixed(6) + '&dev=0&style=2';
    } else if (app === 'baidu') {
      url = 'baidumap://map/direction?destination=latlng:' + n.gcj[0].toFixed(6) + ',' + n.gcj[1].toFixed(6) +
        '|name:' + nm + '&coord_type=gcj02&mode=driving&src=webapp.apex';
    } else {
      url = 'baidumap://map/direction?destination=latlng:' + n.gcj[0].toFixed(6) + ',' + n.gcj[1].toFixed(6) +
        '|name:' + nm + '&coord_type=gcj02&mode=driving&src=webapp.apex';
    }
    closeModal();
    setTimeout(function () { launchScheme(url); }, 60);
  }

  function maybeSubmitRun(tr, result) {
    if (!tr || !tr.shared) return;
    if (!S.token) { result.noLogin = true; return; }
    api('/tracks/' + tr.shared.id + '/runs', {
      method: 'POST',
      body: { ms: result.ms, dist: result.dist, maxSpeed: result.maxSpeed, avg: result.avg }
    }).then(function (d) {
      result.submitted = d;
      if (d.rank) toast('已上榜：第 ' + d.rank + ' 名 / 共 ' + d.total + ' 人');
      if (S.mode === 'result') renderSheet();
    }).catch(function (e) { toast('上榜失败：' + e.message, true); });
  }

  function bindPage() {
    $('#pageBody').addEventListener('click', function (e) {
      var act = e.target.closest('[data-act]');
      if (act) {
        var a = act.dataset.act;
        if (a === 'logout') return logout();
        if (a === 'boardpage') return openPage('board');
        if (a === 'openmap') return loadSharedByCode(S.page.arg).then(function () { closePage(); });
      }
      var cityBtn = e.target.closest('[data-city]');
      if (cityBtn) {
        S.boardFilter = { city: cityBtn.dataset.city, mine: false };
        renderBoardList();
        return;
      }
      if (e.target.closest('[data-mine]')) {
        var f = S.boardFilter || { city: '', mine: false };
        S.boardFilter = { city: '', mine: !f.mine };
        renderBoardList();
        return;
      }
      var op = e.target.closest('[data-open]');
      if (op) return openPage('boardDetail', op.dataset.open);
      var sh = e.target.closest('[data-share]');
      if (sh) return openPage('boardDetail', sh.dataset.share);
    });
    $('#pageBack').onclick = function () {
      if (S.page && S.page.kind === 'boardDetail') openPage('board');
      else if (S.page && (S.page.kind === 'auth' || S.page.kind === 'me')) goTab('run');
      else closePage();
    };
  }

  function initSocial() {
    var tabs = document.querySelectorAll('#tabbar .tab');
    for (var i = 0; i < tabs.length; i++) {
      (function (b) {
        b.onclick = function () {
          vibrate(8);
          goTab(b.dataset.tab);
        };
      })(tabs[i]);
    }
    bindPage();
    updateAva();
    if (S.token) {
      api('/me').then(function (d) {
        S.user = d.user; updateAva();
        if (S.mode === 'setup' && !S.editMode) renderSheet();
      }).catch(function (e) {
        if (e.status === 401) { S.token = ''; save(TOKEN_KEY, ''); updateAva(); }
      });
    }
    var m = /[?&]s=([A-Za-z0-9]{4,10})/.exec(location.search);
    if (m) {
      loadSharedByCode(m[1].toUpperCase()).catch(function (e) { toast('共享赛道打开失败：' + e.message, true); });
      try { history.replaceState(null, '', location.pathname); } catch (e) { }
    }
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    S.tracks = load(LS.tracks, []);
    S.activeId = S.tracks[0] ? S.tracks[0].id : null;
    ensureTrack();
    backfillRoutes();
    initMap();
    bindSheet();
    bindModal();

    $('#btnTracks').onclick = openTracks;
    $('#btnLocate').onclick = locateMe;
    $('#btnFit').onclick = fitTrack;
    $('#gpsChip').onclick = function () {
      var f = S.lastFix;
      if (f) {
        toast('精度 ±' + Math.round(f.acc) + ' m · 海拔 ' + (f.alt != null ? Math.round(f.alt) + ' m' : '—') +
          ' · 速度 ' + Math.round((f.speed || 0) * 3.6) + ' km/h · 采样 ' + (S.rate ? S.rate.toFixed(1) + ' Hz' : '—'));
      } else {
        toast('正在请求定位…');   // 点击属于手势，浏览器此时更愿意弹授权框
        startGPS();
      }
    };
    $('#hint').addEventListener('click', function (e) { if (e.target.classList.contains('x')) hideHint(); });
    var grab = $('#sheet .grab');
    if (grab) {
      grab.onclick = function () {
        var sh = $('#sheet');
        sh.classList.toggle('expanded');
        vibrate(8);
        setTimeout(syncSheetHeight, 280);
      };
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && (S.mode === 'running' || S.mode === 'ready')) keepAwake(true);
    });
    window.addEventListener('resize', syncSheetHeight);

    renderGates();
    renderSheet();
    initSocial();
    startGPS();

    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-navlat]');
      if (!b) return;
      openNav(parseFloat(b.dataset.navlat), parseFloat(b.dataset.navlng), b.dataset.navname || '起点');
    });

    var splash = $('#splash');
    if (splash) {
      setTimeout(function () {
        splash.classList.add('hide');
        setTimeout(function () { if (splash.parentNode) splash.parentNode.removeChild(splash); }, 600);
      }, 520);
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(function () { });
    }
    setTimeout(syncSheetHeight, 300);
  }

  // 供调试/测试使用
  window.PSAPP = { S: S, startDemo: startDemo, C: C, updateTrackRoute: updateTrackRoute, routeLength: routeLength };
  boot();
})();
