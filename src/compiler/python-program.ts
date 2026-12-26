// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Python program (`frontend/python/`) with the optimizer, the runtime and the backends of JavaScript
 * programs. The module exports the program's functions of numbers. `src/runtime/python-run.ts` starts one as its host.
 */
import { emitBinary } from "../emit/binary.js";
import type { FindModule, SourceFile } from "../frontend/python/staged/program.js";
import type { Accelerator } from "../frontend/python/staged/support.js";
import { evaluatedProgram } from "../frontend/python/staged/whole-program.js";
import { pythonProgram } from "../frontend/python/program.js";
import { connectHosts, openModule } from "../runtime/platform/host-functions.js";
export { outcomeOf, type PythonOutcome, type PythonRun, runPython } from "../runtime/python-run.js";
import { compileSourceProgram, type SourceBackend } from "./source-program.js";

export interface PythonCompileOptions {
  readonly backend: SourceBackend;
  readonly fileName?: string;
}

/** Throws a `PythonCompileError` for a program the frontend refuses; any other error is a fault of the compiler. */
export function compilePython(source: string, { backend, fileName = "main.py" }: PythonCompileOptions): Uint8Array {
  const input = pythonProgram(source, fileName);
  return emitBinary(compileSourceProgram(input, fileName, backend));
}

/**
 * The program is evaluated: what does not depend on its input runs now, and it can use `torch`. With an `accelerator`
 * it finds one at `torch.accelerator`, and if it uses that, it runs on a host with one only.
 */
export function compileEvaluatedPython(main: SourceFile, find: FindModule, accelerator?: Accelerator): Uint8Array {
  const { input, hosts, segments, memorySize } = evaluatedProgram(main, find, accelerator);
  const module = openModule(compileSourceProgram(input, main.name, "wasmgc", memorySize));
  module.dataSegments = [...module.dataSegments, ...segments];
  if (hosts.length) {
    connectHosts(module, hosts);
    module.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  }
  return emitBinary(module);
}
