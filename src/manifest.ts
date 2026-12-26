import { SaxesParser } from "saxes";
import { check, Invalid, key, portable } from "./paths.js";
import type { Diagnostic } from "./index.js";

interface Element {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: Element[];
}
export function parse(xml: string, file: string) {
  const parser = new SaxesParser();
  const stack: Element[] = [];
  let root: Element | undefined;
  function append(text: string) {
    if (stack.length) stack.at(-1)!.text += text;
  }
  parser.on("doctype", () => {
    throw new Invalid("DTD", file + " Удалите DTD");
  });
  parser.on("xmldecl", (d) =>
    check(
      !d.encoding || /^utf-?8$/i.test(d.encoding),
      "ENCODING",
      file + " Укажите UTF-8",
    ),
  );
  parser.on("opentag", (t) => {
    const el = { tag: t.name, attrs: t.attributes, text: "", children: [] };
    if (stack.length) stack.at(-1)!.children.push(el);
    else root = el;
    stack.push(el);
  });
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.on("text", append);
  parser.on("cdata", append);
  try {
    parser.write(xml).close();
  } catch (e) {
    if (e instanceof Invalid) throw e;
    throw new Invalid("XML", file + " Исправьте XML в строке " + parser.line);
  }
  check(root?.tag === "dleplugin", "ROOT", file + " Задайте корень dleplugin");
  return root;
}
const children = (e: Element, k: string) =>
  e.children.filter((c) => c.tag === k);
const raw = (e: Element, k: string) =>
  e.children.find((c) => c.tag === k)?.text;
const value = (e: Element, k: string) => raw(e, k)?.trim();
// PHP trim() leaves NBSP and U+FEFF intact. NUL is invalid in XML.
const phpTrimmed = (e: Element, k: string) =>
  raw(e, k)?.replace(/^[ \t\r\n\v]+|[ \t\r\n\v]+$/g, "");

// DLE 22.0 clearfilepath() normalizes each component. Accept only paths
// that normalize_name() would leave unchanged, including extension case.
function stablePath(name: string) {
  const parts = name.split("/");
  const file = parts.pop()!;
  return (
    portable(name) &&
    !name.includes("--") &&
    !file.includes("..") &&
    /^[a-zA-Z0-9_.-]+$/.test(file) &&
    parts.every((p) => /^[a-zA-Z0-9_-]+$/.test(p))
  );
}
export function metadata(e: Element) {
  return {
    name: value(e, "name"),
    version: value(e, "version"),
    dleversion: value(e, "dleversion"),
    versioncompare: value(e, "versioncompare"),
    icon: value(e, "icon"),
  };
}
const fields = [
  "name",
  "description",
  "version",
  "icon",
  "filedelete",
  "upgradeurl",
  "notice",
  "needplugin",
  "dleversion",
  "versioncompare",
  ...["mysql", "php"].flatMap((p) =>
    ["install", "upgrade", "delete", "enable", "disable"].map((k) => p + k),
  ),
];
// DLE 22.0, DLEPlugins::$protected_files
const protectedFiles = [
  "engine/classes/mysql.php",
  "engine/classes/plugins.class.php",
  "engine/data/config.php",
  "engine/data/dbconfig.php",
  "engine/data/socialconfig.php",
  "engine/data/videoconfig.php",
];
export function inspect(
  root: Element,
  file: string,
  resources: number,
  diagnostics: Diagnostic[],
) {
  let at = file,
    count = 0;
  function issue(
    code: string,
    message: string,
    level: Diagnostic["level"] = "error",
  ) {
    diagnostics.push({ level, code, message: at + " " + message });
  }
  function singles(e: Element, keys: string[]) {
    for (const k of keys)
      if (children(e, k).length > 1)
        issue("DUPLICATE", "Оставьте одно поле " + k);
  }
  function checkVersion(e: Element) {
    const v = value(e, "dleversion");
    // Only operation comparisons are trimmed by the installer.
    const c =
      e === root ? raw(e, "versioncompare") : phpTrimmed(e, "versioncompare");
    if (
      (v !== undefined || c !== undefined) &&
      (!v || !c || !["greater", "less", "==", ">=", "<="].includes(c))
    )
      issue(
        "VERSION",
        "Укажите dleversion и versioncompare (greater, less, ==, >=, <=) вместе",
      );
  }
  singles(root, fields);
  checkVersion(root);
  if (!value(root, "name")) issue("NAME", "Заполните name");
  for (const k of ["version", "description"])
    if (!value(root, k)) issue("MISSING", "Заполните " + k, "warning");
  const icon = value(root, "icon"),
    del = phpTrimmed(root, "filedelete"),
    url = value(root, "upgradeurl");
  if (
    icon !== undefined &&
    (!stablePath(icon) || !/\.(gif|jpe?g|bmp|png|webp|avif|svg)$/.test(icon))
  )
    issue(
      "ICON",
      "Укажите в icon путь без преобразований DLE с расширением в нижнем регистре",
    );
  if (del === undefined) {
    if (resources)
      issue("FILEDELETE", "Задайте filedelete для ресурсов", "warning");
  } else if (!/^[01]$/.test(del))
    issue("FILEDELETE", "Задайте filedelete 0 или 1");
  if (url && (!/^https?:\/\//i.test(url) || !URL.canParse(url)))
    issue("URL", "Укажите HTTP(S) URL в upgradeurl");
  for (const [i, target] of children(root, "file").entries()) {
    at = file + " file #" + (i + 1);
    const name = target.attrs.name ?? "";
    if (
      !stablePath(name) ||
      !/\.(php|lng)$/.test(name) ||
      protectedFiles.includes(key(name))
    )
      issue(
        "TARGET",
        "Укажите в file name разрешённый путь без преобразований DLE с расширением .php или .lng",
      );
    const ops = children(target, "operation");
    if (!ops.length) issue("OPERATION", "Добавьте operation");
    for (const op of ops) {
      at = file + " operation #" + ++count;
      singles(op, [
        "enabled",
        "searchcount",
        "replacecount",
        "searchcode",
        "replacecode",
        "dleversion",
        "versioncompare",
      ]);
      checkVersion(op);
      const action = op.attrs.action;
      if (
        !["before", "after", "replace", "replaceall", "create"].includes(action)
      )
        issue("ACTION", "Укажите допустимое действие operation action");
      else {
        if (
          !["create", "replaceall"].includes(action) &&
          !value(op, "searchcode")
        )
          issue("SEARCH", "Заполните searchcode");
        if (action !== "replace" && !value(op, "replacecode"))
          issue("REPLACE", "Заполните replacecode");
      }
      if (!/^[01]$/.test(phpTrimmed(op, "enabled") ?? "1"))
        issue("ENABLED", "Задайте enabled 0 или 1");
      for (const k of ["searchcount", "replacecount"])
        if (!/^\d+$/.test(phpTrimmed(op, k) ?? "0"))
          issue("COUNT", "Задайте неотрицательное целое " + k);
    }
  }
  return count;
}
