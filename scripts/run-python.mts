// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear | --typed] [--out <file.wasm>]`.
 * A value without a known type is an object of CPython; `--typed` refuses it.
 * With `--evaluate` it needs no types and can import `torch` and files beside it (#9550). `--host-kernels` leaves the
 * heavy calculations to a host such as `examples/python-wasmtime-host/` (#9920). `--native <program>` writes a program for this
 * machine (#9928), which does those with the PyTorch of the interpreter that `--native-torch` names.
 * Without a file it runs what you type (#10090).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";
import { IntegerLibrary, ObjectLibrary } from "../src/frontend/python/objects/library.js";
import type { SourceFile } from "../src/frontend/python/staged/program.js";
import { buildExecutable } from "../src/native/build-executable.js";
import { PYTHON_MAIN } from "../src/native/python-c.js";
import { withTorch } from "./native-torch/library.mjs";
import { besides } from "./python-files.mjs";
import { runPrompt } from "./python-prompt.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string" },
    evaluate: { type: "boolean" },
    "host-kernels": { type: "boolean" },
    native: { type: "string" },
    "native-torch": { type: "string" },
    out: { type: "string" },
    typed: { type: "boolean" },
  },
});
if (process.argv.length === 2) {
  process.exit(await runPrompt());
}
const { evaluate, native, out, typed, "native-torch": torch } = values;
const hostKernels = values["host-kernels"] || torch !== undefined;
const backend = values.backend ?? (native ? "linear" : "wasmgc");
const [file] = positionals;
const isBackend = backend === "linear" || (backend === "wasmgc" && !native);
if (!file || !isBackend || (hostKernels && !(evaluate && (torch ? native : out && !native)))) {
  console.error(
    "usage: run-python.mts\n" +
      "       run-python.mts <file.py> [--evaluate | --typed] [--backend wasmgc|linear] [--out <file.wasm>]\n" +
      "       run-python.mts <file.py> --evaluate --host-kernels --out <file.wasm>\n" +
      "       run-python.mts <file.py> --native <program> [--evaluate [--native-torch <python>]]",
  );
  process.exit(2);
}

function besides(name: string): SourceFile | undefined {
  const path = `${join(dirname(file!), ...name.split("."))}.py`;
  return existsSync(path) ? { name: path, text: readFileSync(path, "utf8") } : undefined;
}

const compiled = (name: string): Uint8Array =>
  readFileSync(new URL(`../third_party/cpython/${name}.wasm`, import.meta.url));
const library = (): ObjectLibrary => new ObjectLibrary(compiled("objects"), new IntegerLibrary(compiled("integers")));

try {
  const text = readFileSync(file, "utf8");
  const module = evaluate
    ? compileEvaluatedPython({ name: file, text }, besides(dirname(file)), { hostKernels, backend })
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
