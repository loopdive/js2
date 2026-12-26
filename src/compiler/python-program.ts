// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Python program (`frontend/python/`) with the optimizer, the runtime and the backends of JavaScript
 * programs. The module exports the program's functions of numbers. `runPython` starts one as its host.
 */
import { emitBinary } from "../emit/binary.js";
import { RAISED_MARK } from "../frontend/python/exception-values.js";
import type { FindModule, SourceFile } from "../frontend/python/staged/program.js";
import { evaluatedProgram } from "../frontend/python/staged/whole-program.js";
import { pythonProgram } from "../frontend/python/program.js";
import { printedText } from "../shared/contracts/native-output.js";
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
  const { input, segments, memorySize } = evaluatedProgram(main, find);
  const module = compileSourceProgram(input, main.name, "wasmgc", memorySize);
  return emitBinary({ ...module, dataSegments: [...module.dataSegments, ...segments] });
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

/** The end of the text that an exception leaves behind. */
const REPORT_END = new RegExp(`${RAISED_MARK}\\d+$`);

export function outcomeOf(exports: PythonRun["exports"], call: () => unknown): PythonOutcome {
  const before = printedText(exports).length;
  const printed = (): string => printedText(exports).slice(before);
  try {
    call();
  } catch (thrown) {
    const text = printed();
    // A limit of the frontend ends the program with a trap behind its report.
    if (!(thrown instanceof WebAssembly.Exception) && !REPORT_END.test(text)) throw thrown;
    const end = text.lastIndexOf(RAISED_MARK);
    const start = end - Number(text.slice(end + RAISED_MARK.length));
    return { output: text.slice(0, start), error: text.slice(start, end) };
  }
  return { output: printed(), error: undefined };
}
