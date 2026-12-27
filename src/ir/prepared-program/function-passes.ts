// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The passes of the Prepared middle end that read one function at a time, as the two runs around the passes that read
// the whole program. (#9188) Each run is a stage, so its functions can come from a store.

import { functionStage, type StageState } from "../function-objects/function-stage.js";
import { analyzeEncoding } from "../analysis/encoding.js";
import type { IrFunction } from "../nodes.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { batchStringConcat } from "../passes/batch-string-concat.js";
import { branchOnOperands } from "../passes/branch-on-operands.js";
import { cleanUp, type CleanUpChoices } from "../passes/clean-up.js";
import type { ProgramAnswers } from "../passes/constant-fold.js";
import { constantSlots } from "../passes/constant-slots.js";
import { convertIndexes } from "../passes/convert-indexes.js";
import { foldIntoArms } from "../passes/fold-into-arms.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { reuseValues, type IrGvnMode } from "../passes/gvn-core.js";
import { hoistInvariants } from "../passes/hoist-invariants.js";
import { joinsInSlots } from "../passes/joins-in-slots.js";
import { mathToOperators } from "../passes/math-operators.js";
import { projectConversion } from "../passes/project-conversion.js";
import { readFlatStrings } from "../passes/read-flat-strings.js";
import { repeatComparisons } from "../passes/repeat-comparisons.js";
import { searchInRuns } from "../passes/search-in-runs.js";
import { sinkBoxedNumbers } from "../passes/sink-boxed-numbers.js";
import { plainSlotsToValues, slotsToValues } from "../passes/slots-to-values.js";
import { splitNumbers } from "../passes/split-numbers.js";
import { splitTestedValues } from "../passes/split-tested-values.js";
import { unrollAndJam } from "../passes/unroll-and-jam.js";
import { unwrapNumbers } from "../passes/unwrap-numbers.js";
import { separateUsualTurns } from "../passes/usual-turns.js";
import { widenLoops } from "../passes/widen-loops.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { rebuild } from "../rebuild/last-build.js";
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
  readonly groupsIterations: boolean;
  /** (#8495) Whether the target has vectors, and nobody behind this compiler picks wider ones. */
  readonly widensLoops: boolean;
  /** Whether a search compares several elements at once. */
  readonly searchesInRuns: boolean;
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
    nativeNumbers ? forwardBoxedNumbers(splitNumbers(prepare(fn))) : fn;
  /** What is left of functions whose tests are folded: numbers without boxes, and no flags of what they are. */
  const withKnownNumbers = (functions: readonly IrFunction[], unboxBoolean: boolean): readonly IrFunction[] =>
    specializePreparedKindTests(functions, unboxBoolean, unwrapNumbers).map((fn) =>
      validateStep(hygiene(forwardBoxedNumbers(constantSlots(fn)))),
    );
  const variant = JSON.stringify(choices);
  const { handOn, once, finish } = rebuild(variant, state);
  const stage = (name: string, run: (fn: IrFunction) => IrFunction) =>
    once(name, functionStage(`${name} ${variant}`, state, run));
  return {
    handOn,
    finish,
    hygiene,
    foldAnswers: (fn: IrFunction, answers: ProgramAnswers) => cleanUp(fn, cleaning, answers),
    validate,
    validateStep,
    withKnownNumbers,
    beforeInlining: stage("before inlining", (fn) => {
      const forwarded = withoutBoxes(fn, (whole) => projectConversion(whole, "js.number.unbox"));
      return validateStep(
        hygiene(standalone ? projectConversion(forwarded, "js.value.to_boolean", nativeBoolean) : forwarded),
      );
    }),
    joined: once("joined", (fn) => withoutBoxes(fn, joinsInSlots)),
    /** The tests of a copy bound its variables too, so it is made before the tested values are split. */
    folded: once("folded", (fn) =>
      splitTestedValues(separateUsualTurns(mathToOperators(foldIntoArms(readFlatStrings(fn))))),
    ),
    encoded: once("encoded", (fn) => {
      analyzeEncoding(fn, allocations);
      return fn;
    }),
    /** After the ranges are read, which is what `splitTestedValues` made slots for: they are in the way of all that follows. */
    unrolled: stage("unrolled", (fn) => {
      const clean = hygiene(plainSlotsToValues(fn));
      return groupsIterations ? hygiene(unrollAndJam(clean)) : clean;
    }),
    /** After `staticArrays`, which is no stage: it asks which functions of the program lead back to this one. */
    afterInlining: stage("after inlining", (fn) => {
      const optimized = hygiene(widensLoops ? widenLoops(fn) : fn);
      const batched =
        batch === "off"
          ? optimized
          : hygiene(batchStringConcat(optimized, allocations, stringConcatManyArityCap(batch)));
      const searched = choices.searchesInRuns ? hygiene(searchInRuns(batched)) : batched;
      return hygiene(hoistInvariants(hygiene(slotsToValues(convertIndexes(searched))), standalone));
    }),
    /** After `unfoldRecursion`, which is no stage for the same reason. */
    finished: stage("finished", (fn) => {
      const clean = hygiene(fn);
      return validate(repeatComparisons(branchOnOperands(nativeNumbers ? sinkBoxedNumbers(clean) : clean)));
    }),
  };
}
