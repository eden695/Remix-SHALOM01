// Service Worker for SHALOM - Full Offline PWA, Fast Timeout Fallback & Background Sync
const CACHE_NAME = 'shalom-cache-v14';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './pwa-192x192.png',
  './pwa-512x512.png',
  './pwa-maskable-512x512.png',
  './apple-touch-icon.png',
  './shalom_logo.jpg',
  './shalom_logo_512x512.png',
  './shalom_logo_512x512.jpg',
  './icon.png',
];

function fetchWithTimeout(request, timeoutMs = 1500, cacheMode = 'no-store') {
  return new Promise((resolve, reject) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (controller) controller.abort();
      reject(new Error('network-timeout'));
    }, timeoutMs);

    const options = { cache: cacheMode };
    if (controller) {
      options.signal = controller.signal;
    }

    fetch(request, options)
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function matchOfflineHtml(request) {
  const cachedExact = await caches.match(request, { ignoreSearch: true });
  if (cachedExact) return cachedExact;
  const fallbackIndex = await caches.match('./index.html', { ignoreSearch: true });
  if (fallbackIndex) return fallbackIndex;
  const fallbackRoot = await caches.match('./', { ignoreSearch: true });
  return fallbackRoot || Response.error();
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        ASSETS_TO_CACHE.map(async (assetUrl) => {
          try {
            const response = await fetchWithTimeout(assetUrl, 3000, 'reload');
            if (response && response.ok) {
              await cache.put(assetUrl, response);
            }
          } catch {
            // Non-blocking: skip unreachable asset during pre-cache
          }
        })
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) =>
      Promise.all(
        cacheNames.map((name) => {
          if (name !== CACHE_NAME && name.startsWith('shalom-cache-')) {
            return caches.delete(name);
          }
          return Promise.resolve(false);
        })
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Background Sync: notify all open SHALOM clients when connectivity returns
self.addEventListener('sync', (event) => {
  if (event.tag === 'shalom-outbox-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => {
          client.postMessage({ type: 'SHALOM_TRIGGER_SYNC' });
        });
      })
    );
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (!url.protocol.startsWith('http') || url.origin !== self.location.origin) return;

  // Never intercept API calls (handled with non-blocking AbortController + IndexedDB queue)
  // or Vite HMR/dev internals
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('/@vite') ||
    url.pathname.includes('/@react-refresh') ||
    url.pathname.includes('hot-update')
  ) {
    return;
  }

  // In dev mode, Vite serves /src/ and /node_modules/ modules: NetworkFirst with fast timeout & cache fallback
  if (url.pathname.includes('/src/') || url.pathname.includes('/node_modules/')) {
    event.respondWith(
      fetchWithTimeout(event.request, 2000, 'default')
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request).then((cached) => cached || Response.error()))
    );
    return;
  }

  // Navigation / HTML: Fast-timeout NetworkFirst with instant offline cache fallback
  if (event.request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    event.respondWith(
      fetchWithTimeout(event.request, 1500, 'no-store')
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            const indexCopy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, copy);
              cache.put('./index.html', indexCopy);
            });
            return networkResponse;
          }
          return matchOfflineHtml(event.request);
        })
        .catch(() => matchOfflineHtml(event.request))
    );
    return;
  }

  // Hashed production assets (JS, CSS, WOFF2 fonts): CacheFirst for instant offline boot
  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
        if (cachedResponse) return cachedResponse;
        return fetchWithTimeout(event.request, 3000, 'default')
          .then((networkResponse) => {
            if (networkResponse && networkResponse.ok) {
              const copy = networkResponse.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
            }
            return networkResponse;
          })
          .catch(() => Response.error());
      })
    );
    return;
  }

  // Other local assets (manifest, logos, icons): Stale-While-Revalidate with timeout
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        fetchWithTimeout(event.request, 2500, 'default')
          .then((networkResponse) => {
            if (networkResponse && networkResponse.ok) {
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, networkResponse));
            }
          })
          .catch(() => {});
        return cachedResponse;
      }
      return fetchWithTimeout(event.request, 3000, 'default')
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return networkResponse;
        })
        .catch(() => Response.error());
    })
  );
});
