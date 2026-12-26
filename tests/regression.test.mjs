import { crc32 } from "node:zlib";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { build, validate } from "../dist/index.js";
import { project, xml, cli } from "./helpers.mjs";
import { verify } from "../dist/output.js";

for (const [field, number, code] of [
  ["filedelete", "1", "FILEDELETE"],
  ["enabled", "1", "ENABLED"],
  ["searchcount", "3", "COUNT"],
  ["replacecount", "4", "COUNT"],
]) {
  test(`DLE numeric field: ${field}`, async (t) => {
    const p = await project(t);
    const manifest = (text) => {
      const element = `<${field}>${text}</${field}>`;
      const fragment =
        field === "filedelete"
          ? element
          : `<file name="a.php"><operation action="create">${element}<replacecode>x</replacecode></operation></file>`;
      return xml.replace("</dleplugin>", fragment + "</dleplugin>");
    };
    for (const prefix of ["&#160;", "&#xFEFF;"]) {
      const invalid = manifest(prefix + number);
      for (const transformed of [false, true]) {
        await p.put("мой.xml", transformed ? xml : invalid);
        const config = transformed ? { transformManifest: () => invalid } : {};
        const results = [
          await validate(config, { ...p, strict: true }),
          await build(config, p),
        ];
        for (const r of results) {
          assert.equal(r.ok, false, invalid);
          assert.deepEqual(
            r.diagnostics.map((d) => [d.level, d.code]),
            [["error", code]],
          );
          assert.ok(r.diagnostics[0].message.includes(field));
        }
      }
    }
    await assert.rejects(fs.access(path.join(p.baseDir, "dist")), {
      code: "ENOENT",
    });
    for (const text of ["0", ` ${number} `, `\t${number}\r\n`]) {
      const source = manifest(text);
      await p.put("мой.xml", source);
      const r = await build({ format: "xml" }, { ...p, strict: true });
      assert.ok(r.ok, JSON.stringify(r));
      assert.equal(await fs.readFile(r.path, "utf8"), source);
    }
  });
}

