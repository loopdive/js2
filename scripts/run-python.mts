// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear] [--out <file.wasm>]`.
 * With `--evaluate` it needs no types and can import `torch` and files beside it (#9550). `--host-kernels` leaves the
 * heavy calculations to a host such as `examples/python-wasmtime-host/` (#9920): it writes the program and does not run it.
 * Without a file it runs what you type (#10090).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";
import { besides } from "./python-files.mjs";
import { runPrompt } from "./python-prompt.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    backend: { type: "string", default: "wasmgc" },
    evaluate: { type: "boolean" },
    "host-kernels": { type: "boolean" },
    out: { type: "string" },
  },
});
if (process.argv.length === 2) {
  await runPrompt();
  process.exit();
}
const { backend, evaluate, out, "host-kernels": hostKernels } = values;
const [file] = positionals;
const isBackend = backend === "wasmgc" || (backend === "linear" && !evaluate);
if (!file || !isBackend || (hostKernels && !(evaluate && out))) {
  console.error(
    "usage: run-python.mts\n" +
      "       run-python.mts <file.py> [--evaluate | --backend wasmgc|linear] [--out <file.wasm>]\n" +
      "       run-python.mts <file.py> --evaluate --host-kernels --out <file.wasm>",
  );
  process.exit(2);
}

try {
  const text = readFileSync(file, "utf8");
  const module = evaluate
    ? compileEvaluatedPython({ name: file, text }, besides(dirname(file)), { hostKernels })
    : compilePython(text, { backend, fileName: file });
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
