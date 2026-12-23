import { test } from "node:test";
import assert from "node:assert/strict";
import { handleSavedInput } from "../saved-view.js";
import { autoSync } from "../sync-view.js";

test("autoSync exits early when navigator.onLine is false", async () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let idbOpened = false;
  const origIdb = globalThis.indexedDB;
  globalThis.indexedDB = {
    open() { idbOpened = true; throw new Error("should not open IDB offline"); },
  };
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  try {
    await autoSync(new Date("2026-04-15T12:00:00.000Z"));
    assert.equal(idbOpened, false);
  } finally {
    if (desc) Object.defineProperty(globalThis, "navigator", desc);
    else delete globalThis.navigator;
    if (origIdb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = origIdb;
  }
});

test("handleSavedInput debounces search and ignores stale IDB reads", async () => {
  const origDoc = globalThis.document;
  const origIdb = globalThis.indexedDB;

  const box = { innerHTML: "" };
  globalThis.document = {
    getElementById(id) { return id === "saved-results" ? box : null; },
  };

  let pendingReads = [];
  const sampleTasks = [
    { id: "t_1", title: "Alpha note", notes: "", kind: "idea", status: "inbox", priority: "next", project: "general", createdAt: "2026-04-01T00:00:00.000Z", updatedAt: "2026-04-01T00:00:00.000Z" },
    { id: "t_2", title: "Beta bug", notes: "", kind: "bug", status: "inbox", priority: "now", project: "general", createdAt: "2026-04-02T00:00:00.000Z", updatedAt: "2026-04-02T00:00:00.000Z" },
  ];
  const sampleProjects = [{ id: "general", name: "General" }];

  globalThis.indexedDB = {
    open() {
      const req = {};
      const db = {
        onversionchange: null,
        onclose: null,
        close() {},
        transaction(store) {
          return {
            objectStore() {
              return {
                getAll() {
                  const r = {};
                  pendingReads.push(() => {
                    r.result = store === "tasks" ? sampleTasks : sampleProjects;
                    r.onsuccess?.();
                  });
                  return r;
                },
              };
            },
          };
        },
      };
      queueMicrotask(() => { req.result = db; req.onsuccess?.(); });
      return req;
    },
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    // Rapid typing within 150ms only triggers one IDB read batch.
    await handleSavedInput({ target: { id: "saved-search", value: "a" } });
    await handleSavedInput({ target: { id: "saved-search", value: "al" } });
    await handleSavedInput({ target: { id: "saved-search", value: "alpha" } });
    assert.equal(pendingReads.length, 0, "should not query IDB before debounce delay");

    await sleep(180);
    assert.equal(pendingReads.length, 2, "debounced input runs one tasks+projects read pair");
    const firstBatch = pendingReads.splice(0);

    // User types a newer query before the first IDB read resolves.
    await handleSavedInput({ target: { id: "saved-search", value: "beta" } });
    // Now resolve the stale first read; sequence guard must drop it!
    for (const finish of firstBatch) finish();
    await sleep(20);
    assert.equal(box.innerHTML, "", "stale IDB read must not overwrite results");

    // Let the second debounced read fire and resolve.
    await sleep(170);
    assert.equal(pendingReads.length, 2);
    for (const finish of pendingReads.splice(0)) finish();
    await sleep(20);
    assert.match(box.innerHTML, /Beta bug/);
    assert.ok(!box.innerHTML.includes("Alpha note"));
  } finally {
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    if (origIdb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = origIdb;
  }
});

test("inbox can prioritize urgent notes without changing storage or the queue", async () => {
  const { inboxTasks } = await import("../tasks.js");
  const tasks = [
    { id: "new", status: "inbox", priority: "later", createdAt: "2026-02-04" },
    { id: "old", status: "inbox", priority: "now", createdAt: "2026-02-01" },
    { id: "other", status: "queued", priority: "now", createdAt: "2026-02-05" },
    { id: "urgent", status: "inbox", priority: "now", createdAt: "2026-02-02" },
  ];
  assert.deepEqual(inboxTasks(tasks, "priority").map(t => t.id), ["urgent", "old", "new"]);
  assert.deepEqual(inboxTasks(tasks).map(t => t.id), ["new", "urgent", "old"]);
  assert.equal(tasks[0].id, "new");
});

test("a task exposes priority without relying on a colored dot", async () => {
  const { renderTaskRow } = await import("../task-sheet.js");
  const html = renderTaskRow({id: "a", title: "<title>", priority: "later", kind: "idea"}, []);
  assert.match(html, /class="priority-label pri-later">Later</);
  assert.ok(html.includes("&lt;title&gt;") && !html.includes("<title>"));
});
