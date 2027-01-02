// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Measure the staged compiler on the supplied sources, without interpreter fallback. */
import { moduleFinder } from "../../src/compiler/python-files.js";
import { compileEvaluatedPython, runPython } from "../../src/compiler/python-program.js";
import { PythonCompileError } from "../../packages/frontend-python/src/diagnostics.js";
import { libraryWith } from "../../packages/frontend-python/src/staged/libraries.js";
import type { FindModule } from "../../packages/frontend-python/src/staged/program.js";

type Backend = "wasmgc" | "linear";
const MARK = "__js2_after_import__";

/** All sources remain visible to the loader, even those which failed the standalone parse check. */
export function finderFor(files: ReadonlyMap<string, string>): FindModule {
  const folders = new Set<string>();
  for (const file of files.keys())
    for (const slash of file.matchAll(/\//g)) folders.add(file.slice(0, slash.index + 1));
  return moduleFinder(
    [""],
    (path) => files.get(path),
    (path) => folders.has(path),
  );
}

export function nameOf(file: string): string {
  return file.replace(/(\/__init__)?\.py$/, "").replaceAll("/", ".");
}

async function execute(text: string, find: FindModule, backend: Backend) {
  try {
    const binary = compileEvaluatedPython({ name: "<probe>", text }, find, { backend });
    const { output, error } = await runPython(binary);
    return { compiled: true, output, error };
  } catch (error) {
    if (!(error instanceof PythonCompileError)) throw error;
    return { compiled: false, error: error.message, reason: error.detail, at: error.file };
  }
}

/** A file is credited only if the loader read it, or if the bundled copy matches it exactly. */
export async function tryImport(
  file: string,
  text: string,
  find: FindModule,
  backend: Backend,
  check?: { code: string; expected: string },
) {
  const name = nameOf(file);
  if (!/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(name)) throw new Error("Invalid module name: " + name);
  const bundled = libraryWith(name)?.modules.get(name);
  if (bundled !== undefined && bundled !== text) return { file, status: "shadowed" } as const;
  const missing = new Set<string>();
  const loaded = new Set<string>();
  let selected = false;
  const resolve: FindModule = (module) => {
    const source = find(module);
    if (module === name && source?.name === file && source.text === text) selected = true;
    if (source) loaded.add(source.name);
    else missing.add(module);
    return source;
  };
  const entry = "import " + name + " as m\n";
  const result = await execute(entry + 'print("' + MARK + '")', resolve, backend);
  const details = { file, loaded: [...loaded], missing: [...missing] };
  if (!result.compiled)
    return { ...details, status: "refused", error: result.error, reason: result.reason, at: result.at } as const;
  if (result.error || !result.output?.endsWith(MARK + "\n"))
    return { ...details, status: "failed", error: result.error ?? "import did not return" } as const;
  if (bundled === undefined && !selected) return { ...details, status: "shadowed" } as const;
  const source = bundled === undefined ? "supplied" : "identical bundle";
  if (!check) return { ...details, status: "initialized", source } as const;
  const probe = await execute(entry + check.code, find, backend);
  const matched = !probe.error && probe.output === check.expected;
  return {
    ...details,
    status: "initialized",
    source,
    matched,
    ...(!matched && { expected: check.expected, actual: probe.output, error: probe.error }),
  } as const;
}
