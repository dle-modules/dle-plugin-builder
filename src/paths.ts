import { lstat, realpath, open } from "node:fs/promises";
import path from "node:path";

export class Invalid extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  code: string,
  message: string,
): asserts value {
  if (!value) throw new Invalid(code, message);
}
export const key = (name: string) => name.normalize("NFC").toLowerCase();
export function portable(name: string, pattern = false) {
  return name
    .split("/")
    .every(
      (part) =>
        part &&
        !/[\\:<>"|,\p{Cc}]|[ .]$/u.test(part) &&
        (pattern || !/[*?]/.test(part)) &&
        !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part),
    );
}
export function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  return (
    rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)
  );
}
export async function stat(file: string) {
  try {
    return await lstat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
// Resolve existing parents even when the destination does not exist yet.
export async function directory(
  dir: string,
  allowMissing = false,
): Promise<string> {
  const root = path.parse(dir).root;
  let base = root;
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    const next = path.join(base, part);
    const info = await stat(next);
    if (!info && allowMissing) break;
    check(
      info?.isDirectory(),
      "DIRECTORY",
      "Выберите существующий каталог без ссылок: " + next,
    );
    base = next;
  }
  return path.join(await realpath(base), path.relative(base, dir));
}
export function checkNames(names: string[]) {
  const files = new Set<string>(),
    dirs = new Set<string>();
  for (const name of names) {
    const id = key(name);
    check(
      portable(name) && id !== ".htaccess",
      "PATH",
      "Замените недопустимый путь " + name,
    );
    const parts = id.split("/");
    parts.pop();
    while (parts.length) {
      const d = parts.join("/");
      check(
        !files.has(d),
        "COLLISION",
        "Устраните конфликт файла с каталогом " + name,
      );
      dirs.add(d);
      parts.pop();
    }
    check(
      !files.has(id) && !dirs.has(id),
      "COLLISION",
      "Устраните совпадение имён " + name,
    );
    files.add(id);
  }
}
export async function checkTarget(target: string) {
  const existing = await stat(target);
  check(
    !existing || (existing.isFile() && existing.nlink === 1),
    "TARGET",
    "Выберите обычный выходной файл без ссылок",
  );
}

// The tree may have changed during an asynchronous project transform.
export async function readSource(root: string, full: string) {
  const actual = await realpath(full);
  const before = await lstat(full, { bigint: true });
  check(
    before.isFile() &&
      inside(root, actual) &&
      path.relative(full, actual) === "",
    "PATH",
    "Уберите ссылку или верните обычный файл " + full,
  );
  const handle = await open(full, "r");
  try {
    const after = await handle.stat({ bigint: true });
    check(
      after.isFile() && before.dev === after.dev && before.ino === after.ino,
      "PATH",
      "Файл изменился при открытии. Повторите сборку " + full,
    );
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
