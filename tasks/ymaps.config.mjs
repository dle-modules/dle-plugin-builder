import fs from "node:fs";
import assert from "node:assert/strict";
import { SaxesParser } from "saxes";
const read = (file) =>
  fs
    .readFileSync(new URL("./plugin/" + file, import.meta.url), "utf8")
    .replace(/\r\n?/g, "\n");
// Resource selection precedes transformManifest. Read only the two required fields.
const parser = new SaxesParser();
const fields = { icon: "", notice: "" };
const stack = [];
function append(text) {
  const tag = stack[1];
  if (stack.length === 2 && Object.hasOwn(fields, tag)) fields[tag] += text;
}
parser.on("doctype", () => {
  throw new Error("DTD запрещён");
});
parser.on("opentag", (tag) => stack.push(tag.name));
parser.on("closetag", () => stack.pop());
parser.on("text", append);
parser.on("cdata", append);
parser.write(read("ymaps.xml")).close();
const icon = fields.icon.trim();
assert.ok(fields.notice.trim());
export default {
  input: "plugin",
  files: [
    "engine/inc/ymaps.php",
    "engine/modules/ymaps.php",
    "public/ymaps/map.js",
    "public/ymaps/map.css",
    icon,
    ...["model", "feed", "view", "settings"].map(
      (n) => "engine/modules/ymaps/" + n + ".php",
    ),
    "public/ymaps/pin-*.png",
  ],
  transformManifest(text, { metadata: m }) {
    assert.equal(m.icon, icon);
    assert.equal(m.dleversion, "22.0");
    assert.equal(m.versioncompare, "greater");
    const svg = read(icon).trim();
    const symbol = (
      '<symbol stroke="none" viewBox="0 0 48 48">' +
      svg.slice(svg.indexOf(">") + 1).replace(/<\/svg>$/, "") +
      "</symbol>"
    ).replaceAll('fill="#009BB5"', 'fill="currentColor"');
    const parser = new SaxesParser();
    parser.on("opentag", (el) => {
      if (el.name === "path") assert.equal(el.attributes.fill, "currentColor");
    });
    parser.write(symbol).close();
    assert.ok(!symbol.includes("'") && Buffer.byteLength(symbol) <= 16384);
    assert.equal(text.split("{ymaps_icon}").length, 3);
    const result = text
      .replace(/\r\n?/g, "\n")
      .replaceAll("{ymaps_icon}", () => symbol);
    assert.ok(!result.includes("{ymaps_icon}"));
    return result;
  },
};
