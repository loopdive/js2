// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Prepares and emits the program of a source that is not TypeScript, as the compiler does with JavaScript programs. */
import { prepareNumberFormatRuntimeSupport } from "../frontend/builtins/prepare-number-format.js";
import type { ProgramInput } from "../frontend/program-input.js";
import { resolveIrPreparationControlsFromEnv } from "../ir/prepared-program/program-middleend.js";
import type { IrPreparationControls } from "../ir/program/controls.js";
import { prepareTypedIrProgram } from "../ir/prepared-program/program-prepare-ir.js";
import type { WasmModule } from "../ir/types.js";
import { pagesOf } from "../backend/linear/memory-image.js";
import { resolveCompileTargetProfile } from "../target-profile.js";
import { releaseOwnedFunctions } from "../wasm/physical/owned-function-data.js";
import { preparedBackendOptions } from "./ir-program-presentation.js";
import { IrProgramDriverInvariantError } from "./ir-program-result.js";
import { widenNonDefaultableTypes } from "./output.js";
import { emitPreparedProgram } from "./prepared-emission.js";
import { lowerPreparedProgram } from "./prepared-lowering.js";
import { preparedPresentationPolicy } from "./prepared-provider-census.js";

export type SourceBackend = "wasmgc" | "linear";

export interface SourceProgramOptions {
  /** How many bytes a program that addresses memory itself needs at the start. */
  readonly memorySize?: number;
  /** Beside those from the environment. */
  readonly controls?: Partial<IrPreparationControls>;
}

export function compileSourceProgram(
  input: ProgramInput,
  fileName: string,
  backend: SourceBackend,
  { memorySize, controls }: SourceProgramOptions = {},
): WasmModule {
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
      controls: { ...resolveIrPreparationControlsFromEnv(), ...controls },
      ownsFunctions: true,
    },
  );
  if (prepared.kind === "invariant")
    throw new IrProgramDriverInvariantError(prepared);
  if (prepared.kind === "unsupported")
    throw new Error(`${fileName}: ${prepared.detail}`);
  const result = emitPreparedProgram(
    prepared.program,
    preparedBackendOptions({}, backend, "standalone"),
  );
  if (result.kind === "unsupported")
    throw new Error(`${fileName}: ${result.failure.detail}`);
  const module = releaseOwnedFunctions(result.emission.module);
  widenNonDefaultableTypes(module);
  if (memorySize !== undefined)
    module.memories = module.memories.map(() => ({ min: pagesOf(memorySize) }));
  const profile = resolveCompileTargetProfile({
    target: backend === "linear" ? "linear" : "standalone",
  });
  return lowerPreparedProgram(module, profile, {}, false, false).module;
}
