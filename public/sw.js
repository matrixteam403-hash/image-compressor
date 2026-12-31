/*
 * Ember's offline shell. The app itself never sends a file anywhere, so it
 * should also open with no network. Hashed build files are immutable, so they
 * are cache-first. Unhashed files (favicon, shell) use stale-while-revalidate
 * so they can never stay stale forever, and navigations go to the network
 * first — but only a successful (ok) page is cached as the offline shell, so
 * a broken deploy's 404/500 can never poison offline mode.
 */
const CACHE = 'ember-v2';
const SHELL = ['./', './index.html', './favicon.svg'];

/** Vite emits content-hashed names under assets/, e.g. index-a1b2c3d4.js. */
function isHashedAsset(url) {
  return url.pathname.includes('/assets/') && /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(url.pathname);
}

function cacheOkResponse(request, response) {
  if (!response.ok) return Promise.resolve();
  const copy = response.clone();
  return caches.open(CACHE).then((cache) => cache.put(request, copy));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Never cache an error page as the offline shell.
          event.waitUntil(cacheOkResponse('./index.html', response));
          return response;
        })
        .catch(() => caches.match('./index.html').then((hit) => hit || caches.match('./'))),
    );
    return;
  }

  if (isHashedAsset(url)) {
    event.respondWith(
      caches.match(request).then((hit) => {
        if (hit) return hit;
        return fetch(request).then((response) => {
          event.waitUntil(cacheOkResponse(request, response));
          return response;
        });
      }),
    );
    return;
  }

  // Unhashed assets: serve the cached copy immediately, refresh it in the
  // background so the next visit gets the new version.
  event.respondWith(
    caches.match(request).then((hit) => {
      const refresh = fetch(request)
        .then((response) => cacheOkResponse(request, response).then(() => response))
        .catch(() => hit);
      event.waitUntil(refresh.catch(() => {}));
      return hit || refresh;
    }),
  );
});
