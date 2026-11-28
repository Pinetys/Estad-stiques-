/**
 * Lightweight Promise-based IndexedDB key-value store for large match libraries & vault snapshots.
 * Avoids the 5-10 MB localStorage quota limit and eliminates synchronous multi-megabyte main-thread blocks on tablets.
 */

const DB_NAME = 'basketstats_pro_db';
const DB_VERSION = 1;
const STORE_NAME = 'kv';

export const IDB_KEYS = {
  GAMES_LIBRARY: 'games_library_v2',
  GAMES_BACKUP_SAFETY: 'games_library_backup_safety_v2',
  VAULT_SNAPSHOTS: 'vault_snapshots_v1',
} as const;

let dbPromise: Promise<IDBDatabase | null> | null = null;
let idbAvailable: boolean | null = null;

export function isIndexedDBSupported(): boolean {
  if (idbAvailable !== null) return idbAvailable;
  try {
    idbAvailable = typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
  } catch {
    idbAvailable = false;
  }
  return idbAvailable;
}

function openDB(): Promise<IDBDatabase | null> {
  if (!isIndexedDBSupported()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        idbAvailable = false;
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      idbAvailable = false;
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

export async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDB();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        resolve(req.result !== undefined ? (req.result as T) : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbSet<T>(key: string, value: T): Promise<boolean> {
  const db = await openDB();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(value, key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function idbDelete(key: string): Promise<boolean> {
  const db = await openDB();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}
