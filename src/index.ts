import path from "node:path";
import { isUtf8 } from "node:buffer";
import { select } from "./files.js";
import { inspect, parse, metadata } from "./manifest.js";
import { publish } from "./output.js";
import { check, Invalid, readSource } from "./paths.js";

export interface Context {
  baseDir: string;
  input: string;
  output: string;
  manifest: string;
  files: readonly string[];
  metadata: Record<
    "name" | "version" | "icon" | "dleversion" | "versioncompare",
    string | undefined
  >;
}
export interface Config {
  input?: string;
  output?: string;
  manifest?: string;
  filename?: string;
  format?: "xml" | "zip";
  files?: readonly string[];
  exclude?: readonly string[];
  transformManifest?: (
    xml: string,
    context: Context,
  ) => string | Promise<string>;
}
export interface Options {
  baseDir?: string;
  strict?: boolean;
}
export interface Diagnostic {
  level: "error" | "warning";
  code: string;
  message: string;
}
export interface Result {
  ok: boolean;
  fileCount: number | null;
  operationCount: number | null;
  diagnostics: Diagnostic[];
}
export type BuildResult = Result &
  ({ ok: true; path: string; size: number; sha256: string } | { ok: false });
function run(
  config: Config,
  options: Options,
  write: true,
): Promise<BuildResult>;
function run(config: Config, options: Options, write: false): Promise<Result>;
async function run(
  config: Config,
  options: Options,
  write: boolean,
): Promise<Result | BuildResult> {
  const diagnostics: Diagnostic[] = [];
  let fileCount: number | null = null,
    operationCount: number | null = null;
  try {
    check(
      options &&
        typeof options === "object" &&
        (options.strict === undefined || typeof options.strict === "boolean") &&
        (options.baseDir === undefined || typeof options.baseDir === "string"),
      "OPTIONS",
      "Проверьте baseDir и strict",
    );
    const baseDir = path.resolve(options.baseDir ?? ".");
    const plan = await select(config, baseDir);
    fileCount = plan.files.length;
    const file = plan.name;
    let bytes: Buffer = await readSource(plan.input, plan.manifest);
    check(isUtf8(bytes), "ENCODING", file + " Сохраните XML в UTF-8");
    const text = bytes.toString();
    let root = parse(text, file);
    if (config.transformManifest) {
      let result;
      try {
        result = await config.transformManifest(text, {
          baseDir,
          input: plan.input,
          output: plan.output,
          manifest: plan.manifest,
          files: plan.files,
          metadata: metadata(root),
        });
      } catch {
        throw new Invalid(
          "TRANSFORM",
          file + " Проверьте функцию transformManifest",
        );
      }
      check(
        typeof result === "string" && Buffer.from(result).toString() === result,
        "TRANSFORM",
        file + " Верните строку UTF-8 из transformManifest",
      );
      bytes = Buffer.from(result);
      root = parse(result, file);
    }
    operationCount = inspect(root, file, fileCount, diagnostics);
    if (!diagnostics.some((d) => d.level === "error" || options.strict)) {
      const output = write ? await publish(plan, bytes) : {};
      return {
        ok: true as const,
        fileCount,
        operationCount,
        diagnostics,
        ...output,
      };
    }
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    diagnostics.push({ level: "error", code: e.code, message: e.message });
  }
  return { ok: false as const, fileCount, operationCount, diagnostics };
}
export function validate(
  config: Config,
  options: Options = {},
): Promise<Result> {
  return run(config, options, false);
}
export function build(
  config: Config,
  options: Options = {},
): Promise<BuildResult> {
  return run(config, options, true);
}
