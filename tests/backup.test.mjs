import { test } from "node:test";
import assert from "node:assert/strict";
import { APP_ID, SCHEMA, buildBackup, backupFileName, parseBackup, countRecords } from "../backup.js";
import { KEY_PATHS } from "../db.js";

const KNOWN = Object.keys(KEY_PATHS);

test("buildBackup and backupFileName produce the expected shape", () => {
  const now = new Date("2026-04-15T10:30:00.000Z");
  const dump = { tasks: [{ id: "t_1", title: "Sample" }], projects: [{ id: "general", name: "General" }], meta: [], deleted: [] };
  const b = buildBackup(dump, now);
  assert.equal(b.app, APP_ID);
  assert.equal(b.schema, SCHEMA);
  assert.equal(b.exportedAt, now.toISOString());
  assert.deepEqual(b.stores, dump);
  assert.equal(backupFileName(now), "shiori-backup-2026-04-15.json");
});

test("parseBackup accepts a valid backup and rejects malformed ones", () => {
  const valid = JSON.stringify(buildBackup({
    tasks: [{ id: "t_1", title: "Hello" }],
    projects: [{ id: "general", name: "General" }],
    meta: [{ key: "createdAt", value: "2026-04-01T00:00:00.000Z" }],
    deleted: [],
  }));
  const ok = parseBackup(valid, KNOWN, KEY_PATHS);
  assert.equal(ok.ok, true);
  assert.equal(ok.backup.stores.tasks.length, 1);

  assert.equal(parseBackup("not json", KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup("[]", KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: "other", schema: 1, stores: {} }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 0, stores: {} }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: SCHEMA + 1, stores: {} }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: {} }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { mystery: [] } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { tasks: "nope" } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { tasks: [{ title: "missing id" }] } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { tasks: [{ id: "t_1" }] } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { tasks: [{ id: "t_1", title: "   " }] } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { tasks: [{ id: "t_1", title: "ok", notes: 42 }] } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { projects: [{ id: "p_1" }] } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { projects: [{ id: "p_1", name: "" }] } }), KNOWN, KEY_PATHS).ok, false);
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { deleted: [{ id: "tasks:\"t_1\"", store: "tasks" }] } }), KNOWN, KEY_PATHS).ok, false);

  // Empty arrays inside valid store keys remain valid.
  assert.equal(parseBackup(JSON.stringify({ app: APP_ID, schema: 1, stores: { tasks: [], projects: [], meta: [], deleted: [] } }), KNOWN, KEY_PATHS).ok, true);
});

test("countRecords counts each store", () => {
  assert.deepEqual(countRecords({ tasks: [1, 2], projects: [1], deleted: [] }), { tasks: 2, projects: 1, deleted: 0 });
});
