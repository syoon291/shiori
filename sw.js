// Offline support: the app shell is cached on install, then every same-origin
// GET is served network first (fresh code when online), cache when offline or slow.
const CACHE = "shiori-v10";
const NET_TIMEOUT_MS = 2500;
const SHELL = ["./", "index.html", "styles.css", "app.js", "db.js", "tasks.js", "merge.js", "backup.js", "sync.js", "ui.js", "contrast.js", "task-sheet.js", "inbox-view.js", "queue-view.js", "saved-view.js", "sync-view.js", "news.js", "news-view.js", "manifest.webmanifest", "icons/icon.svg", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (e) => {
  // cache: "reload" bypasses the browser HTTP cache so a new SW always precaches fresh files.
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request, ms) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  // no-cache: revalidate with the server, so Pages' max-age never serves stale code.
  return fetch(request, { cache: "no-cache", signal: ctrl?.signal })
    .finally(() => { if (timer !== null) clearTimeout(timer); });
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Only this site's files: GitHub API calls (sync) always go straight to the network.
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetchWithTimeout(e.request, NET_TIMEOUT_MS)
      .then((res) => {
        if (res.status === 200) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {}));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || (e.request.mode === "navigate" ? caches.match("index.html") : Response.error())))
  );
});
