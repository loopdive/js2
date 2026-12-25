// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9491) Compile a Python file and run it: `pnpm run python <file.py> [--backend linear] [--out <file.wasm>]`. */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { PythonCompileError } from "../src/frontend/python/diagnostics.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { backend: { type: "string", default: "wasmgc" }, out: { type: "string" } },
});
const { backend, out } = values;
const [file] = positionals;
if (!file || (backend !== "wasmgc" && backend !== "linear")) {
  console.error("usage: run-python.mts <file.py> [--backend wasmgc|linear] [--out <file.wasm>]");
  process.exit(2);
}
try {
  const module = compilePython(readFileSync(file, "utf8"), { backend, fileName: file });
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
