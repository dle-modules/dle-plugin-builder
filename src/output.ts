import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import { crc32 } from "node:zlib";
import yazl from "yazl";
import yauzl from "yauzl";
import type { select } from "./files.js";
import { directory, check, checkTarget, readSource } from "./paths.js";

type Entry = [string, Buffer];
async function zip(entries: Entry[]) {
  const writer = new yazl.ZipFile();
  const options = {
    mtime: new Date(1980, 0, 1),
    forceDosTimestamp: true,
    compressionLevel: 9,
    mode: 0o100644,
  };
  for (const [name, data] of entries) writer.addBuffer(data, name, options);
  writer.on("error", (e) => writer.outputStream.emit("error", e));
  writer.end();
  return buffer(writer.outputStream);
}
export async function verify(bytes: Buffer, entries: Entry[]) {
  const reader = await yauzl.fromBufferPromise(bytes, {
    strictFileNames: true,
  });
  let i = 0;
  try {
    for await (const entry of reader.eachEntry()) {
      const expected = entries[i++];
      if (
        !expected ||
        expected[0] !== entry.fileName ||
        entry.crc32 !== crc32(expected[1]) ||
        !(await buffer(await reader.openReadStreamPromise(entry))).equals(
          expected[1],
        )
      )
        throw Error("ZIP entry mismatch");
    }
    if (i !== entries.length) throw Error("ZIP count mismatch");
  } finally {
    reader.close();
  }
}
export async function publish(
  plan: Awaited<ReturnType<typeof select>>,
  xml: Buffer,
) {
  const { input, output, target, format } = plan;
  const entries: Entry[] = [[plan.name, xml]];
  for (const { name, full } of plan.resources)
    entries.push([name, await readSource(input, full)]);
  const bytes = format === "zip" ? await zip(entries) : xml;
  check(
    (await directory(output, true)) === output,
    "OUTPUT",
    "Проверьте путь output",
  );
  await fs.mkdir(output, { recursive: true });
  check(
    (await directory(output)) === output,
    "OUTPUT",
    "Уберите перенаправление output",
  );
  const temp = path.join(output, ".dle-" + randomUUID() + ".tmp");
  const handle = await fs.open(temp, "wx");
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    const saved = await readSource(output, temp);
    if (!saved.equals(bytes)) throw Error("Output mismatch");
    if (format === "zip") await verify(saved, entries);
    const sha256 = createHash("sha256").update(saved).digest("hex");
    check(
      (await directory(output)) === output,
      "OUTPUT",
      "Проверьте путь output",
    );
    await checkTarget(target);
    await fs.rename(temp, target);
    return { path: target, size: saved.length, sha256 };
  } catch (e) {
    // Never follow a redirected output directory during cleanup.
    if ((await directory(output).catch(() => null)) === output)
      await fs.rm(temp, { force: true });
    throw e;
  }
}
