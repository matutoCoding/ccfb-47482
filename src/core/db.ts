// IndexedDB 封装：航线与飞行日志的持久化
import type { FlightLog, Route } from './types';

const DB_NAME = 'thermal-xc-db';
const DB_VERSION = 1;
const STORE_ROUTES = 'routes';
const STORE_LOGS = 'logs';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ROUTES)) {
        db.createObjectStore(STORE_ROUTES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_LOGS)) {
        db.createObjectStore(STORE_LOGS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function idbPut<T>(store: 'routes' | 'logs', value: T): Promise<IDBValidKey> {
  return tx(store, 'readwrite', (s) => s.put(value as unknown as object));
}

export async function idbGet<T>(store: 'routes' | 'logs', key: string): Promise<T | undefined> {
  return tx<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

export async function idbGetAll<T>(store: 'routes' | 'logs'): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export async function idbDelete(store: 'routes' | 'logs', key: string): Promise<undefined> {
  return tx<undefined>(store, 'readwrite', (s) => s.delete(key) as IDBRequest<undefined>);
}

export async function idbClear(store: 'routes' | 'logs'): Promise<undefined> {
  return tx<undefined>(store, 'readwrite', (s) => s.clear() as IDBRequest<undefined>);
}

// ---- 业务级便捷方法 ----
export const routeStore = {
  list: (): Promise<Route[]> => idbGetAll<Route>(STORE_ROUTES),
  save: (r: Route): Promise<IDBValidKey> => idbPut(STORE_ROUTES, r),
  remove: (id: string): Promise<undefined> => idbDelete(STORE_ROUTES, id),
};

export const logStore = {
  list: (): Promise<FlightLog[]> => idbGetAll<Flight>(STORE_LOGS) as Promise<FlightLog[]>,
  save: (l: FlightLog): Promise<IDBValidKey> => idbPut(STORE_LOGS, l),
  remove: (id: string): Promise<undefined> => idbDelete(STORE_LOGS, id),
};

type Flight = FlightLog;

export function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
