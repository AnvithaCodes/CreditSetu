/* CreditSetu service worker (the PWA). Keeps the app shell and the bundled demo fixtures on the
 * device so the applicant screens open offline, where src/demo/offline.ts answers /api/* from
 * the fixtures. The API itself is never cached: decisions and accounts always come from the
 * server (or, offline, from the labelled demo data). Registered by src/lib/pwa.ts on the web;
 * the Android app ships these files inside the APK and does not need it. */
const VERSION = "creditsetu-v1";
const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/demo/fixtures.json", "/favicon.svg",
  "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // Pages: the network first (a new deploy wins), the cached shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) caches.open(VERSION).then((cache) => cache.put("/index.html", res.clone()));
          return res;
        })
        .catch(() => caches.match("/index.html").then((hit) => hit || caches.match("/"))),
    );
    return;
  }

  // Hashed build assets never change: cache first.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then((hit) => hit || fetch(request).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((cache) => cache.put(request, copy)); }
        return res;
      })),
    );
    return;
  }

  // Fixtures, icons, illustrations, fonts: the cached copy at once, refreshed in the background.
  event.respondWith(
    caches.match(request).then((hit) => {
      const fresh = fetch(request).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((cache) => cache.put(request, copy)); }
        return res;
      }).catch(() => hit);
      return hit || fresh;
    }),
  );
});
