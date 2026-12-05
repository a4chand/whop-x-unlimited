// A4CHAND V2 SMM Panel — Service Worker v6
// FIX (2026-12-04): v3 was cache-first for EVERYTHING including "/" and
// "/index.html", so browsers kept running a stale panel bundle for days after
// a deploy — Save to Storage worked on the server but Storage showed nothing
// in the stale UI. v4 is network-first for navigations/HTML (always fresh
// shell) and cache-first only for content-hashed /assets/* files (safe: the
// filename changes on every new build).
const CACHE_NAME = "a4chandv2-v6";
const SHELL = [
  "/",
  "/index.html",
  "/manifest.json",
  "/favicon.svg",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/dp.jpg",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((c) => c.addAll(SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  // API — network only, no caching
  if (url.pathname.startsWith("/api/")) return;

  // Navigations + HTML shell: NETWORK FIRST — never serve a stale app shell.
  const isHtml =
    request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html") ||
    url.pathname === "/sw.js" ||
    url.pathname === "/manifest.json";
  if (isHtml) {
    e.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            caches.open(CACHE_NAME).then((c) => c.put(request, res.clone())).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Content-hashed assets: cache-first is safe (bundle filename changes per build (content hash) so old cached bundles are dropped).
  if (url.pathname.startsWith("/assets/")) {
    e.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((res) => {
          if (res.ok) {
            caches.open(CACHE_NAME).then((c) => c.put(request, res.clone())).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Everything else same-origin: stale-while-revalidate.
  e.respondWith(
    caches.match(request).then((cached) => {
      const net = fetch(request).then((res) => {
        if (res.ok) {
          caches.open(CACHE_NAME).then((c) => c.put(request, res.clone())).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || net;
    })
  );
});
