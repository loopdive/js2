// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The passes of the Prepared middle end that read one function at a time, as the two runs around the passes that read
// the whole program. (#9188) Each run is a stage, so its functions can come from a store.

import { functionStage, type StageState } from "../function-objects/function-stage.js";
import type { IrFunction } from "../nodes.js";
import { batchStringConcat } from "../passes/batch-string-concat.js";
import { branchOnOperands } from "../passes/branch-on-operands.js";
import { cleanUp } from "../passes/clean-up.js";
import { convertIndexes } from "../passes/convert-indexes.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { gvnCore, type IrGvnMode } from "../passes/gvn-core.js";
import { hoistInvariants } from "../passes/hoist-invariants.js";
import { projectConversion } from "../passes/project-conversion.js";
import { sinkBoxedNumbers } from "../passes/sink-boxed-numbers.js";
import { slotsToValues } from "../passes/slots-to-values.js";
import { splitNumbers } from "../passes/split-numbers.js";
import { unrollAndJam } from "../passes/unroll-and-jam.js";
import { type StringConcatManyPolicy, stringConcatManyArityCap } from "../runtime/manifest.js";
import { verifyIrFunction } from "../verify.js";
import { assertFinalAllocProvenance } from "../verify-alloc.js";
import { PreparedIrProgramInvariantError } from "./program.js";

/** All that the passes below know beside the function. It is part of what a store is asked, so it is plain data. */
export interface FunctionPassChoices {
  readonly standalone: boolean;
  readonly nativeNumbers: boolean;
  readonly nativeBoolean: boolean;
  readonly gvnMode: IrGvnMode;
  readonly jamsLoops: boolean;
  readonly batch: StringConcatManyPolicy["batch"];
  readonly verifyDominanceNaive: boolean;
  readonly verifyIntermediateAllocations: boolean;
  readonly validatesSteps: boolean;
}

export function functionPasses(choices: FunctionPassChoices, state: StageState) {
  const { standalone, nativeNumbers, nativeBoolean, gvnMode, jamsLoops, batch } = choices;
  const { allocations, counters, finished } = state;
  const reuseValues = (fn: IrFunction): IrFunction => gvnCore(fn, { poison: gvnMode === "poison" }, counters);
  const hygiene = (fn: IrFunction): IrFunction =>
    cleanUp(fn, {
      registry: allocations,
      decidedBranches: "take-arm",
      ...(gvnMode === "off" ? {} : { reuseValues }),
      finished,
    });
  const validate = (fn: IrFunction): IrFunction => {
    const errors = verifyIrFunction(fn, undefined, undefined, { verifyDominanceNaive: choices.verifyDominanceNaive });
    if (errors.length)
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `${fn.unitId}: ${errors.map((error) => error.message).join("; ")}`,
      );
    if (choices.verifyIntermediateAllocations) assertFinalAllocProvenance(fn, allocations);
    return fn;
  };
  const validateStep = (fn: IrFunction): IrFunction => (choices.validatesSteps ? validate(fn) : fn);
  /** The number passes, over what `prepare` makes of a function. */
  const withoutBoxes = (fn: IrFunction, prepare: (fn: IrFunction) => IrFunction): IrFunction =>
    nativeNumbers ? forwardBoxedNumbers(splitNumbers(prepare(fn))) : fn;
  const stage = (name: string, run: (fn: IrFunction) => IrFunction) =>
    functionStage(`${name} ${JSON.stringify(choices)}`, state, run);
  return {
    hygiene,
    validate,
    validateStep,
    withoutBoxes,
    beforeInlining: stage("before inlining", (fn) => {
      const forwarded = withoutBoxes(fn, (whole) => projectConversion(whole, "js.number.unbox"));
      return validateStep(
        hygiene(standalone ? projectConversion(forwarded, "js.value.to_boolean", nativeBoolean) : forwarded),
      );
    }),
    unrolled: stage("unrolled", (fn) => hygiene(jamsLoops ? unrollAndJam(hygiene(fn)) : hygiene(fn))),
    /** After `staticArrays`, which is no stage: it asks which functions of the program lead back to this one. */
    afterInlining: stage("after inlining", (fn) => {
      const optimized = hygiene(fn);
      const batched =
        batch === "off"
          ? optimized
          : hygiene(batchStringConcat(optimized, allocations, stringConcatManyArityCap(batch)));
      return hygiene(hoistInvariants(hygiene(slotsToValues(convertIndexes(batched)))));
    }),
    /** After `unfoldRecursion`, which is no stage for the same reason. */
    finished: stage("finished", (fn) => {
      const clean = hygiene(fn);
      return validate(branchOnOperands(nativeNumbers ? sinkBoxedNumbers(clean) : clean));
    }),
  };
}
