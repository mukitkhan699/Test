const CACHE_NAME = "zunari-knowledge-hub-v7";

const files = [
  "/",
  "/index.html",
  "/styles.css",
  "/script.js",
  "/app.js",
  "/auth.js",
  "/icon.png",
  "/manifest.json",
  "/images/earth-at-night.webp",
  "/blog.html",
  "/stories.html",
  "/resources.html",
  "/pdf-library.html",
  "/gallery.html",
  "/about.html",
  "/account.html",
  "/authors/md-abdul-mukit-khan.html",
  "/rss.xml",
  "/sitemap.xml",
  "/robots.txt",
  "/pdfs/Preposition%20and%20Texual%20Paragaph.pdf"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(files))
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(name => {
          if (name.startsWith("knowledge-hub-") || name.startsWith("zunari-knowledge-hub-")) {
            if (name !== CACHE_NAME) {
            return caches.delete(name);
            }
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  // Never serve or cache authenticated API responses or account data.
  if (url.pathname.startsWith("/api/")) {
    return fetch(event.request);
  }
  event.respondWith(
    caches.match(event.request)
      .then(response => {
        if (response) {
          return response;
        }
        return fetch(event.request).then(fetchResponse => {
          if (!fetchResponse || fetchResponse.status !== 200 || fetchResponse.type !== 'basic') {
            return fetchResponse;
          }
          const responseToCache = fetchResponse.clone();
          caches.open(CACHE_NAME)
            .then(cache => {
              cache.put(event.request, responseToCache);
            });
          return fetchResponse;
        });
      })
  );
});
