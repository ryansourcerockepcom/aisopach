// Files kept only in this browser: for a company that is not on the server (the demo, or the app without sign-in).
// A company that is saved on the server keeps its files there (server.ts).

const open = () =>
  new Promise<IDBDatabase>((ok, no) => {
    const r = indexedDB.open("aisopach-corestake", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((ok, no) => {
      const r = f(db.transaction("files", mode).objectStore("files"));
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  } finally {
    db.close();
  }
}
export const boxPut = (id: string, b: Blob) => run("readwrite", (s) => s.put(b, id));
export const boxGet = (id: string) => run<Blob | undefined>("readonly", (s) => s.get(id));
export const boxDrop = (id: string) => run("readwrite", (s) => s.delete(id));
