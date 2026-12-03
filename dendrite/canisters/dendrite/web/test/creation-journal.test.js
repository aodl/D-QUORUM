import test from "node:test";
import assert from "node:assert/strict";
import {createCreationJournal} from "../src/creation-journal.js";

// Records just the IndexedDB events used by the journal. The signed browser
// journey separately exercises actual IndexedDB persistence across a reload.
function indexedDbFixture() {
  const entries = new Map();
  const transactions = [];
  let failOpen = false;
  const database = {
    createObjectStore(name) { assert.equal(name, "receipts"); },
    close() {},
    transaction(name, mode, options) {
      assert.equal(name, "receipts");
      const tx = {mode, options, committed:false, aborted:false};
      transactions.push(tx);
      const read = result => {
        const request = {result};
        queueMicrotask(() => {
          request.onsuccess();
          if (!tx.aborted) {
            tx.committed = true;
            tx.oncomplete();
          }
        });
        return request;
      };
      tx.abort = () => {
        tx.aborted = true;
        tx.onabort();
      };
      tx.objectStore = () => ({
        get: key => read(entries.get(key)),
        getAll: ({lower, upper}) => read([...entries].filter(([key]) => key >= lower && key <= upper).map(([, row]) => row)),
        put: (record, key) => entries.set(key, record),
      });
      return tx;
    },
  };
  return {
    transactions,
    failOpen() { failOpen = true; },
    open(name, version) {
      assert.equal(name, "dendrite-creation-journal");
      assert.equal(version, 1);
      const request = {result:database};
      queueMicrotask(() => {
        if (failOpen) {
          failOpen = false;
          request.error = Error("storage denied");
          request.onerror();
        } else {
          request.onupgradeneeded();
          request.onsuccess();
        }
      });
      return request;
    },
  };
}

test("journal isolates creators and origins and never overwrites newer recovery", async t => {
  const previous = globalThis.IDBKeyRange;
  globalThis.IDBKeyRange = {bound: (lower, upper) => ({lower, upper})};
  t.after(() => { globalThis.IDBKeyRange = previous; });
  const db = indexedDbFixture();
  const bindings = {local:true, origin:"http://app.localhost"};
  const first = createCreationJournal(db, bindings);
  const second = createCreationJournal(db, bindings);
  db.failOpen();
  await assert.rejects(() => first.list("owner"), /storage denied/);
  assert.deepEqual(await first.list("owner"), []);
  assert.equal(await first.save("owner", "creation", "prepared", undefined, false), 1);
  assert.equal(db.transactions.at(-1).options.durability, "strict");
  assert.equal(db.transactions.at(-1).committed, true);
  assert.equal(await second.save("owner", "creation", "reserved", 1, false), 2);
  await assert.rejects(() => first.save("owner", "creation", "old", 1, false), {staleJournal:true});
  assert.equal(db.transactions.at(-1).committed, false);
  assert.equal(await first.save("owner", "creation", "reserved", 1, false), 2);
  assert.deepEqual(await first.list("owner"), [{version:1,id:"creation",revision:2,json:"reserved",recoveryOnly:false}]);
  assert.deepEqual(await first.list("another owner"), []);
  assert.deepEqual(await createCreationJournal(db, {...bindings,local:false}).list("owner"), []);
  assert.deepEqual(await createCreationJournal(db, {...bindings,origin:"http://another.localhost"}).list("owner"), []);
});
