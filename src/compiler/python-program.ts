// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Python program (`frontend/python/`) with the optimizer, the runtime and the backends of JavaScript
 * programs. The module exports the program's functions of numbers. `runPython` starts one as its host.
 */
import { emitBinary } from "../emit/binary.js";
import { emitWat } from "../emit/wat.js";
import {
  type FindModule,
  type ResidualProgram,
  residualProgram,
  type SourceFile,
} from "../frontend/python/staged/program.js";
import { evaluatedProgram } from "../frontend/python/staged/whole-program.js";
import { pythonProgram } from "../frontend/python/program.js";
import type { CompileOptions, CompileResult } from "../index.js";
import type { WasmModule } from "../ir/types.js";
import { printedText, reportedText } from "../shared/contracts/native-output.js";
import { THROWN_VALUE_EXPORTS } from "../shared/contracts/thrown-value-abi.js";
import { requestedCompileTarget } from "../target-profile.js";
import { failResult } from "./output.js";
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

/** The program is evaluated: what does not depend on its input runs now, and it can use `torch`. */
export function compileEvaluatedPython(main: SourceFile, find: FindModule): Uint8Array {
  return emitBinary(moduleWithKernels(main.name, residualProgram(main, find)));
}

function moduleWithKernels(fileName: string, residual: ResidualProgram): WasmModule {
  const { input, segments, memorySize } = evaluatedProgram(fileName, residual);
  const module = compileSourceProgram(input, fileName, "wasmgc", memorySize);
  return { ...module, dataSegments: [...module.dataSegments, ...segments] };
}

/** What `compile` answers for a program that calls the kernels of a library: these are C and address the memory. */
export function compileWithKernels(
  fileName: string,
  residual: ResidualProgram,
  options: CompileOptions,
): CompileResult {
  const { deferTopLevelInit, emitWat: wantsWat = true } = options;
  const target = requestedCompileTarget(options);
  if (target !== "standalone") {
    const message = `The arrays of a Python library compile for WasmGC only, not for target "${target}"`;
    return failResult([{ message, file: fileName, line: 1, column: 1, severity: "error" }]);
  }
  const module = moduleWithKernels(fileName, residual);
  if (!deferTopLevelInit) startByItself(module);
  // With it the host knows an exception of the program, whose text is in the output.
  if (module.tags.length > 0) module.exports.push({ name: THROWN_VALUE_EXPORTS.tag, desc: { kind: "tag", index: 0 } });
  return {
    ...failResult([]),
    success: true,
    binary: emitBinary(module),
    wat: wantsWat ? emitWat(module) : "",
    hasTopLevelStatements: true,
  };
}

/** Let the engine call what the host would call first. */
function startByItself(module: WasmModule): void {
  const start = module.exports.find(({ name }) => name === "__module_init")!;
  module.startFuncIdx = start.desc.index;
  module.exports = module.exports.filter((each) => each !== start);
}

export interface PythonRun {
  readonly exports: Readonly<Record<string, (...args: number[]) => number>>;
  readonly output: string;
  /** What ended the program, as the last line of Python's own report: `ValueError: the text`. */
  readonly error: string | undefined;
}

/** What a call from the host printed, and the error that ended it. */
export type PythonOutcome = Omit<PythonRun, "exports">;

export async function runPython(module: Uint8Array): Promise<PythonRun> {
  const { instance } = await WebAssembly.instantiate(module as BufferSource, {});
  const exports = instance.exports as PythonRun["exports"];
  return { exports, ...outcomeOf(exports, () => exports.__module_init!()) };
}

export function outcomeOf(exports: PythonRun["exports"], call: () => unknown): PythonOutcome {
  const before = printedText(exports).length;
  const printed = (): string => printedText(exports).slice(before);
  try {
    call();
  } catch (thrown) {
    const report = reportedText(printed());
    // A limit of the frontend ends the program with a trap behind its report.
    if (!report) throw thrown;
    return report;
  }
  return { output: printed(), error: undefined };
}
