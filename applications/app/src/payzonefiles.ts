// What a data-room drop becomes: every file, from every subfolder, with its path inside the drop. Browsers hand a
// dropped folder over as one entry (and a File of 0 bytes when read the plain way), so a folder is walked through
// the entries API; a folder chosen with the picker arrives as files carrying their relative paths.

export interface RoomFile {
  file: File;
  /** Where it sits in what was dropped, e.g. "Archive157129/Checks/2026-10.pdf". */
  path: string;
}

/** System and editor leftovers that are never part of a data room. */
export function isJunk(path: string): boolean {
  const name = path.split("/").pop() ?? path;
  return (
    name.startsWith(".") ||
    name.startsWith("~$") ||
    /^(thumbs\.db|desktop\.ini|icon\r?)$/i.test(name) ||
    path.split("/").some((p) => p === "__MACOSX" || p === ".git")
  );
}

/** Adds files to a list: no junk, no empty files, no file twice (same path and size). */
export function merge(have: RoomFile[], more: RoomFile[]): RoomFile[] {
  const seen = new Set(have.map((f) => `${f.path}|${f.file.size}`));
  const out = [...have];
  for (const f of more) {
    const k = `${f.path}|${f.file.size}`;
    if (seen.has(k) || isJunk(f.path) || f.file.size === 0) continue;
    seen.add(k);
    out.push(f);
  }
  return out;
}

/** Files from a file input (a folder picker gives each its webkitRelativePath). */
export function fromInput(list: FileList | null): RoomFile[] {
  return [...(list ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name }));
}

type Entry = FileSystemEntry;

function readAll(dir: FileSystemDirectoryEntry): Promise<Entry[]> {
  // readEntries hands back a batch at a time (about 100 in Chrome) until it returns an empty one.
  const reader = dir.createReader();
  const all: Entry[] = [];
  return new Promise((resolve, reject) => {
    const next = () =>
      reader.readEntries((batch) => {
        if (!batch.length) return resolve(all);
        all.push(...batch);
        next();
      }, reject);
    next();
  });
}

async function walk(entry: Entry, base: string, out: RoomFile[]): Promise<void> {
  const path = base ? `${base}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, path });
  } else if (entry.isDirectory && !isJunk(path)) {
    for (const child of await readAll(entry as FileSystemDirectoryEntry)) await walk(child, path, out);
  }
}

/** Everything in a drop, walking into folders and their subfolders. */
export async function fromDrop(dt: DataTransfer): Promise<RoomFile[]> {
  const entries = [...dt.items]
    .filter((i) => i.kind === "file")
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is Entry => !!e);
  if (!entries.length) return fromInput(dt.files);
  const out: RoomFile[] = [];
  for (const e of entries) await walk(e, "", out);
  return out;
}
