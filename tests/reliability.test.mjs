import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build, validate } from "../dist/index.js";
import { project, cli, xml } from "./helpers.mjs";

test("A08 CLI and API", async (t) => {
  const p = await project(t, xml.replace("<version>1</version>", ""));
  const cwd = (await project(t)).baseDir;
  const config = p.baseDir + "/custom.mjs";
  await p.put("custom.mjs", 'export default {format:"xml"}');
  for (const [command, fn] of [
    ["validate", validate],
    ["build", build],
  ]) {
    for (const strict of [true, false]) {
      const result = await fn({ format: "xml" }, { ...p, strict });
      const run = cli(
        [command, "--config", config, ...(strict ? ["--strict"] : [])],
        cwd,
      );
      assert.equal(run.status, strict ? 1 : 0, run.stderr);
      assert.equal(result.ok, !strict);
      assert.match(run.stdout, /files 0 operations 0/);
      assert.deepEqual([result.fileCount, result.operationCount], [0, 0]);
      assert.match(run.stderr, /warning MISSING/);
      assert.equal(result.diagnostics[0].level, "warning");
      if (strict || command === "validate")
        assert.deepEqual(
          (await fs.readdir(p.baseDir)).map((n) => n.normalize()),
          ["custom.mjs", "мой.xml"],
        );
      else assert.ok(run.stdout.includes(result.path));
    }
  }
  await p.put("dle.config.mjs", 'throw Error("SECRET")');
  for (const args of [["build"], ["validate", "--unknown"], ["bad"]]) {
    const r = cli(args, p.baseDir);
    assert.equal(r.status, 2);
    assert.doesNotMatch(r.stderr, /SECRET/);
  }
});
test("A09 reproducible with reordered input, mtime and timezone", async (t) => {
  const results = [];
  for (const zone of ["Pacific/Honolulu", "Asia/Tokyo"]) {
    const p = await project(t);
    await p.put("dle.config.mjs", 'export default {files:["data/*"]}');
    for (const n of results.length ? ["b", "a"] : ["a", "b"]) {
      await p.put("data/" + n, n);
      await fs.utimes(p.baseDir + "/data/" + n, 0, results.length * 12345678);
    }
    const r = cli(["build"], p.baseDir, zone);
    assert.equal(r.status, 0, r.stderr);
    results.push(await fs.readFile(p.baseDir + "/dist/мой.zip"));
  }
  assert.deepEqual(...results);
});
test(
  "A10 transient and persistent Windows locks",
  {
    skip: process.platform !== "win32",
  },
  async (t) => {
    const p = await project(t);
    const target = p.baseDir + "/dist/мой.zip";
    await p.put("dist/мой.zip", "previous");
    const rename = fs.rename;
    for (const [code, failures, attempts] of [
      ["ENOSPC", Infinity, 1],
      ["EPERM", Infinity, 8],
      ["EPERM", 2, 3],
      ["EBUSY", 1, 2],
      ["EACCES", 1, 2],
    ]) {
      const old = await fs.readFile(target);
      const error = Object.assign(new Error(code), { code });
      let calls = 0;
      const mock = t.mock.method(fs, "rename", async (...args) => {
        assert.deepEqual(await fs.readFile(target), old);
        if (++calls <= failures) throw error;
        return rename(...args);
      });
      if (failures === Infinity) {
        await assert.rejects(build({}, p), (e) => e === error);
        assert.deepEqual(await fs.readFile(target), old);
      } else {
        assert.equal((await build({}, p)).ok, true);
        assert.equal((await fs.readFile(target)).toString("ascii", 0, 2), "PK");
      }
      mock.mock.restore();
      assert.equal(calls, attempts);
      assert.deepEqual(await fs.readdir(p.baseDir + "/dist"), ["мой.zip"]);
    }
  },
);

test("A10 write, corruption, rename", async (t) => {
  for (const format of ["xml", "zip"])
    for (const previous of [false, true])
      for (const failure of ["write", "corrupt", "rename"]) {
        const p = await project(t);
        const name = "мой." + format;
        const path = p.baseDir + "/dist/" + name;
        const old = previous
          ? (await build({ format }, p), await fs.readFile(path))
          : null;
        await p.put("мой.xml", xml.replace("Фото", "Иной"));
        const open = fs.open,
          rename = fs.rename;
        const error = new Error("I/O");
        try {
          if (failure === "rename")
            fs.rename = async () => {
              throw error;
            };
          else
            fs.open = async (...args) => {
              const handle = await open(...args);
              const write = handle.writeFile.bind(handle);
              handle.writeFile = async (data) => {
                if (failure === "write") throw error;
                const broken = Buffer.from(data);
                broken[40] ^= 1;
                return write(broken);
              };
              return handle;
            };
          await assert.rejects(
            build({ format }, p),
            failure === "corrupt" ? /mismatch/ : (e) => e === error,
          );
        } finally {
          fs.open = open;
          fs.rename = rename;
        }
        assert.deepEqual(
          (await fs.readdir(p.baseDir + "/dist")).map((n) => n.normalize()),
          previous ? [name] : [],
        );
        if (previous) assert.deepEqual(await fs.readFile(path), old);
      }
});
