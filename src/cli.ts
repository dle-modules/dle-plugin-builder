#!/usr/bin/env node
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { build, validate } from "./index.js";

let stage = "ARGS";
let file = "";
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean" },
      version: { type: "boolean" },
      strict: { type: "boolean" },
      config: { type: "string", default: "dle.config.mjs" },
    },
  });
  if (values.help) {
    console.log(
      "dle validate | build [--config dle.config.mjs] [--strict]\ndle --help | --version",
    );
    return 0;
  }
  if (values.version) {
    console.log(
      JSON.parse(
        await readFile(new URL("../package.json", import.meta.url), "utf8"),
      ).version,
    );
    return 0;
  }
  if (
    positionals.length !== 1 ||
    !["validate", "build"].includes(positionals[0]) ||
    !values.config ||
    values.config.startsWith("--")
  )
    throw Error();
  file = path.resolve(values.config);
  stage = "CONFIG_LOAD";
  const config = (await import(pathToFileURL(file).href)).default;
  stage = "RUN";
  const options = { baseDir: path.dirname(file), strict: values.strict };
  const r =
    positionals[0] === "build"
      ? await build(config, options)
      : await validate(config, options);
  for (const d of r.diagnostics) console.error(d.level, d.code, d.message);
  console.log(
    r.ok ? "OK" : "FAIL",
    "files",
    r.fileCount ?? "-",
    "operations",
    r.operationCount ?? "-",
  );
  if ("path" in r && "size" in r && "sha256" in r)
    console.log(r.path, r.size, "bytes", r.sha256);
  return r.ok ? 0 : 1;
}
main().then(
  (code) => (process.exitCode = code),
  (error: NodeJS.ErrnoException) => {
    if (stage === "ARGS")
      console.error("error ARGS Проверьте команду и параметры (dle --help)");
    else if (stage === "CONFIG_LOAD") {
      const code =
        error instanceof SyntaxError ? "CONFIG_SYNTAX" : "CONFIG_LOAD";
      console.error(
        "error",
        code,
        file,
        code === "CONFIG_SYNTAX"
          ? "Исправьте синтаксис конфигурации"
          : "Проверьте файл конфигурации и его импорты",
      );
    } else if (
      error?.syscall &&
      error?.code &&
      /^E[A-Z0-9]+$/.test(error.code)
    ) {
      console.error(
        "error IO",
        error.code,
        error.syscall,
        error.path ?? file,
        "Проверьте путь, права и свободное место",
      );
    } else
      console.error(
        "error INTERNAL",
        file,
        "Не удалось завершить сборку или проверку. Проверьте установку пакета",
      );
    process.exitCode = 2;
  },
);
