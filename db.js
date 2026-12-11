// IndexedDB store: one database ("shiori"), one object store per kind of data.
// Future schema changes bump DB_VERSION (and SCHEMA in backup.js) and append
// a step to UPGRADES; existing data is never dropped by an upgrade.
import { TOMBSTONES, tombstoneId, withTombstones } from "./merge.js";
import { DEFAULT_PROJECTS } from "./tasks.js";

export const DB_NAME = "shiori";
export const DB_VERSION = 1;

// The keyPath of each store, so a backup can be checked before it is merged or restored.
export const KEY_PATHS = {
  meta: "key",
  tasks: "id",
  projects: "id",
  [TOMBSTONES]: "id",
};

// UPGRADES[n] moves a database from version n to n+1.
const UPGRADES = [
  (db) => {
    // Key-value settings and small app facts: { key, value }.
    db.createObjectStore("meta", { keyPath: KEY_PATHS.meta });
    // Captured items: { id, title, notes, kind, status, priority, project, createdAt, updatedAt, agentNote }.
    const tasks = db.createObjectStore("tasks", { keyPath: KEY_PATHS.tasks });
    tasks.createIndex("status", "status");
    tasks.createIndex("project", "project");
    // Project buckets: { id, name, updatedAt }.
    db.createObjectStore("projects", { keyPath: KEY_PATHS.projects });
    // Tombstones so sync carries deletions: { id: "<store>:<key as JSON>", store, key, at }.
    db.createObjectStore(TOMBSTONES, { keyPath: KEY_PATHS[TOMBSTONES] });
  },
];

let dbPromise;

export function openDB() {
  if (dbPromise) return dbPromise;
  const p = new Promise((resolve, reject) => {
    if (!("indexedDB" in globalThis)) { reject(new Error("This browser has no IndexedDB.")); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      for (let v = e.oldVersion; v < DB_VERSION; v++) UPGRADES[v](db, req.transaction);
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab opened a newer version: close so its upgrade can run.
      db.onversionchange = () => { db.close(); if (dbPromise === p) dbPromise = undefined; };
      // iOS Safari can close an idle handle in the background; drop it so the next call reopens cleanly.
      db.onclose = () => { if (dbPromise === p) dbPromise = undefined; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("shiori is open in another tab with an older version. Close it and reload."));
  });
  dbPromise = p;
  p.catch(() => { if (dbPromise === p) dbPromise = undefined; });
  return p;
}

const done = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = (e) => reject(tx.error ?? e.target?.error ?? new Error("Transaction failed"));
  tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
});

const result = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export async function storeNames() {
  const db = await openDB();
  return [...db.objectStoreNames];
}

export async function get(store, key) {
  const db = await openDB();
  return result(db.transaction(store).objectStore(store).get(key));
}

export async function getAll(store) {
  const db = await openDB();
  return result(db.transaction(store).objectStore(store).getAll());
}

export async function getByIndex(store, index, value) {
  const db = await openDB();
  return result(db.transaction(store).objectStore(store).index(index).getAll(value));
}

// Every write stamps editedAt (ISO time) on the record: sync's merge keeps the newer edit.
const stamped = (record, at) => ({ ...record, editedAt: at });

export async function put(store, record) {
  const db = await openDB();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(stamped(record, new Date().toISOString()));
  return done(tx);
}

// Several puts in one transaction: all land or none do.
export async function putMany(store, records) {
  if (!records.length) return;
  const db = await openDB();
  const tx = db.transaction(store, "readwrite");
  const os = tx.objectStore(store);
  const at = new Date().toISOString();
  for (const r of records) os.put(stamped(r, at));
  return done(tx);
}

// Delete records and leave a tombstone for each, so a sync removes them from
// shiori-data (and other devices) instead of bringing them back.
export async function delMany(store, keys) {
  if (!keys.length) return;
  const db = await openDB();
  const tx = db.transaction([store, TOMBSTONES], "readwrite");
  const os = tx.objectStore(store);
  const ts = tx.objectStore(TOMBSTONES);
  const at = new Date().toISOString();
  for (const key of keys) {
    os.delete(key);
    ts.put({ id: tombstoneId(store, key), store, key, at });
  }
  return done(tx);
}