test("DLE 22.0 paths and version comparisons", async (t) => {
  const p = await project(t);
  const condition =
    "<dleversion>22</dleversion><versioncompare> greater </versioncompare>";
  const op = (name, extra = "") =>
    '<file name="' +
    name +
    '"><operation action="create">' +
    extra +
    "<replacecode>x</replacecode></operation></file>";
  const check = async (extra) =>
    validate(
      { transformManifest: (s) => s.replace("</name>", "</name>" + extra) },
      { ...p, strict: true },
    );
  for (const name of [
    "a.PHP",
    "a.LNG",
    " engine/data/config.php",
    "engine/my file.php",
    "a--b.php",
    "a.b/c.php",
    "a..b.php",
    "модуль.php",
  ]) {
    assert.equal((await check(op(name))).diagnostics[0]?.code, "TARGET", name);
  }
  for (const icon of ["a.PNG", "icons/a b.svg"])
    assert.equal(
      (await check("<icon>" + icon + "</icon>")).diagnostics[0]?.code,
      "ICON",
    );
  assert.equal((await check(condition)).diagnostics[0]?.code, "VERSION");
  assert.ok((await check(op("engine/test.class.php", condition))).ok);
});
test("hidden and nested manifests, public context, NFC paths", async (t) => {
  const p = await project(t);
  await p.put(".backup.xml", xml);
  assert.ok((await validate({}, p)).ok);
  await fs.unlink(path.join(p.baseDir, "мой.xml"));
  assert.equal((await validate({}, p)).diagnostics[0].code, "MANIFEST");
  assert.ok((await validate({ manifest: ".backup.xml" }, p)).ok);
  await p.put("мой/мой.xml".normalize("NFD"), xml);
  await p.put("мой/é.txt".normalize("NFD"), "asset");
  let ctx;
  const r = await build(
    {
      manifest: "мой/мой.xml",
      files: ["мой/é.txt"],
      transformManifest(s, c) {
        ctx = c;
        return s;
      },
    },
    p,
  );
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(Object.keys(ctx).sort(), [
    "baseDir",
    "files",
    "input",
    "manifest",
    "metadata",
    "output",
  ]);
  assert.deepEqual(ctx.files, ["мой/é.txt"]);
  assert.equal(await fs.readFile(ctx.manifest, "utf8"), xml);
  await verify(await fs.readFile(r.path), [
    ["мой.xml", Buffer.from(xml)],
    ["мой/é.txt", Buffer.from("asset")],
  ]);
});
for (const pair of [
  ["X", "x"],
  ["é", "e\u0301"],
  ["X", "x/a"],
]) {
  test("filesystem collision " + pair.join(" / "), async (t) => {
    const p = await project(t);
    await p.put(pair[0]);
    if (
      await fs.stat(path.join(p.baseDir, pair[1].split("/")[0])).then(
        () => true,
        () => false,
      )
    )
      return t.skip("filesystem aliases these names");
    await p.put(pair[1]);
    const r = await build({ files: ["**/*"] }, p);
    assert.ok(r.diagnostics.some((d) => d.code === "COLLISION"));
    await assert.rejects(fs.access(p.baseDir + "/dist"), { code: "ENOENT" });
  });
}
test("recheck paths after asynchronous transform", async (t) => {
  for (const folder of ["assets", "dist"]) {
    const p = await project(t),
      other = await project(t);
    await p.put("assets/file");
    await other.put("file", "outside");
    const result = await build(
      {
        output: "dist/sub",
        files: ["assets/file"],
        async transformManifest(s) {
          if (folder === "assets")
            await fs.rename(p.baseDir + "/assets", p.baseDir + "/saved");
          await fs.symlink(other.baseDir, p.baseDir + "/" + folder, "junction");
          return s;
        },
      },
      p,
    );
    assert.equal(result.ok, false);
    await assert.rejects(fs.access(other.baseDir + "/sub"), { code: "ENOENT" });
  }
});
test("CLI separates invocation, import and syntax errors", async (t) => {
  const p = await project(t);
  for (const [args, code] of [
    [["bad"], "ARGS"],
    [["build"], "CONFIG_LOAD"],
    [["build"], "CONFIG_SYNTAX"],
  ]) {
    if (code === "CONFIG_SYNTAX")
      await p.put("dle.config.mjs", "export default { SECRET = }");
    const r = cli(args, p.baseDir);
    assert.equal(r.status, 2);
    assert.ok(r.stderr.includes(code), r.stderr);
    assert.doesNotMatch(r.stderr, /SECRET/);
  }
});
test("ZIP verification rejects incorrect directory, CRC and payload", async (t) => {
  const p = await project(t);
  await p.put("data", "original");
  const r = await build({ files: ["data"] }, p);
  const bytes = await fs.readFile(r.path);
  const first = ["мой.xml", Buffer.from(xml)];
  const last = ["data", Buffer.from("original")];
  for (const entries of [
    [first],
    [first, last, last],
    [last, first],
    [first, ["other", last[1]]],
    [first, first],
  ]) {
    await assert.rejects(verify(bytes, entries), /mismatch/);
  }
  const directory = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  assert.ok(directory > 0);
  const wrongCrc = Buffer.from(bytes);
  wrongCrc[directory + 16] ^= 1;
  await assert.rejects(verify(wrongCrc, [first, last]), /mismatch/);
  // Match the declared CRC to the expectation while keeping different payload bytes.
  const expected = Buffer.from("modified");
  const changed = Buffer.from(bytes);
  changed.writeUInt32LE(crc32(expected), directory + 16);
  await assert.rejects(
    verify(changed, [first, ["data", expected]]),
    /mismatch/,
  );
});
test("CLI reports filesystem errors without printing arbitrary exception text", async (t) => {
  const p = await project(t);
  await p.put("asset");
  await p.put(
    "dle.config.mjs",
    'export default {files:["asset"],transformManifest:async s=>{const fs=await import("node:fs/promises");await fs.rename("asset","moved");return s}}',
  );
  const r = cli(["build"], p.baseDir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /IO ENOENT .*asset/);
});
