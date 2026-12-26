import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
export const xml =
  "<dleplugin>\r\n<!-- Привет --><name>Фото</name><version>1</version><description><![CDATA[{prefix} {news-id}]]></description></dleplugin>";
export async function project(t, content = xml) {
  const baseDir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "dle-")),
  );
  t.after(() => fs.rm(baseDir, { force: true, recursive: true }));
  const put = async (name, data = "a") => {
    const dest = path.join(baseDir, name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, data);
  };
  await put("мой.xml", content);
  return { baseDir, put };
}
export const cli = (args, cwd, zone = "UTC") =>
  spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), ...args],
    { cwd, encoding: "utf8", env: { ...process.env, TZ: zone } },
  );
