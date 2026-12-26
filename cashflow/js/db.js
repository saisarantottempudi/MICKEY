// Thin IndexedDB wrapper. No app logic: just open, put, getAll, remove, clear, putMany.
// meta: device bookkeeping that is never synced or exported (e.g. eraseGen, see js/store.js).
export const STORES = ['accounts', 'entries', 'rules', 'goals', 'settings', 'outbox', 'meta', 'habits', 'habitLogs', 'spaces', 'boards', 'tasks'];
// 2: + meta. 3: + habits, habitLogs. 4: + spaces, boards, tasks. Upgrades are additive only: missing stores are created and
// nothing that exists is touched, so any older database opens with all of its data.
export const DB_VERSION = 4;

/**
 * Open (and if needed upgrade) the database.
 * onBlocked(): a tab still running older code holds the database open, so the upgrade waits. The open
 *   carries on by itself once that tab closes or reloads; this is only so the app can say so.
 * onVersionChange(): a newer version is opening elsewhere. This connection is closed at once (so it
 *   never blocks that upgrade) and later writes here would fail: the app should ask for a reload.
 */
export function openDb(name = 'cashflow', { onBlocked, onVersionChange } = {}) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' });
    };
    req.onblocked = () => { try { onBlocked?.(); } catch (e) { console.error('onBlocked failed', e); } };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        try { onVersionChange?.(); } catch (e) { console.error('onVersionChange failed', e); }
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

// Run fn(objectStore) inside one transaction; resolve with fn's request result once the tx commits.
function run(db, storeName, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    let result;
    const r = fn(tx.objectStore(storeName));
    if (r) r.onsuccess = () => { result = r.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const put = (db, storeName, obj) => run(db, storeName, 'readwrite', (s) => s.put(obj)).then(() => obj);
export const getAll = (db, storeName) => run(db, storeName, 'readonly', (s) => s.getAll());
export const remove = (db, storeName, id) => run(db, storeName, 'readwrite', (s) => s.delete(id)).then(() => undefined);
export const clear = (db, storeName) => run(db, storeName, 'readwrite', (s) => s.clear()).then(() => undefined);

/** Put many objects in a single transaction (all or nothing). */
export function putMany(db, storeName, objs) {
  return run(db, storeName, 'readwrite', (s) => { for (const o of objs) s.put(o); return null; }).then(() => undefined);
}

/**
 * Run fn({storeName: IDBObjectStore}) inside ONE readwrite transaction over storeNames.
 * Resolves when the transaction completes. If fn throws (e.g. DataCloneError) or any request fails,
 * the transaction is aborted so nothing is written, and the promise rejects.
 */
export function transact(db, storeNames, fn) {
  return new Promise((resolve, reject) => {
    let failure;
    const tx = db.transaction(storeNames, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('TransactionAborted'));
    try {
      const stores = {};
      for (const n of storeNames) stores[n] = tx.objectStore(n);
      fn(stores);
    } catch (e) {
      failure = e;
      try { tx.abort(); } catch { /* already finished */ }
    }
  });
}
