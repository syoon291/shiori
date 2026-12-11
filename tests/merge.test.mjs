import { test } from "node:test";
import assert from "node:assert/strict";
import { TOMBSTONES, tombstoneId, editedMs, withTombstones, mergeStores, diffStores, recordCount } from "../merge.js";
import { KEY_PATHS } from "../db.js";

const at = (h) => `2026-03-01T${String(h).padStart(2, "0")}:00:00.000Z`;

test("mergeStores keeps disjoint records from both sides", () => {
  const local = { tasks: [{ id: "a", title: "Phone note", editedAt: at(1) }], deleted: [] };
  const remote = { tasks: [{ id: "b", title: "Mac task", editedAt: at(2) }], deleted: [] };
  const merged = mergeStores(local, remote, KEY_PATHS);
  assert.deepEqual(merged.tasks.map((t) => t.id).sort(), ["a", "b"]);
});

test("mergeStores picks the newer edit and keeps local on tie", () => {
  const local = {
    tasks: [
      { id: "t1", title: "Old title", editedAt: at(1) },
      { id: "t2", title: "Local tie", editedAt: at(3) },
    ],
    deleted: [],
  };
  const remote = {
    tasks: [
      { id: "t1", title: "Agent updated", updatedAt: at(4) },
      { id: "t2", title: "Remote tie", editedAt: at(3) },
    ],
    deleted: [],
  };
  const merged = mergeStores(local, remote, KEY_PATHS);
  const byId = Object.fromEntries(merged.tasks.map((t) => [t.id, t]));
  assert.equal(byId.t1.title, "Agent updated");
  assert.equal(byId.t2.title, "Local tie");
});

test("editedMs respects the newest of editedAt and updatedAt", () => {
  assert.equal(editedMs({ editedAt: at(1), updatedAt: at(5) }), Date.parse(at(5)));
  assert.equal(editedMs({ editedAt: at(6), updatedAt: at(2) }), Date.parse(at(6)));
  assert.equal(editedMs({ createdAt: at(2) }), Date.parse(at(2)));
  assert.equal(editedMs(null), 0);
});

test("tombstones drop deleted records and allow resurrection on later edit", () => {
  const tomb = { id: tombstoneId("tasks", "t1"), store: "tasks", key: "t1", at: at(3) };
  const local = { tasks: [], [TOMBSTONES]: [tomb] };
  const remoteOld = { tasks: [{ id: "t1", title: "Stale", editedAt: at(2) }], [TOMBSTONES]: [] };
  const m1 = mergeStores(local, remoteOld, KEY_PATHS);
  assert.deepEqual(m1.tasks, []);

  // Re-edited after tombstone time -> survives!
  const remoteNew = { tasks: [{ id: "t1", title: "Restored", editedAt: at(4) }], [TOMBSTONES]: [] };
  const m2 = mergeStores(local, remoteNew, KEY_PATHS);
  assert.equal(m2.tasks.length, 1);
  assert.equal(m2.tasks[0].title, "Restored");
});

test("meta createdAt keeps the earliest timestamp", () => {
  const local = { meta: [{ key: "createdAt", value: at(5), editedAt: at(5) }] };
  const remote = { meta: [{ key: "createdAt", value: at(2), editedAt: at(2) }] };
  const merged = mergeStores(local, remote, KEY_PATHS);
  assert.equal(merged.meta[0].value, at(2));
});

test("diffStores reports adds, edits, and deletes", () => {
  const base = {
    tasks: [
      { id: "a", title: "Keep" },
      { id: "b", title: "Change me" },
      { id: "c", title: "Delete me" },
    ],
  };
  const merged = {
    tasks: [
      { id: "a", title: "Keep" },
      { id: "b", title: "Changed" },
      { id: "d", title: "Added" },
    ],
  };
  const diff = diffStores(base, merged, KEY_PATHS);
  assert.equal(diff.length, 3);
  assert.ok(diff.some((c) => c.key === "b" && c.after.title === "Changed"));
  assert.ok(diff.some((c) => c.key === "c" && c.after === null));
  assert.ok(diff.some((c) => c.key === "d" && c.before === null));
});

test("withTombstones and recordCount behave consistently", () => {
  assert.deepEqual(withTombstones({ tasks: [] })[TOMBSTONES], []);
  assert.equal(recordCount({ tasks: [{ id: "1" }, { id: "2" }], projects: [{ id: "p" }], [TOMBSTONES]: [{ id: "x" }] }), 3);
});
