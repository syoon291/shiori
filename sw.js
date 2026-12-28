// Offline support: the app shell is cached on install, then every in-scope
// GET is served network first (fresh code when online), cache when offline or slow.
const VERSION = 11;
const CACHE = "shiori-v" + VERSION;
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

// CacheStorage is shared by every app on the host, even across worker scopes.
function isOldShell(key) {
  const match = /^shiori-v(\d+)$/.exec(key);
  return match && Number(match[1]) < VERSION;
}

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter(isOldShell).map((k) => caches.delete(k))))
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

async function fromCache(request) {
  const hit = await caches.match(request, { cacheName: CACHE, ignoreSearch: true });
  if (hit) return hit;
  if (request.mode === "navigate") {
    const shell = await caches.match("index.html", { cacheName: CACHE });
    if (shell) return shell;
  }
  return Response.error();
}

self.addEventListener("fetch", (e) => {
  // Leave API calls and neighboring apps on the same host alone.
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(
    fetchWithTimeout(e.request, NET_TIMEOUT_MS)
      .then((res) => {
        if (res.status === 200) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {}));
        }
        return res;
      })
      .catch(() => fromCache(e.request))
  );
});
