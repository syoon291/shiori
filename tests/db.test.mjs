import { test } from "node:test";
import assert from "node:assert/strict";
import { DB_NAME, DEVICE_DB, openDB, getDevice, setDevice } from "../db.js";

function installFakeIndexedDB() {
  const original = globalThis.indexedDB;
  const opens = [];
  const kv = new Map();

  function makeDb(name) {
    const db = {
      name,
      closed: false,
      onversionchange: null,
      onclose: null,
      close() { this.closed = true; },
      createObjectStore() { return { createIndex() {} }; },
      transaction(storeName) {
        if (this.closed) throw new Error("InvalidStateError: database is closed");
        const tx = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore() {
            return {
              get(key) {
                const req = {};
                queueMicrotask(() => {
                  req.result = kv.has(key) ? { key, value: kv.get(key) } : undefined;
                  req.onsuccess?.();
                  tx.oncomplete?.();
                });
                return req;
              },
              put(row) {
                kv.set(row.key, row.value);
                queueMicrotask(() => tx.oncomplete?.());
              },
            };
          },
        };
        return tx;
      },
    };
    return db;
  }

  globalThis.indexedDB = {
    open(name, version) {
      const req = {};
      const db = makeDb(name);
      opens.push({ name, version, db });
      queueMicrotask(() => {
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    opens,
    restore() {
      if (original === undefined) delete globalThis.indexedDB;
      else globalThis.indexedDB = original;
    },
  };
}

test("openDB recovers after db.onclose and ignores stale onclose after reopen", async () => {
  const fake = installFakeIndexedDB();
  try {
    const db1 = await openDB();
    assert.equal(await openDB(), db1);
    assert.equal(fake.opens.filter((o) => o.name === DB_NAME).length, 1);

    // Simulate iOS Safari closing an idle handle.
    db1.close();
    db1.onclose();

    const db2 = await openDB();
    assert.notEqual(db2, db1);
    assert.equal(fake.opens.filter((o) => o.name === DB_NAME).length, 2);

    // Simulate onversionchange -> immediate reopen -> delayed onclose from db2.
    db2.onversionchange();
    const db3 = await openDB();
    assert.notEqual(db3, db2);
    db2.onclose();
    assert.equal(await openDB(), db3);
    assert.equal(fake.opens.filter((o) => o.name === DB_NAME).length, 3);
  } finally {
    fake.restore();
  }
});

test("device DB recovers after db.onclose instead of throwing InvalidStateError", async () => {
  const fake = installFakeIndexedDB();
  try {
    await setDevice("k1", "v1");
    assert.equal(await getDevice("k1", null), "v1");
    const devOpens = () => fake.opens.filter((o) => o.name === DEVICE_DB);
    assert.equal(devOpens().length, 1);

    const firstHandle = devOpens()[0].db;
    firstHandle.close();
    firstHandle.onclose();

    assert.equal(await getDevice("k1", null), "v1");
    assert.equal(devOpens().length, 2);
  } finally {
    fake.restore();
  }
});
