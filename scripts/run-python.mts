// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear | --typed] [--out <file.wasm>]`.
 * A value without a known type is an object of CPython; `--typed` refuses it.
 * With `--evaluate` it needs no types and can import `torch`, files beside it (#9550) and the Python packages that
 * `--packages <folder>` holds, such as `.venv/lib/python3.13/site-packages` (#10094). `--host-kernels` leaves the heavy
 * calculations to a host such as `examples/python-wasmtime-host/` (#9920). `--native <program>` writes a program for this
 * machine (#9928), which does those with the PyTorch of the interpreter that `--native-torch` names.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { moduleFinder } from "../src/compiler/python-files.js";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";
import { ObjectLibrary } from "../src/frontend/python/objects/library.js";
import { buildExecutable } from "../src/native/build-executable.js";
import { PYTHON_MAIN } from "../src/native/python-c.js";
import { withTorch } from "./native-torch/library.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string" },
    evaluate: { type: "boolean" },
    "host-kernels": { type: "boolean" },
    native: { type: "string" },
    "native-torch": { type: "string" },
    out: { type: "string" },
    packages: { type: "string", multiple: true, default: [] },
    typed: { type: "boolean" },
  },
});
const { evaluate, native, out, packages, typed, "native-torch": torch } = values;
const hostKernels = values["host-kernels"] || torch !== undefined;
const backend = values.backend ?? (native ? "linear" : "wasmgc");
const [file] = positionals;
const isBackend = backend === "linear" || (backend === "wasmgc" && !native);
if (!file || !isBackend || (hostKernels && !(evaluate && (torch ? native : out && !native)))) {
  console.error(
    "usage: run-python.mts <file.py> [--evaluate | --typed] [--backend wasmgc|linear] [--out <file.wasm>]\n" +
      "       run-python.mts <file.py> --evaluate --host-kernels --out <file.wasm>\n" +
      "       run-python.mts <file.py> --native <program> [--evaluate [--native-torch <python>]]\n" +
      "       with --evaluate: [--packages <folder>], any number of times",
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
    ? compileEvaluatedPython({ name: file, text }, moduleOf, { hostKernels, backend })
    : compilePython(text, { backend, fileName: file, objects: typed || backend === "linear" ? undefined : library() });
  if (out) writeFileSync(out, module);
  if (native && torch) withTorch(torch, (linked) => buildExecutable(module, native, { library: linked }, PYTHON_MAIN));
  else if (native) buildExecutable(module, native, {}, PYTHON_MAIN);
  else if (!hostKernels) {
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
