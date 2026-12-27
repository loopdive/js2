// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear | --typed] [--out <file.wasm>]`.
 * A value without a known type is an object of CPython; `--typed` refuses it.
 * With `--evaluate` it needs no types and can import `torch` and files beside it (#9550).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";
import { ObjectLibrary } from "../src/frontend/python/objects/library.js";
import type { SourceFile } from "../src/frontend/python/staged/program.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string", default: "wasmgc" },
    evaluate: { type: "boolean" },
    out: { type: "string" },
    typed: { type: "boolean" },
  },
});
const { backend, evaluate, out, typed } = values;
const [file] = positionals;
if (!file || (backend !== "wasmgc" && (backend !== "linear" || evaluate))) {
  console.error("usage: run-python.mts <file.py> [--evaluate | --backend wasmgc|linear] [--typed] [--out <file.wasm>]");
  process.exit(2);
}

function besides(name: string): SourceFile | undefined {
  const path = `${join(dirname(file!), ...name.split("."))}.py`;
  return existsSync(path) ? { name: path, text: readFileSync(path, "utf8") } : undefined;
}

const library = (): ObjectLibrary =>
  new ObjectLibrary(readFileSync(new URL("../third_party/cpython/objects.wasm", import.meta.url)));

try {
  const text = readFileSync(file, "utf8");
  const module = evaluate
    ? compileEvaluatedPython({ name: file, text }, besides)
    : compilePython(text, { backend, fileName: file, objects: typed || backend === "linear" ? undefined : library() });
  if (out) writeFileSync(out, module);
  const { output, error } = await runPython(module);
  process.stdout.write(output);
  if (error !== undefined) {
    console.error(error);
    process.exitCode = 1;
  }
} catch (error) {
  if (!(error instanceof PythonCompileError)) throw error;
  console.error(`${file}: ${error.message}`);
  process.exitCode = 1;
}
