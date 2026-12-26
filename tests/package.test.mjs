import { parse, stringify } from "yaml";
import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { project } from "./helpers.mjs";
import yauzl from "yauzl";
import { buffer } from "node:stream/consumers";

test("A11 tarball consumer", async (t) => {
  const { baseDir, put } = await project(t);
  const run = (args, cwd = baseDir) =>
    execFileSync(process.execPath, args, { cwd, encoding: "utf8" });
  const pnpm = (args, cwd = baseDir) => {
    const cli = process.env.npm_execpath;
    if (!cli) throw new Error("Run this test with pnpm test");
    return cli.endsWith(".exe")
      ? execFileSync(cli, args, { cwd, encoding: "utf8" })
      : run([cli, ...args], cwd);
  };
  const pack = JSON.parse(
    pnpm(["pack", "--json", "--pack-destination", baseDir], process.cwd()),
  );
  assert.deepEqual(
    pack.files.map((f) => f.path).sort(),
    [
      "LICENSE",
      "README.md",
      "package.json",
      "dist/index.d.ts",
      ...["cli", "files", "index", "manifest", "output", "paths"].map(
        (n) => "dist/" + n + ".js",
      ),
    ].sort(),
  );
  const filename = path.basename(pack.filename);
  const tarball = "file:" + filename;
  const consumer = { name: "consumer", type: "module" };
  if (process.env.DLE_TEST_ONLINE === "1") {
    await put("package.json", JSON.stringify(consumer));
    pnpm(["add", "-D", "./" + filename]);
  } else {
    // Frozen installs populate the store without fetching registry metadata.
    // Reuse the locked runtime graph so A11 can install with no network.
    const lock = parse(await fs.readFile("pnpm-lock.yaml", "utf8"));
    const dependencies = Object.fromEntries(
      Object.entries(lock.importers["."].dependencies).map(([name, dep]) => [
        name,
        dep.version,
      ]),
    );
    const key = pack.name + "@" + tarball;
    const integrity =
      "sha512-" +
      createHash("sha512")
        .update(await fs.readFile(pack.filename))
        .digest("base64");
    lock.packages[key] = {
      resolution: { integrity, tarball },
      version: pack.version,
      hasBin: true,
    };
    lock.snapshots[key] = { dependencies };
    lock.importers["."] = {
      devDependencies: {
        [pack.name]: { specifier: tarball, version: tarball },
      },
    };
    await put(
      "package.json",
      JSON.stringify({
        ...consumer,
        devDependencies: { [pack.name]: tarball },
      }),
    );
    await put("pnpm-lock.yaml", stringify(lock));
    const store = path.dirname(pnpm(["store", "path"], process.cwd()).trim());
    pnpm(["install", "--offline", "--frozen-lockfile", "--store-dir", store]);
  }
  const installed = path.join(baseDir, "node_modules", pack.name);
  assert.equal(
    await fs.readFile(path.join(installed, "LICENSE"), "utf8"),
    await fs.readFile("LICENSE", "utf8"),
  );
  const metadata = JSON.parse(
    await fs.readFile(path.join(installed, "package.json"), "utf8"),
  );
  assert.equal(metadata.license, "MIT");
  assert.equal(metadata.version, pack.version);
  if (process.env.DLE_PACK_DIR)
    await fs.copyFile(
      pack.filename,
      path.join(process.env.DLE_PACK_DIR, filename),
    );
  const dle = (...args) => pnpm(["exec", "dle", ...args]);
  assert.match(dle("--help"), /validate/);
  assert.ok(dle("--version").includes(pack.version));
  await put(
    "check.mts",
    'import {build,validate,type Config} from "dle-plugin-builder"; const config:Config={}; const r=await build(config); if(r.ok) r.sha256.toUpperCase(); await validate(config)',
  );
  run([
    path.resolve("node_modules/typescript/bin/tsc"),
    "--strict",
    "--module",
    "nodenext",
    "--noEmit",
    "check.mts",
  ]);
  run([
    "--input-type=module",
    "-e",
    'import {build,validate} from "dle-plugin-builder"; if(!(await validate({})).ok||!(await build({})).ok)throw Error()',
  ]);
  for (const name of ["xml", "zip", "transform"]) {
    const dir = path.join(baseDir, name);
    await fs.cp("examples/" + name, dir, { recursive: true });
    for (const command of ["validate", "build"])
      assert.match(dle(command, "--config", name + "/dle.config.mjs"), /OK/);
    const original = await fs.readFile(dir + "/photo.xml", "utf8");
    if (name === "xml")
      assert.equal(
        await fs.readFile(dir + "/dist/photo.xml", "utf8"),
        original,
      );
    else {
      const z = await yauzl.openPromise(dir + "/dist/photo.zip");
      const items = [];
      for await (const e of z.eachEntry())
        items.push([
          e.fileName,
          (await buffer(await z.openReadStreamPromise(e))).toString(),
        ]);
      assert.deepEqual(
        items,
        name === "zip"
          ? [
              ["photo.xml", original],
              [
                "assets/photo.css",
                await fs.readFile(dir + "/assets/photo.css", "utf8"),
              ],
            ]
          : [["photo.xml", original.replace("Фото", "Фотографии")]],
      );
    }
  }
});
