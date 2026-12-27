// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The compiler options that a project on disk states in its `tsconfig.json`. */
import { findConfigFile, parseJsonConfigFileContent, readConfigFile, sys } from "../type-checker.js";
import { ts } from "../ts-api.js";

/**
 * #4452 — emit-shaping options dropped from a project's `compilerOptions`
 * before they reach `ts.createProgram`. `analyzeFiles` builds a TYPE-ONLY
 * program (`noEmit: true`, `program.emit()` is never called), so every one of
 * these is inert at best; `composite` / `incremental` / `tsBuildInfoFile` are
 * worse than inert because TypeScript raises config-level complaints about
 * them under `noEmit` and can touch the filesystem for a build it will never
 * run. Dropping them keeps a real project's tsconfig usable as-is.
 */
const EMIT_ONLY_COMPILER_OPTIONS = [
  "outDir",
  "outFile",
  "declaration",
  "declarationDir",
  "declarationMap",
  "emitDeclarationOnly",
  "sourceMap",
  "inlineSourceMap",
  "inlineSources",
  "composite",
  "incremental",
  "tsBuildInfoFile",
] as const;

/**
 * #4452 — resolve the project `compilerOptions` for `analyzeFiles`.
 *
 * Returns `undefined` when the legacy hardcoded options should be used: the
 * caller passed `tsconfig: false`, there is no filesystem host (browser
 * bundle), or no `tsconfig.json` is reachable from the entry file. An
 * EXPLICIT `tsconfig` path that cannot be read throws instead of falling back
 * — the caller named it, so a typo must not silently degrade to a different
 * option set.
 */
export function resolveProjectCompilerOptions(
  resolvedEntry: string,
  tsconfigOption: string | false | undefined,
  pathMod: typeof import("node:path"),
): ts.CompilerOptions | undefined {
  if (tsconfigOption === false) return undefined;
  if (!sys) return undefined; // no disk host — legacy options

  let configPath: string | undefined;
  if (typeof tsconfigOption === "string") {
    configPath = pathMod.resolve(tsconfigOption);
    if (!sys.fileExists(configPath)) {
      throw new Error(`tsconfig not found: ${configPath}`);
    }
  } else {
    configPath = findConfigFile(pathMod.dirname(resolvedEntry), (f) => sys.fileExists(f), "tsconfig.json");
    if (!configPath) return undefined;
  }

  const read = readConfigFile(configPath, (f) => sys.readFile(f));
  if (read.error || !read.config) {
    if (typeof tsconfigOption === "string") {
      const detail = read.error ? ts.flattenDiagnosticMessageText(read.error.messageText, " ") : "empty config";
      throw new Error(`tsconfig could not be read: ${configPath} — ${detail}`);
    }
    // A broken config found by SEARCH is not the caller's stated intent; fall
    // back rather than refusing to compile a file that merely lives near it.
    return undefined;
  }

  // `parseJsonConfigFileContent` resolves `extends`, path-valued options
  // (`rootDir`, `paths`, `typeRoots`, …) against the config's directory and
  // maps the string enums onto their `ts.*Kind` values. We take only
  // `.options`; the program's roots stay entry-anchored, so `include` /
  // `exclude` / `files` are deliberately ignored.
  const parsed = parseJsonConfigFileContent(read.config, sys, pathMod.dirname(configPath), undefined, configPath);
  const options: ts.CompilerOptions = { ...parsed.options };
  for (const key of EMIT_ONLY_COMPILER_OPTIONS) delete options[key];
  return options;
}
