// CACHE_VERSION hochzählen, wenn sich die App oder der Katalog ändert.
const CACHE_VERSION = "4";
const CACHE = `lernapp-${CACHE_VERSION}`;

const ASSETS = [
  "./index.html",
  "./css/app.css",
  "./js/app.js",
  "./js/catalog.js",
  "./js/progress.js",
  "./js/config.js",
  "./js/sync.js",
  "./js/grader.js",
  "./js/luecken.js",
  "./data/katalog.json",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const url of ASSETS) {
      const response = await fetch(new Request(url, { cache: "reload" }));
      if (!response.ok) throw new Error(`Cache fehlgeschlagen: ${url}`);
      await cache.put(url, response);
    }
    const index = await cache.match("./index.html");
    if (index) await cache.put("./", index.clone());
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.hostname === "pdhdzilewcizrnidstln.supabase.co" || url.hostname.endsWith(".supabase.co")) return;
  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js")) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    try {
      const fresh = await fetch(request);
      if (fresh.ok) cache.put(request, fresh.clone());
      return fresh;
    } catch (error) {
      if (request.mode === "navigate") {
        return (await cache.match("./index.html")) || (await cache.match("./"));
      }
      throw error;
    }
  })());
});
