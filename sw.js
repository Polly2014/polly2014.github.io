const CACHE_NAME = 'polly-blog-v14';
const LOCAL_PREVIEW = ['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname);
const FRESH_WINDOW = 10 * 60 * 1000;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith('polly-blog-') && (LOCAL_PREVIEW || name !== CACHE_NAME))
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

// The initial document and scripts arrived before this worker took control.
self.addEventListener('message', event => {
  if (LOCAL_PREVIEW || event.data?.type !== 'cache-home' || !Array.isArray(event.data.scripts)) return;
  const scripts = event.data.scripts.filter(path =>
    /^\/(?:js\/polly-chat|vendor\/js\/(?:marked|purify)\.min)\.js\?h=[a-f0-9]+$/.test(path));
  const avatar = /^\/processed_images\/polly\.[a-f0-9]+\.webp$/.test(event.data.avatar)
    ? event.data.avatar : '/images/polly.png';
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(
    ['/', avatar, ...scripts].map(path => new Request(path, { cache: 'force-cache' }))
  )).catch(error => console.warn('Offline homepage unavailable:', error)));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin ||
      request.headers.has('range') || request.headers.has('authorization') || request.cache === 'no-store') return;
  if (LOCAL_PREVIEW) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  const html = request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html');
  const content = html || ['/latest-post.json'].includes(url.pathname);
  const asset = /\.(js|css|webp|png|jpg|jpeg|ico|svg|woff2?)$/i.test(url.pathname);
  const versioned = url.searchParams.has('h') || url.searchParams.has('v');
  if (content ? url.search || (html && !url.pathname.endsWith('/')) : !asset || (url.search && !versioned)) return;

  const immutable = asset && (versioned || url.pathname.startsWith('/processed_images/'));
  const reload = request.cache === 'reload' || request.cache === 'no-cache';
  const cache = caches.open(CACHE_NAME);
  const cached = cache.then(store => store.match(request)).catch(error => {
    console.warn('Cache read failed:', error);
    return null;
  });
  const refresh = cached.then(async hit => {
    if (hit && immutable && !reload) return { response: hit };
    const response = await fetch(request, content ? { cache: 'no-cache' } : {});
    const privateResponse = /no-store|private/i.test(response.headers.get('cache-control') || '');
    const remove = privateResponse || response.status === 404 || response.status === 410;
    const save = !remove && response.status === 200 && !response.redirected;
    return { response, remove, copy: save ? response.clone() : null };
  });
  event.waitUntil(refresh.then(async ({ remove, copy }) => {
    if (remove) await (await cache).delete(request);
    else if (copy) await (await cache).put(request, copy);
  }).catch(error => console.warn('Cache refresh failed:', error)));

  event.respondWith(cached.then(hit => {
    const fresh = refresh.then(({ response }) => response.status >= 500 && hit ? hit : response);
    if (!hit) return fresh;
    const available = fresh.catch(() => hit);
    if (reload) return available;
    if (immutable || Date.now() - Date.parse(hit.headers.get('date')) < FRESH_WINDOW) return hit;
    // Older pages get a brief chance to refresh; a slow network must not hold the screen blank.
    return Promise.race([available, new Promise(resolve => setTimeout(() => resolve(hit), 300))]);
  }));
});
