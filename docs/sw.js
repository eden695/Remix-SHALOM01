// Service Worker for SHALOM - Full Offline-First PWA & Android WebView Cache
const CACHE_NAME = 'shalom-cache-v15-d4555994';
const CORE_ASSETS_TO_CACHE = [
  "./",
  "./index.html",
  "./manifest.json",
  "./pwa-192x192.png",
  "./pwa-512x512.png",
  "./pwa-maskable-512x512.png",
  "./apple-touch-icon.png",
  "./shalom_logo.jpg",
  "./icon.png",
  "./assets/index-cdmNvLSW.js",
  "./assets/style-DYozM1D7.css"
];
const ASSETS_TO_CACHE = [
  "./",
  "./index.html",
  "./manifest.json",
  "./pwa-192x192.png",
  "./pwa-512x512.png",
  "./pwa-maskable-512x512.png",
  "./apple-touch-icon.png",
  "./shalom_logo.jpg",
  "./icon.png",
  "./assets/index-cdmNvLSW.js",
  "./assets/style-DYozM1D7.css",
  "./assets/outfit-latin-500-normal-DKnIMDSk.woff2",
  "./assets/outfit-latin-600-normal-B7SfZ07L.woff2",
  "./assets/outfit-latin-700-normal-Cu9v6i1X.woff2",
  "./assets/outfit-latin-800-normal-CQna6-G7.woff2",
  "./assets/outfit-latin-ext-500-normal-zeox_O30.woff2",
  "./assets/outfit-latin-ext-600-normal-B85nYjL1.woff2",
  "./assets/outfit-latin-ext-700-normal-CI4iH74K.woff2",
  "./assets/outfit-latin-ext-800-normal-DRv2ic_2.woff2",
  "./assets/playfair-display-latin-400-italic-LeeEXsx5.woff2",
  "./assets/playfair-display-latin-400-normal-CFtfchNt.woff2",
  "./assets/playfair-display-latin-700-normal-CuDiGg7c.woff2",
  "./assets/playfair-display-latin-ext-400-italic-zVOgzDMq.woff2",
  "./assets/playfair-display-latin-ext-400-normal-BxlSGspa.woff2",
  "./assets/playfair-display-latin-ext-700-normal-C58ejOkc.woff2",
  "./assets/plus-jakarta-sans-latin-400-normal-Dhut76fR.woff2",
  "./assets/plus-jakarta-sans-latin-500-normal-Bf-nb4oT.woff2",
  "./assets/plus-jakarta-sans-latin-600-normal-DLTa1BUW.woff2",
  "./assets/plus-jakarta-sans-latin-700-normal-CfpNZvy6.woff2",
  "./assets/plus-jakarta-sans-latin-ext-400-normal-D127hM_v.woff2",
  "./assets/plus-jakarta-sans-latin-ext-500-normal-9VZagAe1.woff2",
  "./assets/plus-jakarta-sans-latin-ext-600-normal-DQgPU_Cg.woff2",
  "./assets/plus-jakarta-sans-latin-ext-700-normal-BajbvANd.woff2",
  "./shalom_logo_512x512.png",
  "./shalom_logo_512x512.jpg"
];

function resolveScopedUrl(assetPath) {
  try {
    return new URL(assetPath, self.registration ? self.registration.scope : self.location.href).href;
  } catch {
    return assetPath;
  }
}

function fetchWithTimeout(requestOrUrl, timeoutMs = 6000, cacheMode = 'default') {
  return new Promise((resolve, reject) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (controller) controller.abort();
      reject(new Error('network-timeout'));
    }, timeoutMs);

    // Always extract string URL so navigate-mode Request objects never throw TypeError with RequestInit
    const targetUrl = typeof requestOrUrl === 'string' ? requestOrUrl : requestOrUrl.url;
    const options = { cache: cacheMode };
    if (controller) {
      options.signal = controller.signal;
    }

    fetch(targetUrl, options)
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

async function toCleanResponse(response) {
  if (!response || !response.redirected) return response;
  try {
    const body = await response.arrayBuffer();
    const headers = new Headers(response.headers);
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return response;
  }
}

async function cacheAssetBatch(cache, urls, batchSize, timeoutMs, cacheMode) {
  const failed = [];
  for (let i = 0; i < urls.length; i += batchSize) {
    const slice = urls.slice(i, i + batchSize);
    await Promise.all(
      slice.map(async (assetPath) => {
        const scopedUrl = resolveScopedUrl(assetPath);
        try {
          const response = await fetchWithTimeout(scopedUrl, timeoutMs, cacheMode);
          if (response && response.ok) {
            const clean = await toCleanResponse(response);
            await cache.put(scopedUrl, clean);
          } else {
            failed.push(assetPath);
          }
        } catch {
          failed.push(assetPath);
        }
      })
    );
  }
  return failed;
}

