/* 诊断浮层：只有 URL 带 ?debug=1 时才显示 */
(function () {
  if (!/[?&]debug=1/.test(location.search)) return;
  var panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:9999;background:rgba(0,0,0,.9);color:#7df;font:11px monospace;padding:6px;max-height:46vh;overflow:auto;white-space:pre-wrap';
  panel.onclick = function () { panel.remove(); };
  document.body.appendChild(panel);
  var lines = [];
  function log(s) { lines.push(s); panel.textContent = lines.slice(-16).join('\n'); }
  window.addEventListener('error', function (e) { log('ERR ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno); });
  window.addEventListener('unhandledrejection', function (e) { log('REJ ' + (e.reason && e.reason.message || e.reason)); });

  if (navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'geolocation' }).then(function (p) {
      log('perm=' + p.state);
      p.onchange = function () { log('perm -> ' + p.state); };
    }, function (e) { log('perm err ' + e.message); });
  }
  log('secure=' + (window.isSecureContext ? 'yes' : 'no'));

  var ok = 0, err = 0;
  navigator.geolocation.watchPosition(function (pos) {
    ok++;
    var c = pos.coords;
    log('fix#' + ok + ' acc=' + (c.accuracy == null ? '-' : Math.round(c.accuracy)) + 'm ' +
      c.latitude.toFixed(5) + ',' + c.longitude.toFixed(5) +
      ' spd=' + (c.speed == null ? '-' : c.speed.toFixed(1)) + ' alt=' + (c.altitude == null ? '-' : Math.round(c.altitude)));
  }, function (e) {
    err++;
    log('ERR#' + err + ' code=' + e.code + ' ' + e.message);
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });

  function rect(sel) {
    var el = document.querySelector(sel);
    if (!el) return sel + '=none';
    var r = el.getBoundingClientRect();
    return sel + ' ' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
  }
  setTimeout(function () {
    log('vw=' + window.innerWidth + ' vh=' + window.innerHeight);
    ['#map', '.topbar', '#sheet', '#sheetFoot', '#tabbar', '#page', '#hud'].forEach(function (s2) { log(rect(s2)); });
  }, 2500);

  setInterval(function () {
    if (window.PSAPP) {
      var S = PSAPP.S;
      log('app fixes=' + (S.lastFix ? 'y' : 'n') + ' buf=' + S.buf.length + ' rate=' + (S.rate ? S.rate.toFixed(1) : '-') + ' mode=' + S.mode);
    }
  }, 3000);
})();
