const CACHE_NAME = '__CACHE_VERSION__';
const PRECACHE_ASSETS = /*__PRECACHE_ASSETS__*/[];

async function cleanResponse(response) {
  if (!response || !response.redirected) return response;
  const body = await response.blob();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await Promise.all(
          PRECACHE_ASSETS.map(async (url) => {
            const res = await fetch(url, { cache: 'reload' });
            if (res.ok) {
              await cache.put(url, await cleanResponse(res));
            }
          })
        );
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      caches.match('./', { ignoreSearch: true }).then((cached) => {
        if (cached) return cleanResponse(cached);
        return fetch(event.request)
          .then((res) => cleanResponse(res))
          .catch(() => caches.match('./', { ignoreSearch: true }));
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then(async (response) => {
          const cleaned = await cleanResponse(response);
          if (cleaned && cleaned.status === 200 && cleaned.type === 'basic') {
            const copy = cleaned.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return cleaned;
        })
        .catch(() => Response.error());
    })
  );
});
