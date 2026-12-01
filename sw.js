/* 弯心 APEX · Service Worker：让 App 像原生应用一样离线启动（地图瓦片仍需网络） */
var CACHE = 'apex-v1';
var SHELL = [
  './',
  './index.html',
  './css/style.css',
  './js/core.js',
  './js/app.js',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './manifest.webmanifest'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL).catch(function () { });
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // 地图瓦片：走网络，不缓存（缓存会占用大量空间）
  if (/autonavi|openstreetmap|tile/.test(url.hostname)) return;

  // 同源资源：网络优先，失败再用缓存（保证改完代码刷新即生效）
  e.respondWith(
    fetch(e.request).then(function (res) {
      if (res.ok && url.origin === location.origin) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(e.request).then(function (hit) {
        return hit || caches.match('./index.html');
      });
    })
  );
});