async function matchOfflineHtml(request) {
  const candidates = [
    request,
    resolveScopedUrl('./index.html'),
    './index.html',
    resolveScopedUrl('./'),
    './',
  ];
  for (const candidate of candidates) {
    const match = await caches.match(candidate, { ignoreSearch: true });
    if (match) return match;
  }
  return Response.error();
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // 1. Precache critical app shell first in small batches with generous mobile timeout + 1 retry
      const failedCore = await cacheAssetBatch(cache, CORE_ASSETS_TO_CACHE, 2, 15000, 'default');
      if (failedCore.length > 0) {
        await cacheAssetBatch(cache, failedCore, 1, 15000, 'reload');
      }
      // 2. Precache remaining fonts & icons in small batches
      const secondary = ASSETS_TO_CACHE.filter((u) => !CORE_ASSETS_TO_CACHE.includes(u));
      if (secondary.length > 0) {
        await cacheAssetBatch(cache, secondary, 4, 10000, 'default');
      }
      await self.skipWaiting();
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames.map((name) => {
            if (name !== CACHE_NAME && name.startsWith('shalom-cache-')) {
              return caches.delete(name);
            }
            return Promise.resolve(false);
          })
        )
      )
      .then(() => self.clients.claim())
  );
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

  // Never intercept API calls, explicit version check queries, or Vite dev internals
  if (
    url.pathname.includes('/api/') ||
    url.searchParams.has('check') ||
    url.pathname.includes('/@vite') ||
    url.pathname.includes('/@react-refresh') ||
    url.pathname.includes('hot-update')
  ) {
    return;
  }

  // Dev mode (/src/ and /node_modules/): Cache-with-fast-network fallback
  if (url.pathname.includes('/src/') || url.pathname.includes('/node_modules/')) {
    event.respondWith(
      fetchWithTimeout(event.request, 2000, 'default')
        .then(async (networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const clean = await toCleanResponse(networkResponse.clone());
            const cache = await caches.open(CACHE_NAME);
            await cache.put(event.request, clean);
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request).then((cached) => cached || Response.error()))
    );
    return;
  }

  // Navigation / HTML: Instant Cache-First (Stale-While-Revalidate) so offline/APK boot takes 0ms
  if (event.request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    event.respondWith(
      (async () => {
        const cachedHtml = await matchOfflineHtml(event.request);
        const networkPromise = fetchWithTimeout(event.request.url, 5000, 'no-store')
          .then(async (networkResponse) => {
            const ct = networkResponse?.headers?.get('content-type') || '';
            if (networkResponse && networkResponse.ok && ct.includes('text/html')) {
              const clean = await toCleanResponse(networkResponse.clone());
              const cache = await caches.open(CACHE_NAME);
              await cache.put(resolveScopedUrl('./index.html'), clean.clone());
              await cache.put(event.request.url, clean);
              return networkResponse;
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cachedHtml && cachedHtml.type !== 'error') {
          event.waitUntil(networkPromise);
          return toCleanResponse(cachedHtml);
        }

        const fresh = await networkPromise;
        if (fresh && fresh.ok) return toCleanResponse(fresh);
        return toCleanResponse(cachedHtml);
      })()
    );
    return;
  }

  // Hashed production assets (JS, CSS, WOFF2/WOFF fonts): CacheFirst for instant offline boot
  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
        if (cachedResponse) return cachedResponse;
        return fetchWithTimeout(event.request, 8000, 'default')
          .then(async (networkResponse) => {
            if (networkResponse && networkResponse.ok) {
              const clean = await toCleanResponse(networkResponse.clone());
              const cache = await caches.open(CACHE_NAME);
              await cache.put(event.request, clean);
            }
            return networkResponse;
          })
          .catch(() => Response.error());
      })
    );
    return;
  }

  // Other local assets (manifest, logos, icons): CacheFirst with silent background revalidation
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        fetchWithTimeout(event.request, 3500, 'default')
          .then(async (networkResponse) => {
            if (networkResponse && networkResponse.ok) {
              const clean = await toCleanResponse(networkResponse);
              const cache = await caches.open(CACHE_NAME);
              await cache.put(event.request, clean);
            }
          })
          .catch(() => {});
        return cachedResponse;
      }
      return fetchWithTimeout(event.request, 5000, 'default')
        .then(async (networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const clean = await toCleanResponse(networkResponse.clone());
            const cache = await caches.open(CACHE_NAME);
            await cache.put(event.request, clean);
          }
          return networkResponse;
        })
        .catch(() => Response.error());
    })
  );
});
