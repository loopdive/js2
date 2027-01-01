// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The passes of the Prepared middle end that read one function at a time, as the two runs around the passes that read
// the whole program. (#9188) Each run is a stage, so its functions can come from a store.

import { invocation } from "./optimization-store.js";
import { localBodies } from "./local-bodies.js";
import { hasNestedBuffers } from "../core/node-questions.js";
import { type LocalStage, previousFunctions } from "../function-objects/previous-functions.js";
import { functionStage, type StageState } from "../function-objects/function-stage.js";
import type { IrFunction } from "../nodes.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { batchStringConcat } from "../passes/batch-string-concat.js";
import { branchOnOperands } from "../passes/branch-on-operands.js";
import { type BulkElements, storeInBulk } from "../passes/bulk-loops.js";
import { cleanUp, type CleanUpChoices } from "../passes/clean-up.js";
import { foldConstants, type ProgramAnswers } from "../passes/constant-fold.js";
import { constantSlots } from "../passes/constant-slots.js";
import { convertIndexes } from "../passes/convert-indexes.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { reuseValues, type IrGvnMode } from "../passes/gvn-core.js";
import { hoistInvariants } from "../passes/hoist-invariants.js";
import { numberOfJoins } from "../passes/number-of-joins.js";
import { projectConversion } from "../passes/project-conversion.js";
import { repeatComparisons } from "../passes/repeat-comparisons.js";
import { searchInRuns } from "../passes/search-in-runs.js";
import { sinkBoxedNumbers } from "../passes/sink-boxed-numbers.js";
import { plainSlotsToValues, slotsToValues } from "../passes/slots-to-values.js";
import { splitVariables } from "../passes/split-variables.js";
import { splitNumbers } from "../passes/split-numbers.js";
import { unrollShortLoops } from "../passes/unroll-short-loops.js";
import { unrollAndJam } from "../passes/unroll-and-jam.js";
import { unwrapNumbers } from "../passes/unwrap-numbers.js";
import { widenLoops } from "../passes/widen-loops.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { type StringConcatManyPolicy, stringConcatManyArityCap } from "../runtime/manifest.js";
import { verifyIrFunction } from "../verify.js";
import { assertFinalAllocProvenance } from "../verify-alloc.js";
import { cleanScalarBody } from "./scalar-cleanup.js";
import { PreparedIrProgramInvariantError } from "./program.js";

/** All that the passes below know beside the function. It is part of what a store is asked, so it is plain data. */
export interface FunctionPassChoices {
  readonly standalone: boolean;
  readonly nativeNumbers: boolean;
  readonly nativeBoolean: boolean;
  readonly gvnMode: IrGvnMode;
  readonly groupsIterations: boolean;
  /** (#8495) Whether the target has vectors, and nobody behind this compiler picks wider ones. */
  readonly widensLoops: boolean;
  /** Whether a search compares several elements at once. */
  readonly searchesInRuns: boolean;
  /** (#10016) From how many elements on one instruction stores them, if ever. */
  readonly bulkElements: BulkElements | undefined;
  readonly batch: StringConcatManyPolicy["batch"];
  readonly verifyDominanceNaive: boolean;
  readonly verifyIntermediateAllocations: boolean;
  readonly validatesSteps: boolean;
}

