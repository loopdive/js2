// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear] [--out <file.wasm>]`.
 * With `--evaluate` it needs no types and can import `torch`, files beside it (#9550) and the Python packages that
 * `--packages <folder>` holds, such as `.venv/lib/python3.13/site-packages` (#10094).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { moduleFinder } from "../src/compiler/python-files.js";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string", default: "wasmgc" },
    evaluate: { type: "boolean" },
    out: { type: "string" },
    packages: { type: "string", multiple: true, default: [] },
  },
});
const { backend, evaluate, out, packages } = values;
const [file] = positionals;
if (!file || (backend !== "wasmgc" && (backend !== "linear" || evaluate))) {
  console.error(
    "usage: run-python.mts <file.py> [--evaluate [--packages <folder>] | --backend wasmgc|linear] [--out <file.wasm>]",
  );
  process.exit(2);
}

/** Beside the program, or in a folder that `pip install --target` or a virtual environment has the packages in. */
const moduleOf = moduleFinder(
  [dirname(file), ...packages].map((folder) => `${folder}/`),
  (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
  existsSync,
);

try {
  const text = readFileSync(file, "utf8");
  const module = evaluate
    ? compileEvaluatedPython({ name: file, text }, moduleOf)
    : compilePython(text, { backend, fileName: file });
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