export const del = (store, key) => delMany(store, [key]);

// Apply sync's merge result (merge.js diffStores) in one transaction, without
// stamping or tombstoning (the merged records and tombstones carry their own).
// A record that changed on this device since the dump the merge started from
// is left alone: the next sync carries that edit.
export async function applyChanges(changes) {
  if (!changes.length) return { applied: 0, skipped: 0 };
  const db = await openDB();
  const tx = db.transaction([...new Set(changes.map((c) => c.store))], "readwrite");
  const finished = done(tx);
  let applied = 0;
  let skipped = 0;
  for (const c of changes) {
    const os = tx.objectStore(c.store);
    const req = os.get(c.key);
    req.onsuccess = () => {
      if (JSON.stringify(req.result ?? null) !== JSON.stringify(c.before ?? null)) { skipped++; return; }
      if (c.after) os.put(c.after); else os.delete(c.key);
      if (c.store !== TOMBSTONES) applied++;
    };
  }
  await finished;
  return { applied, skipped };
}

export async function getMeta(key, fallback) {
  const row = await get("meta", key);
  return row ? row.value : fallback;
}

export function setMeta(key, value) {
  return put("meta", { key, value });
}

// Seed generic default projects once on a brand-new database.
export async function seedDefaults() {
  if (await getMeta("projectsSeeded", false)) return;
  const existing = await getAll("projects");
  if (!existing.length) {
    const now = new Date().toISOString();
    await putMany("projects", DEFAULT_PROJECTS.map((p) => ({ ...p, updatedAt: now })));
  }
  await setMeta("projectsSeeded", true);
}

// Every record in every store: { storeName: [records] }.
export async function dumpAll() {
  const db = await openDB();
  const names = [...db.objectStoreNames];
  const tx = db.transaction(names);
  const out = {};
  await Promise.all(names.map(async (n) => { out[n] = await result(tx.objectStore(n).getAll()); }));
  return out;
}

// Replace the contents of every store named in `stores` in one transaction.
export async function replaceAll(fileStores) {
  const db = await openDB();
  const stores = withTombstones(fileStores);
  const names = Object.keys(stores);
  const tx = db.transaction(names, "readwrite");
  const finished = done(tx);
  try {
    for (const n of names) {
      const os = tx.objectStore(n);
      os.clear();
      for (const r of stores[n]) os.put(r);
    }
  } catch (e) {
    tx.abort();
    finished.catch(() => {});
    throw e;
  }
  return finished;
}

// ---------- device-only store ----------
// A second, separate database for things that belong to this device and must
// never travel: the sync token and sync state. It is not part of dumpAll() or
// replaceAll(), so it never lands in a backup, an export, a synced file, and a
// restore or import never overwrites it.

export const DEVICE_DB = "shiori-device";
let devicePromise;

function openDevice() {
  if (devicePromise) return devicePromise;
  const p = new Promise((resolve, reject) => {
    if (!("indexedDB" in globalThis)) { reject(new Error("This browser has no IndexedDB.")); return; }
    const req = indexedDB.open(DEVICE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv", { keyPath: "key" });
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); if (devicePromise === p) devicePromise = undefined; };
      // iOS Safari can close an idle handle in the background; drop it so the next call reopens cleanly.
      db.onclose = () => { if (devicePromise === p) devicePromise = undefined; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  devicePromise = p;
  p.catch(() => { if (devicePromise === p) devicePromise = undefined; });
  return p;
}

export async function getDevice(key, fallback) {
  const db = await openDevice();
  const row = await result(db.transaction("kv").objectStore("kv").get(key));
  return row ? row.value : fallback;
}

export async function setDevice(key, value) {
  const db = await openDevice();
  const tx = db.transaction("kv", "readwrite");
  tx.objectStore("kv").put({ key, value });
  return done(tx);
}

export async function delDevice(key) {
  const db = await openDevice();
  const tx = db.transaction("kv", "readwrite");
  tx.objectStore("kv").delete(key);
  return done(tx);
}
