// Offline-Hülle der Web-App: App-Dateien zuerst aus dem Netz, sonst aus dem Zwischenspeicher.
// Flugdaten und Karten werden nicht gespeichert.
const CACHE = "luftlage-web-282";
const SHELL = [
  "./", "index.html", "style.css", "app.js", "data.js", "overlay.js", "i18n.js", "units.js", "lookup.js", "config.js", "manifest.webmanifest",
  "vendor/maplibre-gl.js", "vendor/maplibre-gl.css", "assets/airlines.tsv", "assets/airports.tsv",
  "icons/icon-192.png", "icons/apple-touch-icon.png", "icons/favicon.png",
];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return r;
      })
      .catch(() => caches.match(e.request).then((m) => m || caches.match("index.html"))),
  );
});
