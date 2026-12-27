// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear | --typed] [--out <file.wasm>]`.
 * A value without a known type is an object of CPython; `--typed` refuses it.
 * With `--evaluate` it needs no types and can import `torch`, files beside it (#9550) and the Python packages that
 * `--packages <folder>` holds, such as `.venv/lib/python3.13/site-packages` (#10094). `--host-kernels` leaves the heavy
 * calculations to a host such as `examples/python-wasmtime-host/` (#9920): it writes the program and does not run it.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { moduleFinder } from "../src/compiler/python-files.js";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";
import { ObjectLibrary } from "../src/frontend/python/objects/library.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string", default: "wasmgc" },
    evaluate: { type: "boolean" },
    "host-kernels": { type: "boolean" },
    out: { type: "string" },
    packages: { type: "string", multiple: true, default: [] },
    typed: { type: "boolean" },
  },
});
const { backend, evaluate, out, packages, typed, "host-kernels": hostKernels } = values;
const [file] = positionals;
const isBackend = backend === "wasmgc" || (backend === "linear" && !evaluate);
if (!file || !isBackend || (hostKernels && !(evaluate && out))) {
  console.error(
    "usage: run-python.mts <file.py> [--evaluate [--packages <folder>] | --backend wasmgc|linear] [--typed] [--out <file.wasm>]\n" +
      "       run-python.mts <file.py> --evaluate --host-kernels [--packages <folder>] --out <file.wasm>",
  );
  process.exit(2);
}

/** Beside the program, or in a folder that `pip install --target` or a virtual environment has the packages in. */
const moduleOf = moduleFinder(
  [dirname(file), ...packages].map((folder) => `${folder}/`),
  (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
  existsSync,
);

const library = (): ObjectLibrary =>
  new ObjectLibrary(readFileSync(new URL("../third_party/cpython/objects.wasm", import.meta.url)));

try {
  const text = readFileSync(file, "utf8");
  const module = evaluate
    ? compileEvaluatedPython({ name: file, text }, moduleOf, { hostKernels })
    : compilePython(text, { backend, fileName: file, objects: typed || backend === "linear" ? undefined : library() });
  if (out) writeFileSync(out, module);
  if (!hostKernels) {
    const { output, error } = await runPython(module);
    process.stdout.write(output);
    if (error !== undefined) {
      console.error(error);
      process.exitCode = 1;
    }
  }
} catch (error) {
  if (!(error instanceof PythonCompileError)) throw error;
  console.error(`${file}: ${error.message}`);
  process.exitCode = 1;
}
