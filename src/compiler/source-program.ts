// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Prepares and emits the program of a source that is not TypeScript, as the compiler does with JavaScript programs. */
import { unpacked } from "../emit/finished-module.js";
import { prepareNumberFormatRuntimeSupport } from "../frontend/builtins/prepare-number-format.js";
import type { ProgramInput } from "../frontend/program-input.js";
import { resolveIrPreparationControlsFromEnv } from "../ir/prepared-program/program-middleend.js";
import { prepareTypedIrProgram } from "../ir/prepared-program/program-prepare-ir.js";
import type { WasmModule } from "../ir/types.js";
import { pagesOf } from "../backend/linear/memory-image.js";
import { resolveCompileTargetProfile } from "../target-profile.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import { preparedBackendOptions } from "./ir-program-presentation.js";
import { IrProgramDriverInvariantError } from "./ir-program-result.js";
import { widenNonDefaultableTypes } from "./output.js";
import { emitPreparedProgram } from "./prepared-emission.js";
import { lowerPreparedProgram } from "./prepared-lowering.js";
import { preparedPresentationPolicy } from "./prepared-provider-census.js";

export type SourceBackend = "wasmgc" | "linear";

/** The memory of a program that addresses it itself. */
export interface OwnMemory {
  /** How many bytes the program needs of it at the start. */
  readonly size: number;
  /** Code that is joined to the module later uses it too, so it is there also where nothing in the program does. */
  readonly forJoinedCode?: boolean;
}

export function compileSourceProgram(
  input: ProgramInput,
  fileName: string,
  backend: SourceBackend,
  memory?: OwnMemory,
): WasmModule {
  const policy = preparedPresentationPolicy(backend, "standalone");
  const runtimeSupport = prepareNumberFormatRuntimeSupport(input, policy);
  const prepared = prepareTypedIrProgram(
    { ...input, allocations: input.allocations.snapshot(), ...(runtimeSupport && { runtimeSupport }) },
    { policy, runtimePolicies: [policy], controls: resolveIrPreparationControlsFromEnv(), ownsFunctions: true },
  );
  if (prepared.kind === "invariant") throw new IrProgramDriverInvariantError(prepared);
  if (prepared.kind === "unsupported") throw new Error(`${fileName}: ${prepared.detail}`);
  const result = emitPreparedProgram(prepared.program, preparedBackendOptions({}, backend, "standalone"));
  if (result.kind === "unsupported") throw new Error(`${fileName}: ${result.failure.detail}`);
  const module = releaseOwnedFunctions(result.emission.module);
  widenNonDefaultableTypes(module);
  if (memory) {
    const min = pagesOf(memory.size);
    // Joined code can be the sole user of the memory: it is reserved before linear objects get their addresses.
    const isMissing = memory.forJoinedCode && !module.memories.length;
    module.memories = isMissing ? [{ min }] : module.memories.map(() => ({ min }));
  }
  const profile = resolveCompileTargetProfile({ target: backend === "linear" ? "linear" : "standalone" });
  return gcProgram(unpacked(lowerPreparedProgram(module, profile, { hostServices: true }).module));
}
