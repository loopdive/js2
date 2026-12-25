// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Compile a Python program (`frontend/python/`) with the optimizer, the runtime and the backends of JavaScript
 * programs. The module exports the program's functions of numbers. `runPython` starts one as its host.
 */
import { emitBinary } from "../emit/binary.js";
import { prepareNumberFormatRuntimeSupport } from "../frontend/builtins/prepare-number-format.js";
import { RAISED_MARK } from "../frontend/python/lower-statement.js";
import { pythonProgram } from "../frontend/python/program.js";
import { resolveIrPreparationControlsFromEnv } from "../ir/prepared-program/program-middleend.js";
import { prepareTypedIrProgram } from "../ir/prepared-program/program-prepare-ir.js";
import { printedText } from "../shared/contracts/native-output.js";
import { resolveCompileTargetProfile } from "../target-profile.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import { preparedBackendOptions } from "./ir-program-presentation.js";
import { IrProgramDriverInvariantError } from "./ir-program-result.js";
import { widenNonDefaultableTypes } from "./output.js";
import { emitPreparedProgram } from "./prepared-emission.js";
import { lowerPreparedProgram } from "./prepared-lowering.js";
import { preparedPresentationPolicy } from "./prepared-provider-census.js";

export interface PythonCompileOptions {
  readonly backend: "wasmgc" | "linear";
  readonly fileName?: string;
}

/** Throws a `PythonCompileError` for a program the frontend refuses; any other error is a fault of the compiler. */
export function compilePython(source: string, { backend, fileName = "main.py" }: PythonCompileOptions): Uint8Array {
  const input = pythonProgram(source, fileName);
  const policy = preparedPresentationPolicy(backend, "standalone");
  const runtimeSupport = prepareNumberFormatRuntimeSupport(input, policy);
  const prepared = prepareTypedIrProgram(
    {
      ...input,
      allocations: input.allocations.snapshot(),
      ...(runtimeSupport && { runtimeSupport }),
    },
    {
      policy,
      runtimePolicies: [policy],
      controls: resolveIrPreparationControlsFromEnv(),
      ownsFunctions: true,
    },
  );
  if (prepared.kind === "invariant") throw new IrProgramDriverInvariantError(prepared);
  if (prepared.kind === "unsupported") throw new Error(`${fileName}: ${prepared.detail}`);
  const result = emitPreparedProgram(prepared.program, preparedBackendOptions({}, backend, "standalone"));
  if (result.kind === "unsupported") throw new Error(`${fileName}: ${result.failure.detail}`);
  const module = releaseOwnedFunctions(result.emission.module);
  widenNonDefaultableTypes(module);
  const profile = resolveCompileTargetProfile({
    target: backend === "linear" ? "linear" : "standalone",
  });
  return emitBinary(lowerPreparedProgram(module, profile, {}, false, undefined).module);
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
