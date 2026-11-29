/* FILMROOM service worker — offline-first app shell */
var CACHE = 'filmroom-v3';
var ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './js/filters.js',
  './js/pixel.js',
  './js/shape.js',
  './js/brush.js',
  './js/editor.js',
  './js/camera.js',
  './js/app.js',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      /* cache:'reload' — bypass the HTTP cache so an updated deploy really
       * replaces the files a previous version had cached */
      return cache.addAll(ASSETS.map(function (u) {
        try { return new Request(u, { cache: 'reload' }); }
        catch (e) { return u; }
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) {
        return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  /* Cross-origin requests (MediaPipe ES module / wasm / model CDN) are left
   * entirely to the network: the Cache API refuses opaque or redirected
   * cross-origin responses and would otherwise raise cache errors. */
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put('./index.html', copy); });
        return res;
      }).catch(function () {
        return caches.match('./index.html').then(function (hit) {
          return hit || caches.match('./');
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.status === 200 && res.type === 'basic') {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); }).catch(function () { });
        }
        return res;
      }).catch(function (err) {
        return caches.match(req).then(function (fallback) {
          if (fallback) return fallback;
          throw err;
        });
      });
    })
  );
});