export function functionPasses(choices: FunctionPassChoices, state: StageState) {
  const { standalone, nativeNumbers, nativeBoolean, gvnMode, groupsIterations, widensLoops, batch } = choices;
  const { allocations, counters, finished } = state;
  const reuse = (packed: PackedFunction) => reuseValues(packed, { poison: gvnMode === "poison" }, counters);
  const cleaning: CleanUpChoices = {
    registry: allocations,
    decidedBranches: "take-arm",
    ...(gvnMode === "off" ? {} : { reuseValues: reuse }),
    finished,
  };
  const hygiene = (fn: IrFunction): IrFunction => cleanUp(fn, cleaning);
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
    nativeNumbers ? forwardBoxedNumbers(splitNumbers(splitVariables(numberOfJoins(prepare(fn))))) : fn;
  /** What is left of functions whose tests are folded: numbers without boxes, and no flags of what they are. */
  const withKnownNumbers = (functions: readonly IrFunction[], unboxBoolean: boolean): readonly IrFunction[] =>
    specializePreparedKindTests(functions, unboxBoolean, unwrapNumbers).map((fn) =>
      validateStep(hygiene(forwardBoxedNumbers(constantSlots(fn)))),
    );
  const variant = JSON.stringify(choices);
  // Explicit intermediate checks must see this build's registry even on a watch rebuild.
  const rebuild = choices.validatesSteps ? undefined : previousFunctions(variant, state);
  const verifySettled = rebuild ? (fn: IrFunction) => rebuild.validated(fn, validate) : validate;
  const scalar = (fn: IrFunction, answers?: ProgramAnswers) => {
    const result = cleanScalarBody(fn, answers);
    if (result && !finished.has(result)) {
      if (gvnMode !== "off") counters.functions++;
      finished.add(result);
    }
    return result;
  };
  const stage = (name: LocalStage, run: (fn: IrFunction) => IrFunction) => {
    const local = functionStage(`${name} ${variant}`, state, run);
    const runLocal =
      name === "before inlining" && !choices.validatesSteps ? (fn: IrFunction) => scalar(fn) ?? local(fn) : local;
    return rebuild?.stage(name, runLocal) ?? runLocal;
  };
  // A clean straight-line body has no loops or branches. Without slots, string concatenation
  // or index conversions, none of the last three stages can change it. Decide this before even
  // asking the store. A program pass between stages may have replaced the function.
  const settled = (fn: IrFunction) =>
    finished.has(fn) &&
    !fn.asyncPlan &&
    !fn.slots?.length &&
    fn.blocks.length === 1 &&
    !fn.blocks[0]!.instrs.some(
      (instr) =>
        hasNestedBuffers(instr) ||
        instr.kind === "string.concat" ||
        (instr.kind === "unary" && instr.op === "i32.trunc_sat_f64_s"),
    );
  /** After the ranges are read, which is what `splitTestedValues` made slots for: they are in the way of all that follows. */
  const unrolled = stage("unrolled", (fn) => {
    const plain = hygiene(plainSlotsToValues(fn));
    const clean = choices.bulkElements === undefined ? plain : hygiene(storeInBulk(plain, choices.bulkElements));
    return groupsIterations ? hygiene(unrollShortLoops(hygiene(unrollAndJam(clean)), allocations)) : clean;
  });
  /** After `staticArrays`, which is no stage: it asks which functions of the program lead back to this one. */
  const afterInlining = stage("after inlining", (fn) => {
    const optimized = hygiene(widensLoops ? widenLoops(fn) : fn);
    const batched =
      batch === "off" ? optimized : hygiene(batchStringConcat(optimized, allocations, stringConcatManyArityCap(batch)));
    const searched = choices.searchesInRuns ? hygiene(searchInRuns(batched)) : batched;
    return hygiene(hoistInvariants(hygiene(slotsToValues(convertIndexes(searched))), standalone));
  });
  /** After `unfoldRecursion`, which is no stage for the same reason. */
  const finish = stage("finished", (fn) => {
    const clean = hygiene(fn);
    return validate(repeatComparisons(branchOnOperands(nativeNumbers ? sinkBoxedNumbers(clean) : clean)));
  });
  const beforeInlining = stage("before inlining", (fn) => {
    const forwarded = withoutBoxes(fn, (whole) => projectConversion(whole, "js.number.unbox"));
    return validateStep(
      hygiene(standalone ? projectConversion(forwarded, "js.value.to_boolean", nativeBoolean) : forwarded),
    );
  });
  return {
    rebuild,
    folding: { finished, rebuild },
    hygiene: (fn: IrFunction) =>
      (!choices.validatesSteps && fn.blocks[0]?.terminator.kind === "unreachable" ? scalar(fn) : undefined) ??
      hygiene(fn),
    /** A function that `change` changes, cleaned up. */
    cleanedAfter: (fn: IrFunction, change: (packed: PackedFunction) => boolean) => cleanUp(fn, cleaning, change),
    foldAnswers: (fn: IrFunction, answers: ProgramAnswers) =>
      (!choices.validatesSteps && finished.has(fn) ? scalar(fn, answers) : undefined) ??
      cleanUp(fn, cleaning, (packed) => foldConstants(packed, { ...cleaning, answers })),
    validate,
    validateStep,
    withoutBoxes,
    withKnownNumbers,
    beforeInlining,
    beforeInliningAll: (functions: IrFunction[]) =>
      choices.validatesSteps
        ? functions.map(beforeInlining)
        : localBodies(functions, variant, state, beforeInlining, invocation?.source, invocation?.previous?.source),
    unrolled: (fn: IrFunction) => (settled(fn) ? fn : unrolled(fn)),
    afterInlining: (fn: IrFunction) => (settled(fn) ? fn : afterInlining(fn)),
    finished: (fn: IrFunction) => (settled(fn) ? verifySettled(fn) : finish(fn)),
  };
}
