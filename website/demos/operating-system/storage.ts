// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) What the browser keeps between two visits. Where it keeps nothing, as in some private windows, all is new. */
export type Shelf = "disk" | "builds";

const done = <Value>(request: IDBRequest<Value>): Promise<Value> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

let opened: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  return (opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("js2-operating-system", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("disk" satisfies Shelf);
      request.result.createObjectStore("builds" satisfies Shelf);
    };
    done(request).then(resolve, reject);
  }));
}

async function on(shelf: Shelf, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await database()).transaction(shelf, mode).objectStore(shelf);
}

export const kept = async (shelf: Shelf, key: string): Promise<unknown> =>
  on(shelf, "readonly")
    .then((store) => done(store.get(key)))
    .catch(() => undefined);

export const keep = async (shelf: Shelf, key: string, value: unknown): Promise<void> =>
  on(shelf, "readwrite")
    .then((store) => done(store.put(value, key)))
    .then(
      () => {},
      () => {},
    );

export const forget = async (shelf: Shelf, key: string): Promise<void> =>
  on(shelf, "readwrite")
    .then((store) => done(store.delete(key)))
    .catch(() => {});

/** Forgets what is on the shelf, but for the keys that start with `prefix`. */
export async function clear(shelf: Shelf, prefix?: string): Promise<void> {
  try {
    const store = await on(shelf, "readwrite");
    for (const key of await done(store.getAllKeys()))
      if (prefix === undefined || !String(key).startsWith(prefix)) store.delete(key);
  } catch {
    // Nothing was kept.
  }
}
