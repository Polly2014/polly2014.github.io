// Versioned assets are immutable; the HTML selects the current release.
const CACHE_NAME = 'polly-blog-v11';
// Local authoring must never pair fresh HTML with stale cache-first CSS.
// The production domain retains its original offline caching behavior.
const LOCAL_PREVIEW = ['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname);
const STATIC_ASSETS = [
  '/',
  '/css/style_new.css?v=20261229b',
  '/js/tts.js',
  '/js/polly-chat.js?v=20261229c',
  '/vendor/js/marked.min.js',
  '/vendor/js/purify.min.js',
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
        names.filter(function(n) { return n.startsWith('polly-blog-') && (LOCAL_PREVIEW || n !== CACHE_NAME); })
             .map(function(n) { return caches.delete(n); })
      );
    })
  );
  self.clients.claim();
});

// Keep the cache write alive even after a fast cached response has been returned.
self.addEventListener('fetch', function(e) {
  var url = new URL(e.request.url);

  // Skip non-GET and cross-origin
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  if (LOCAL_PREVIEW) {
    e.respondWith(fetch(e.request, { cache: 'no-store' }));
    return;
  }

  if (e.request.headers.has('range')) return;
  const html = e.request.mode === 'navigate' || e.request.headers.get('accept')?.includes('text/html');
  const unversioned = /\.(js|css)$/.test(url.pathname) && !url.searchParams.has('v');
  const chatData = ['/polly-prompt.json', '/latest-post.json'].includes(url.pathname);
  const cached = caches.open(CACHE_NAME).then(cache => cache.match(e.request));
  const network = cached.then(async hit => {
    if (hit && !html && !unversioned && !chatData) return { response: hit };
    const response = await fetch(e.request, chatData ? { cache: 'no-cache' } : {});
    return { response, copy: response.ok ? response.clone() : null };
  });
  e.waitUntil(network.then(async ({ copy }) => {
    if (copy) await (await caches.open(CACHE_NAME)).put(e.request, copy);
  }).catch(error => console.warn('Cache refresh failed:', error)));
  e.respondWith(cached.then(hit => {
    if (hit && chatData && Date.now() - Date.parse(hit.headers.get('date')) < 3600000) return hit;
    const fresh = network.then(({ response }) => response.status >= 500 && hit ? hit : response);
    if (!hit) return fresh;
    if (!html && !unversioned && !chatData) return hit;
    const fallback = new Promise(resolve => setTimeout(() => resolve(hit), 1200));
    return Promise.race([fresh.catch(() => hit), fallback]);
  }));
});
