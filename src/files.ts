import path from "node:path";
import { readdir, realpath } from "node:fs/promises";
import { Minimatch } from "minimatch";
import {
  check,
  checkNames,
  directory,
  inside,
  key,
  portable,
  checkTarget,
} from "./paths.js";
import type { Config } from "./index.js";

function matcher(pattern: string) {
  check(
    typeof pattern === "string" && portable(pattern, true),
    "PATTERN",
    "Используйте относительный шаблон с / без ..",
  );
  return new Minimatch(pattern.normalize().replace(/[\[\]]/g, "\\$&"), {
    platform: "linux",
    nobrace: true,
    noext: true,
    nonegate: true,
    nocomment: true,
  });
}
const ignored = new Set([".git", ".hg", ".svn", ".bzr", "node_modules"]);
const text = (v: unknown) =>
  typeof v === "string" && !!v.trim() && !v.includes("\0");
const validators: Record<keyof Config, (v: unknown) => boolean> = {
  input: text,
  output: text,
  filename: text,
  manifest: text,
  format: text,
  files: Array.isArray,
  exclude: Array.isArray,
  transformManifest: (v) => typeof v === "function",
};
function resolveConfig(config: Config) {
  check(
    config &&
      typeof config === "object" &&
      [Object.prototype, null].includes(Object.getPrototypeOf(config)),
    "CONFIG",
    "Экспортируйте объект настроек",
  );
  for (const k of Object.getOwnPropertyNames(config)) {
    check(
      Object.hasOwn(validators, k),
      "CONFIG_KEY",
      "Удалите неизвестное поле " + k,
    );
    const field = k as keyof Config;
    check(
      validators[field](config[field]),
      "CONFIG_TYPE",
      "Исправьте тип или пустое значение " + k,
    );
  }
  const {
    input = ".",
    output = "dist",
    format = "zip",
    files = [],
    exclude = [],
    manifest,
  } = config;
  check(
    format === "zip" || (format === "xml" && !files.length),
    "FORMAT",
    "Задайте zip или xml с пустым files",
  );
  const rules = Array.from(files, matcher),
    skip = Array.from(exclude, matcher);
  if (manifest)
    check(
      portable(manifest) && /\.xml$/i.test(manifest),
      "MANIFEST",
      "Задайте относительный путь manifest к XML",
    );
  return {
    input,
    output,
    format,
    manifest: manifest?.normalize(),
    rules,
    skip,
    files,
  };
}
interface Source {
  name: string;
  full: string;
}
async function collectFiles(
  root: string,
  dest: string,
  { manifest, rules, skip }: ReturnType<typeof resolveConfig>,
) {
  const candidates: Source[] = [],
    links: string[] = [];
  async function walk(dir: string, prefix = "") {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + item.name.normalize(),
        full = path.join(dir, item.name);
      if (
        path.relative(dest, full) === "" ||
        ignored.has(key(item.name)) ||
        /^\.dle-.*\.tmp$/i.test(item.name)
      )
        continue;
      if (item.isSymbolicLink()) {
        links.push(name);
        continue;
      }
      if (item.isDirectory()) {
        if (
          manifest?.startsWith(name + "/") ||
          rules.some((r) => r.match(name, true))
        ) {
          const actual = await realpath(full);
          check(inside(root, actual), "PATH", "Уберите ссылку " + name);
          if (actual !== dest) await walk(full, name + "/");
        }
      } else if (item.isFile()) candidates.push({ name, full });
    }
  }
  await walk(root);
  for (const link of links)
    check(
      !(
        manifest === link ||
        manifest?.startsWith(link + "/") ||
        (rules.some((r) => r.match(link, true)) &&
          !skip.some((r) => r.match(link)))
      ),
      "LINK",
      "Уберите символическую ссылку " + link,
    );
  return candidates;
}
function selectManifest(candidates: Source[], manifest?: string) {
  const matches = candidates.filter(({ name: n }) =>
    manifest
      ? n === manifest
      : !n.startsWith(".") && !n.includes("/") && /\.xml$/i.test(n),
  );
  check(
    matches.length === 1,
    "MANIFEST",
    "Не найден единственный XML. Укажите manifest явно",
  );
  return matches[0];
}
function selectResources(
  candidates: Source[],
  xml: Source,
  { rules, skip, files }: ReturnType<typeof resolveConfig>,
) {
  const selected = new Set<Source>();
  candidates.sort((a, b) =>
    Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)),
  );
  for (const [i, rule] of rules.entries()) {
    const found = candidates.filter(
      (n) =>
        n !== xml && rule.match(n.name) && !skip.some((r) => r.match(n.name)),
    );
    check(
      found.length,
      "EMPTY",
      "Нет ресурсов после исключений. Исправьте files[" + i + "] " + files[i],
    );
    for (const source of found) {
      const n = source.name;
      check(
        n.includes("/") || !/\.xml$/i.test(n),
        "ROOT_XML",
        "Исключите второй корневой XML " + n,
      );
      selected.add(source);
    }
  }
  return [...selected];
}
export async function select(config: Config, baseDir: string) {
  const settings = resolveConfig(config);
  const { format } = settings;
  const root = await directory(path.resolve(baseDir, settings.input));
  const output = await directory(path.resolve(baseDir, settings.output), true);
  check(
    !inside(output, root),
    "OUTPUT",
    "Выберите output вне родительских каталогов input",
  );
  const candidates = await collectFiles(root, output, settings);
  const xml = selectManifest(candidates, settings.manifest);
  const name = path.posix.basename(xml.name);
  const filename = config.filename ?? name.slice(0, -4) + "." + format;
  check(
    portable(filename) &&
      !filename.includes("/") &&
      filename.toLowerCase().endsWith("." + format),
    "FILENAME",
    "Укажите filename без каталогов с расширением ." + format,
  );
  const target = path.join(output, filename);
  await checkTarget(target);
  const resources = selectResources(candidates, xml, settings);
  const files = Object.freeze(resources.map((r) => r.name));
  checkNames([name, ...files]);
  for (const source of [xml, ...resources]) {
    const actual = await realpath(source.full);
    check(
      inside(root, actual) && !inside(output, actual),
      "PATH",
      "Исправьте расположение " + source.name,
    );
  }
  return {
    input: root,
    output,
    target,
    manifest: xml.full,
    name,
    files,
    resources,
    format,
  };
}
