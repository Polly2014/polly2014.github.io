// Polly's Blog — Service Worker (Network-first for HTML/JS/CSS, cache-first for images/fonts)
const CACHE_NAME = 'polly-blog-v9';
// Local authoring must never pair fresh HTML with stale cache-first CSS.
// The production domain retains its original offline caching behavior.
const LOCAL_PREVIEW = ['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname);
const STATIC_ASSETS = [
  '/',
  '/css/style.css',
  '/js/tts.js',
  '/js/polly-chat.js',
  '/images/polly.png',
  '/images/polly.ico'
];

// Install: cache static assets
self.addEventListener('install', function(e) {
  if (LOCAL_PREVIEW) {
    e.waitUntil(self.skipWaiting());
    return;
  }
  e.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.addAll(STATIC_ASSETS);
    })
  );
  self.skipWaiting();
});

// Activate: clean old caches
self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(names) {
      return Promise.all(
        names.filter(function(n) { return LOCAL_PREVIEW ? n.startsWith('polly-blog-') : n !== CACHE_NAME; })
             .map(function(n) { return caches.delete(n); })
      );
    })
  );
  self.clients.claim();
});

// Fetch: network-first for HTML, cache-first for static assets
self.addEventListener('fetch', function(e) {
  var url = new URL(e.request.url);

  // Skip non-GET and cross-origin
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  if (LOCAL_PREVIEW) {
    e.respondWith(fetch(e.request, { cache: 'no-store' }));
    return;
  }

  // HTML, JS, CSS: network first so updates take effect immediately on mobile
  var isFreshAsset =
    (e.request.headers.get('accept') && e.request.headers.get('accept').includes('text/html')) ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css');
  if (isFreshAsset) {
    e.respondWith(
      fetch(e.request).then(function(resp) {
        var clone = resp.clone();
        caches.open(CACHE_NAME).then(function(cache) { cache.put(e.request, clone); });
        return resp;
      }).catch(function() {
        return caches.match(e.request);
      })
    );
    return;
  }

  // Static assets: cache first
  e.respondWith(
    caches.match(e.request).then(function(cached) {
      return cached || fetch(e.request).then(function(resp) {
        var clone = resp.clone();
        caches.open(CACHE_NAME).then(function(cache) { cache.put(e.request, clone); });
        return resp;
      });
    })
  );
});
