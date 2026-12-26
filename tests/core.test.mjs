import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { createHash } from "node:crypto";
import yauzl from "yauzl";
import { build, validate } from "../dist/index.js";
import { checkNames } from "../dist/paths.js";
import { project, xml } from "./helpers.mjs";

async function unpack(r) {
  assert.ok(r.ok, JSON.stringify(r));
  const bytes = await fs.readFile(r.path);
  assert.equal(r.size, bytes.length);
  assert.equal(r.sha256, createHash("sha256").update(bytes).digest("hex"));
  const archive = await yauzl.fromBufferPromise(bytes);
  const entries = [];
  for await (const e of archive.eachEntry()) {
    assert.deepEqual(
      [
        e.lastModFileDate,
        e.lastModFileTime,
        e.compressionMethod,
        e.generalPurposeBitFlag & 2048,
      ],
      [33, 0, 8, 2048],
    );
    entries.push([
      e.fileName,
      await buffer(await archive.openReadStreamPromise(e)),
    ]);
  }
  return entries;
}
test("A01 A02 byte preservation", async (t) => {
  const p = await project(t);
  assert.deepEqual(await unpack(await build({ filename: "new.zip" }, p)), [
    ["мой.xml", Buffer.from(xml)],
  ]);
  const r = await build({ format: "xml" }, p);
  assert.equal(await fs.readFile(r.path, "utf8"), xml);
});
test("A03 invalid project", async (t) => {
  const p = await project(t);
  for (const [text, code] of [
    ["<dleplugin>", "XML"],
    ["<wrong/>", "ROOT"],
    ['<!DOCTYPE dleplugin SYSTEM "file:///missing">' + xml, "DTD"],
    [Buffer.from([255]), "ENCODING"],
    [xml.replace("Фото", " "), "NAME"],
    [xml.replace("</name>", "</name><name/>"), "DUPLICATE"],
    ...[
      "<versioncompare>bad</versioncompare><dleversion>22</dleversion>",
      "<dleversion>22</dleversion>",
      "<icon>../x.png</icon>",
      "<filedelete>2</filedelete>",
      "<upgradeurl>ftp://x</upgradeurl>",
    ].map((x) => [xml.replace("</name>", "</name>" + x), undefined]),
  ]) {
    await p.put("мой.xml", text);
    const r = await build({}, p);
    assert.equal(r.ok, false);
    if (code) assert.equal(r.diagnostics[0].code, code);
  }
  for (const c of ["greater", "less", "==", "&gt;=", "&lt;="]) {
    await p.put(
      "мой.xml",
      xml.replace(
        "</name>",
        "</name><unknown/><icon>icons/a.svg</icon><upgradeurl>https://example.invalid</upgradeurl><dleversion>22</dleversion><versioncompare>" +
          c +
          "</versioncompare>",
      ),
    );
    assert.deepEqual((await validate({}, p)).diagnostics, []);
  }
  await p.put("second.xml", xml);
  for (const c of [
    {},
    { foo: true },
    { output: 3 },
    { format: "xml", files: ["x"] },
    { filename: "wrong.xml" },
    { manifest: "мой.xml", files: ["second.xml"] },
  ]) {
    assert.equal((await build(c, p)).ok, false);
  }
  assert.deepEqual(
    (await fs.readdir(p.baseDir)).map((n) => n.normalize()).sort(),
    ["second.xml", "мой.xml"],
  );
});
test("A04 actions and protected files", async (t) => {
  const p = await project(t);
  const op = (a) =>
    '<operation action="' +
    a +
    '"><enabled>0</enabled><searchcount>0</searchcount><replacecount>0</replacecount>' +
    (["create", "replaceall"].includes(a) ? "" : "<searchcode>x</searchcode>") +
    (a === "replace" ? "<replacecode/>" : "<replacecode>y</replacecode>") +
    "</operation>";
  const wrap = (x) => '<file name="a.php">' + x + "</file>";
  const source = xml.replace(
    "</name>",
    "</name>" +
      wrap(
        ["before", "after", "replace", "replaceall", "create"].map(op).join(""),
      ) +
      wrap(op("after")),
  );
  await p.put("мой.xml", source);
  const r = await build({}, p);
  assert.equal(r.operationCount, 6);
  assert.equal((await unpack(r))[0][1].toString(), source);
  for (const bad of [
    op("other"),
    op("before").replace(">0<", ">2<"),
    op("before").replace("count>0", "count>-1"),
    op("after").replace(
      "</operation>",
      "<dleversion>1</dleversion></operation>",
    ),
    ...["before", "after", "replace", "replaceall", "create"].map((a) =>
      op(a).replace(a === "replace" || a === "before" ? ">x<" : ">y<", "> <"),
    ),
    "",
  ]) {
    await p.put("мой.xml", xml.replace("</name>", "</name>" + wrap(bad)));
    assert.equal((await validate({}, p)).ok, false, bad);
  }
  for (const name of [
    "classes/mysql",
    "classes/plugins.class",
    "data/config",
    "data/dbconfig",
    "data/socialconfig",
    "data/videoconfig",
    "../x",
  ]) {
    await p.put("мой.xml", source.replace("a.php", "engine/" + name + ".php"));
    assert.equal((await validate({}, p)).ok, false);
  }
});
test("A05 order, hidden names and exclusions", async (t) => {
  const p = await project(t);
  const data = Buffer.from([0, 255]);
  for (const name of [
    "x/b.png",
    "x/a.png",
    "x/n.xml",
    "x/.hidden",
    "x/z.png",
    "node_modules/a",
    ".git/a",
    "dist/keep",
    "{THEME}/a",
  ])
    await p.put(name, data);
  const config = {
    files: ["x/?.png", "**/*", "x/a.png", "x/.hidden"],
    exclude: ["**/z.png"],
  };
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await unpack(await build(config, p)), [
      ["мой.xml", Buffer.from(xml)],
      ...["x/a.png", "x/b.png", "x/n.xml", "{THEME}/a", "x/.hidden"].map(
        (n) => [n, data],
      ),
    ]);
  assert.deepEqual(await fs.readFile(p.baseDir + "/dist/keep"), data);
  assert.equal(
    (await validate({ files: ["x/a.png"], exclude: ["x/*"] }, p)).ok,
    false,
  );
});
test("A06 unsafe names and links", async (t) => {
  const p = await project(t),
    outside = await project(t);
  for (const pair of [
    ["A", "a"],
    ["a", "A/b"],
    ["é", "e\u0301"],
    ["CON.txt"],
    ["x."],
    ["a,b"],
    ["a\\b"],
  ])
    assert.throws(() => checkNames(pair));
  await p.put(".htaccess");
  await p.put("a,b");
  await fs.symlink(outside.baseDir, p.baseDir + "/link", "junction");
  for (const files of [
    ".htaccess",
    "a,b",
    "../a",
    "/x",
    "C:/x",
    "link/*",
    "missing",
    "link/мой.xml",
  ])
    assert.equal((await build({ files: [files] }, p)).ok, false, files);
  for (const output of ["link", "link/new", ".", ".."])
    assert.equal((await build({ output }, p)).ok, false);
  assert.deepEqual(
    (await fs.readdir(outside.baseDir)).map((n) => n.normalize()),
    ["мой.xml"],
  );
});
test("A07 transform", async (t) => {
  const p = await project(t);
  let calls = 0;
  const transformManifest = async (text, c) => {
    calls++;
    assert.ok(Object.isFrozen(c.files));
    assert.equal(c.metadata.name, "Фото");
    return text.replace("Фото", "Карта");
  };
  const expected = xml.replace("Фото", "Карта");
  assert.equal(
    (await unpack(await build({ transformManifest }, p)))[0][1].toString(),
    expected,
  );
  assert.equal(
    await fs.readFile(
      (await build({ format: "xml", transformManifest }, p)).path,
      "utf8",
    ),
    expected,
  );
  assert.equal(calls, 2);
  for (const fn of [
    () => 1,
    () => "<",
    () => {
      throw Error("SECRET");
    },
  ]) {
    const r = await build({ transformManifest: fn }, p);
    assert.equal(r.ok, false);
    assert.ok(!JSON.stringify(r).includes("SECRET"));
  }
});
