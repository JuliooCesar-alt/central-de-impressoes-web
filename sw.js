const cacheName = "etiquetas-l42-v11";
const shell = ["./", "./style.css?v=11", "./app.mjs?v=11", "./content.mjs?v=11", "./zpl.mjs?v=11", "./usb.mjs?v=11",
  "./manifest.webmanifest", "./icon-192.png", "./icon-512.png",
  "./vendor/build/pdf.min.mjs", "./vendor/build/pdf.worker.min.mjs"];

self.addEventListener("install", event => {
  const requests = shell.map(path => new Request(new URL(path, self.registration.scope), { cache: "reload" }));
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith("etiquetas-l42-") && key !== cacheName)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const navigation = request.mode === "navigate";
    const key = navigation ? self.registration.scope : request;
    const saved = await cache.match(key);
    if (saved && request.url.startsWith(new URL("./vendor/", self.registration.scope).href)) return saved;
    try {
      const result = await fetch(request, { cache: "no-cache" });
      if (result.ok) await cache.put(key, result.clone());
      return result;
    } catch (error) {
      if (saved) return saved;
      throw error;
    }
  })());
});
