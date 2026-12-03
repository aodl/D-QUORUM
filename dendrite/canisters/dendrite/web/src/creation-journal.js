const storeName = "receipts";

export function createCreationJournal(indexedDB, {local, origin}) {
  let opening;
  const database = () => opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("dendrite-creation-journal", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        opening = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("Close other Dendrite tabs to open saved creations."));
  }).catch(error => { opening = undefined; throw error; });
  const prefix = owner => JSON.stringify([local ? "Local" : "Ic", origin, owner]).slice(0, -1) + ",";
  const key = (owner, id) => prefix(owner) + JSON.stringify(id) + "]";

  async function transact(mode, action) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode, {durability: "strict"});
      let result, failure;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? tx.error ?? Error("The creation journal write did not complete."));
      action(tx.objectStore(storeName), value => { result = value; }, error => {
        failure = error;
        tx.abort();
      });
    });
  }

  return {
    async list(owner) {
      const start = prefix(owner);
      const rows = await transact("readonly", (store, done) => {
        const request = store.getAll(IDBKeyRange.bound(start, start + "\uffff"));
        request.onsuccess = () => done(request.result);
      });
      return rows.filter(row => row.version === 1);
    },
    async save(owner, id, json, expectedRevision, recoveryOnly) {
      return transact("readwrite", (store, done, abort) => {
        const entry = key(owner, id);
        const request = store.get(entry);
        request.onsuccess = () => {
          const previous = request.result;
          if (previous?.version === 1 && previous.json === json && previous.recoveryOnly === recoveryOnly) {
            done(previous.revision);
            return;
          }
          if (previous?.revision !== expectedRevision || (previous && previous.version !== 1)) {
            const error = Error("This creation changed in another tab. Reopen the saved creation to continue.");
            error.staleJournal = true;
            abort(error);
            return;
          }
          const revision = (expectedRevision ?? 0) + 1;
          store.put({version: 1, id, revision, json, recoveryOnly}, entry);
          done(revision);
        };
      });
    },
  };
}
