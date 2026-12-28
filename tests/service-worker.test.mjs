import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
const scope = "https://example.test/shiori/";

// Exercise the shipped worker with a synthetic origin, without a browser profile or network.
function worker() {
  const handlers = {}, deleted = [], matches = [], writes = [];
  let active, claimed = false;
  const cache = {
    addAll: async () => {},
    put: async (req) => { writes.push(req.url); }
  };
  const caches = {
    open: async (key) => { active = key; return cache; },
    keys: async () => ["shiori-v1", active, "shiori-v999999", "shiori-v1-preview", "shiori-media", "other-v1"],
    delete: async (key) => { deleted.push(key); return true; },
    match: async (req, opts) => {
      matches.push(opts?.cacheName);
      if (opts?.cacheName !== active) return new Response("foreign");
      if (req === "index.html") return new Response("shell");
      if (req.url.endsWith("app.js")) return new Response("app");
    },
  };
  const self = {
    registration: { scope },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => { claimed = true; } },
  };
  const fetch = async (request) => {
    if (request.url.endsWith("online.js")) return new Response("network");
    throw new Error("offline");
  };
  runInNewContext(script, {
    self, caches, location: new URL(scope), URL, fetch, Response, setTimeout, clearTimeout, AbortController,
    Request: class extends Request { constructor(input, init) { super(new URL(input, scope), init); } },
  });
  async function dispatch(type, request) {
    const pending = [];
    let response;
    handlers[type]({ request, waitUntil: p => pending.push(p), respondWith: p => { response = p; } });
    const result = await response;
    await Promise.all(pending);
    return result;
  }
  return {
    deleted, matches, writes,
    install: () => dispatch("install").then(() => active),
    activate: () => dispatch("activate").then(() => claimed),
    get: (path, mode = "cors", method = "GET") => dispatch("fetch", { url: new URL(path, scope).href, mode, method }),
  };
}

test("activation retires only earlier Shiori shell versions", async () => {
  const w = worker();
  assert.match(await w.install(), /^shiori-v\d+$/);
  assert.equal(await w.activate(), true);
  assert.deepEqual(w.deleted, ["shiori-v1"]);
});

test("offline resources and navigation fallbacks come only from the installed cache", async () => {
  const w = worker();
  const current = await w.install();
  assert.equal(await (await w.get("app.js")).text(), "app");
  assert.equal(await (await w.get("missing", "navigate")).text(), "shell");
  assert.equal((await w.get("missing.js")).type, "error");
  assert.deepEqual(w.matches, [current, current, current, current]);
});

test("network refreshes stay inside the registration scope", async () => {
  const w = worker();
  await w.install();
  assert.equal(await (await w.get("online.js")).text(), "network");
  assert.equal(await w.get("../shiori-extra/online.js"), undefined);
  assert.equal(await w.get("../online.js"), undefined);
  assert.equal(await w.get("https://api.example.test/online.js"), undefined);
  assert.equal(await w.get("online.js", "cors", "POST"), undefined);
  assert.deepEqual(w.writes, [scope + "online.js"]);
});
