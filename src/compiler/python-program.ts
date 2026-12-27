// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Python program (`frontend/python/`) with the optimizer, the runtime and the backends of JavaScript
 * programs. The module exports the program's functions of numbers. `runPython` starts one as its host.
 */
import { emitBinary } from "../emit/binary.js";
import { RAISED_MARK } from "../frontend/python/exceptions.js";
import type { ObjectLibrary } from "../frontend/python/objects/library.js";
import type { FindModule, SourceFile } from "../frontend/python/staged/program.js";
import { evaluatedProgram } from "../frontend/python/staged/whole-program.js";
import { pythonProgram } from "../frontend/python/program.js";
import { printedText } from "../shared/contracts/native-output.js";
import { joinLibrary } from "./joined-library.js";
import { compileSourceProgram, type SourceBackend } from "./source-program.js";

export interface PythonCompileOptions {
  readonly backend: SourceBackend;
  readonly fileName?: string;
  /** CPython's objects, for values whose types the program does not say (`third_party/cpython/objects.wasm`). */
  readonly objects?: ObjectLibrary;
}

/** Throws a `PythonCompileError` for a program the frontend refuses; any other error is a fault of the compiler. */
export function compilePython(
  source: string,
  { backend, fileName = "main.py", objects: library }: PythonCompileOptions,
): Uint8Array {
  if (library && backend !== "wasmgc") throw new Error("CPython's objects are only supported with the backend wasmgc");
  const { input, objects } = pythonProgram(source, fileName, library);
  if (!objects) return emitBinary(compileSourceProgram(input, fileName, backend));
  const program = compileSourceProgram(input, fileName, backend, 0);
  return emitBinary(
    joinLibrary(program, objects.library.library, objects.stubs, objects.library.selection(objects.names)),
  );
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

export function outcomeOf(exports: PythonRun["exports"], call: () => unknown): PythonOutcome {
  const before = printedText(exports).length;
  const printed = (): string => printedText(exports).slice(before);
  try {
    call();
  } catch (thrown) {
    if (!(thrown instanceof WebAssembly.Exception)) throw thrown;
    const text = printed();
    const end = text.lastIndexOf(RAISED_MARK);
    const start = end - Number(text.slice(end + RAISED_MARK.length));
    return { output: text.slice(0, start), error: text.slice(start, end) };
  }
  return { output: printed(), error: undefined };
}
