/* 弯心 APEX · 纯计算核心（浏览器与 Node 通用，无 DOM 依赖）
 * 坐标系约定：内部一律 WGS-84（[lat, lng]），显示时再按底图基准转换。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PSCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var R = 6371008.8; // 地球平均半径（米）
  var rad = function (d) { return (d * Math.PI) / 180; };
  var deg = function (r) { return (r * 180) / Math.PI; };

  /* ---------- 几何 / 距离 ---------- */

  // Haversine 距离，单位米
  function distance(a, b) {
    var dLat = rad(b[0] - a[0]);
    var dLng = rad(b[1] - a[1]);
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  // 方位角（0=北，顺时针）
  function bearing(a, b) {
    var y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    var x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) -
      Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }

  // 以 origin 为原点的局部平面坐标（米），跑山尺度足够精确
  function project(p, origin) {
    var kx = rad(1) * R * Math.cos(rad(origin[0]));
    var ky = rad(1) * R;
    return [(p[1] - origin[1]) * kx, (p[0] - origin[0]) * ky];
  }

  function unproject(xy, origin) {
    var kx = rad(1) * R * Math.cos(rad(origin[0]));
    var ky = rad(1) * R;
    return [origin[0] + xy[1] / ky, origin[1] + xy[0] / kx];
  }

  function cross(a, b) { return a[0] * b[1] - a[1] * b[0]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1]]; }

  /* ---------- 计时门 ---------- */

  // gate: { a:[lat,lng], b:[lat,lng], flip:boolean }
  function gateLength(gate) { return distance(gate.a, gate.b); }

  function gateCenter(gate) {
    return [(gate.a[0] + gate.b[0]) / 2, (gate.a[1] + gate.b[1]) / 2];
  }

  // 允许通过的方向（单位向量，局部坐标），与 flip 相关
  function gateDirection(gate) {
    var o = gateCenter(gate);
    var a = project(gate.a, o), b = project(gate.b, o);
    var v = sub(b, a);
    var n = [-v[1], v[0]]; // 左手法线：cross(v, n) > 0
    var len = Math.hypot(n[0], n[1]) || 1;
    var s = gate.flip ? -1 : 1;
    return [(n[0] / len) * s, (n[1] / len) * s];
  }

  // 允许方向的地理方位角
  function gateHeading(gate) {
    var d = gateDirection(gate);
    return (deg(Math.atan2(d[0], d[1])) + 360) % 360;
  }

  /**
   * 判断轨迹段 p1->p2 是否穿过门。
   * 返回 { hit, t, dir, forward, point } ；t 为 p1->p2 上的比例(0..1)
   */
  function segmentCrossGate(p1, p2, gate) {
    var o = gateCenter(gate);
    var A = project(p1, o), B = project(p2, o);
    var Q1 = project(gate.a, o), Q2 = project(gate.b, o);
    var d1 = sub(B, A), d2 = sub(Q2, Q1);
    var den = cross(d1, d2);
    if (Math.abs(den) < 1e-9) return { hit: false }; // 平行
    var qp = sub(Q1, A);
    var t = cross(qp, d2) / den;
    var u = cross(qp, d1) / den;
    if (t < 0 || t > 1 || u < 0 || u > 1) return { hit: false };
    var dirSign = cross(d2, d1) > 0 ? 1 : -1; // cross(门向量, 行进向量) 符号
    var forward = gate.flip ? dirSign < 0 : dirSign > 0;
    var point = unproject([A[0] + d1[0] * t, A[1] + d1[1] * t], o);
    return { hit: true, t: t, dir: dirSign, forward: forward, point: point };
  }

  /* ---------- 轨迹与成绩 ---------- */

  // pts: [{t(ms), lat, lng, spd(m/s)}] -> 累计距离
  function cumulative(pts) {
    var d = 0;
    for (var i = 0; i < pts.length; i++) {
      if (i > 0) d += distance([pts[i - 1].lat, pts[i - 1].lng], [pts[i].lat, pts[i].lng]);
      pts[i].d = d;
    }
    return d;
  }

  /**
   * 按固定间距生成分段成绩。
   * pts: [{t, lat, lng, d}]（d 为累计米数，用 cumulative 预填）
   * step: 米；返回 [{d, t, ms, v}]
   */
  function autoSplits(pts, step) {
    var out = [];
    if (!pts || pts.length < 2 || !(step > 0)) return out;
    var next = step;
    var t0 = pts[0].t;
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i];
      while (b.d >= next) {
        var seg = b.d - a.d;
        var r = seg > 0 ? (next - a.d) / seg : 0;
        var t = a.t + (b.t - a.t) * r;
        var dt = (t - (out.length ? out[out.length - 1].t : t0)) / 1000;
        out.push({ d: next, t: t, ms: t - t0, v: dt > 0 ? step / dt : 0 });
        next += step;
      }
    }
    return out;
  }

  // 平均速度 m/s，去掉首尾静止
  function avgSpeed(dist, ms) { return ms > 0 ? (dist / ms) * 1000 : 0; }

  // 时间格式化：01:23.45
  function fmtTime(ms) {
    if (ms == null || !isFinite(ms) || ms < 0) return '--:--.--';
    var cs = Math.floor(ms / 10) % 100;
    var s = Math.floor(ms / 1000) % 60;
    var m = Math.floor(ms / 60000) % 60;
    var h = Math.floor(ms / 3600000);
    var p2 = function (n) { return n < 10 ? '0' + n : '' + n; };
    return (h > 0 ? h + ':' + p2(m) : p2(m)) + ':' + p2(s) + '.' + p2(cs);
  }

  function fmtDist(m) {
    if (!isFinite(m)) return '--';
    if (m < 1000) return Math.round(m) + ' m';
    return (m / 1000).toFixed(2) + ' km';
  }

  /* ---------- 坐标系转换（WGS-84 <-> GCJ-02） ---------- */

  var A = 6378245.0;
  var EE = 0.00669342162296594323;

  function outOfChina(lat, lng) {
    return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }

  function transformLat(x, y) {
    var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
    r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3;
    r += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
    return r;
  }

  function transformLng(x, y) {
    var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
    r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3;
    r += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;
    return r;
  }

  function wgs2gcj(lat, lng) {
    if (outOfChina(lat, lng)) return [lat, lng];
    var dLat = transformLat(lng - 105, lat - 35);
    var dLng = transformLng(lng - 105, lat - 35);
    var radLat = rad(lat);
    var magic = 1 - EE * Math.sin(radLat) * Math.sin(radLat);
    var sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sqrtMagic)) * Math.PI);
    dLng = (dLng * 180) / ((A / sqrtMagic) * Math.cos(radLat) * Math.PI);
    return [lat + dLat, lng + dLng];
  }

  function gcj2wgs(lat, lng) {
    if (outOfChina(lat, lng)) return [lat, lng];
    var wLat = lat, wLng = lng;
    for (var i = 0; i < 5; i++) {
      var g = wgs2gcj(wLat, wLng);
      wLat += lat - g[0];
      wLng += lng - g[1];
    }
    return [wLat, wLng];
  }

  /* ---------- GPX ---------- */

  function toGPX(points, name) {
    var esc = function (s) {
      return String(s == null ? '' : s).replace(/[<>&"']/g, function (c) {
        return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c];
      });
    };
    var body = points.map(function (p) {
      return '      <trkpt lat="' + p.lat.toFixed(7) + '" lon="' + p.lng.toFixed(7) + '">' +
        (p.alt != null && isFinite(p.alt) ? '<ele>' + p.alt.toFixed(1) + '</ele>' : '') +
        '<time>' + new Date(p.t).toISOString() + '</time></trkpt>';
    }).join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<gpx version="1.1" creator="APEX Timer" xmlns="http://www.topografix.com/GPX/1/1">\n' +
      '  <trk><name>' + esc(name || '跑山') + '</name><trkseg>\n' + body + '\n  </trkseg></trk>\n</gpx>';
  }

  return {
    R: R, distance: distance, bearing: bearing, project: project, unproject: unproject,
    gateLength: gateLength, gateCenter: gateCenter, gateDirection: gateDirection,
    gateHeading: gateHeading, segmentCrossGate: segmentCrossGate,
    cumulative: cumulative, autoSplits: autoSplits, avgSpeed: avgSpeed,
    fmtTime: fmtTime, fmtDist: fmtDist,
    wgs2gcj: wgs2gcj, gcj2wgs: gcj2wgs, outOfChina: outOfChina, toGPX: toGPX
  };
});
