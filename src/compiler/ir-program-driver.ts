// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  acceptPreparedIrProgram,
  emitAcceptedIrProgram,
  emittedModulePrefix,
  verifyEmittedLayout,
} from "../ir/prepared-program/program-consumer.js";
import {
  prepareWholeIrProgram,
  type IrWholeProgramPreparationInput,
} from "../ir/prepared-program/program-preparation.js";
import { freezePreparedIrValue, type PreparedIrBackendOptions } from "../ir/prepared-program/program.js";
import { validatePreparedStage } from "../ir/program/prepared-validator.js";
import { PreparedIrProgramInvariantError } from "../ir/program/errors.js";
import { libraryRole, type LibraryLink } from "../ir/prepared-program/program-startup-adapter.js";
import type { PhysicalModulePrefix } from "../wasm/physical/module-prefix.js";
import { assertPhysicalModule } from "../wasm/physical/validate-module.js";
import {
  IrProgramDriverInvariantError,
  type IrLibraryDriverResult,
  type IrProgramDriverResult,
} from "./ir-program-result.js";

/**
 * Internal synchronous transaction over an already analyzed complete graph.
 * Public cutover awaits the metadata/coverage contracts in the lane A handoff.
 * No finalizer may infer public metadata from an empty physical-module field.
 * (#8710) `library`: the compiled library the program is on top of. Every runtime resource has to be the library's, and
 * a function of the library that the program does not fill has no body: the module cannot run before it is linked.
 */
export function runIrProgramDriver(
  input: IrWholeProgramPreparationInput,
  options: PreparedIrBackendOptions,
  library?: PhysicalModulePrefix,
): IrProgramDriverResult {
  return transact(input, options, library);
}

/** (#8710) Compile the sources as a library: with the whole runtime, and without a start of its own. */
export function compileIrLibrary(
  input: IrWholeProgramPreparationInput,
  options: PreparedIrBackendOptions,
): IrLibraryDriverResult {
  const inventoryOptions = { ...input.inventoryOptions, sourceKeyRoot: "@image" };
  const result = transact({ ...input, inventoryOptions }, options, "library");
  return result.kind === "emitted"
    ? Object.freeze({ kind: "library", prefix: emittedModulePrefix(result.emission), module: result.emission.module })
    : result;
}

function transact(
  input: IrWholeProgramPreparationInput,
  options: PreparedIrBackendOptions,
  link?: LibraryLink,
): IrProgramDriverResult {
  // Snapshot data-only target/output options before preparation can notify observers.
  const backendOptions = freezePreparedIrValue(options) as PreparedIrBackendOptions;
  const policy = freezePreparedIrValue(input.policy) as IrWholeProgramPreparationInput["policy"];
  const runtimePolicies =
    input.runtimePolicies &&
    (freezePreparedIrValue(input.runtimePolicies) as IrWholeProgramPreparationInput["runtimePolicies"]);
  const prepared = prepareWholeIrProgram({
    ...input,
    policy,
    runtimePolicies,
    libraryRole: libraryRole(link),
  });
  if (prepared.kind === "invariant") throw new IrProgramDriverInvariantError(prepared);
  if (prepared.kind === "unsupported") {
    return Object.freeze({ kind: "unsupported", phase: "preparation", failure: prepared });
  }
  const accepted = acceptPreparedIrProgram(prepared.program, backendOptions);
  if (accepted.kind === "invariant") throw new IrProgramDriverInvariantError(accepted);
  if (accepted.kind === "unsupported") {
    // (#8402) What the plan cannot materialize is the refusal of the functions that hold it, not the program's.
    if (accepted.intrinsicGaps && input.unlowerableBodies?.adopt(accepted.intrinsicGaps, prepared.program.derivedUnits))
      return transact(input, options, link);
    return Object.freeze({ kind: "unsupported", phase: "acceptance", failure: accepted });
  }
  // C authenticates and consumes this exact token once. Exceptions stay fatal.
  const emission = emitAcceptedIrProgram(accepted, link);
  validatePreparedStage("physical module", () => {
    assertPhysicalModule(emission.module);
    verifyEmittedLayout(emission);
  });
  return Object.freeze({ kind: "emitted", program: prepared.program, emission });
}
