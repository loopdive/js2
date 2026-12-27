// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { AllocSiteRegistry } from "../alloc-registry.js";
import { preparedCallPlan, type PreparedCallHeat } from "../analysis/prepared-call-plan.js";
import { analyzeOwnership } from "../analysis/ownership.js";
import { analyzeEscape } from "../analysis/escape.js";
import { ProgramRanges } from "../analysis/program-ranges.js";
import { reentryIn } from "../analysis/reentry.js";
import { mapArray, type IrFunction, type IrModule } from "../nodes.js";
import { checkProofs } from "../passes/check-proofs.js";
import { divideIntegers } from "../passes/divide-integers.js";
import { foldProgramConstants } from "../passes/fold-program-constants.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { scalarizeRecords } from "../passes/scalar-records.js";
import { makesUndefinedEmulation } from "../program/dynamic-undefined-emulation.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { type GvnCounters } from "../passes/gvn-core.js";
import { guessParameters } from "../passes/guess-parameters.js";
import { localCallbacks } from "../passes/inline-callbacks.js";
import { inlineSmall } from "../passes/inline-small.js";
import { mathOfIntegers } from "../passes/integer-math.js";
import { unfoldRecursion } from "../passes/unfold-recursion.js";
import { widenIntegers } from "../passes/widen-integers.js";
import { monomorphize } from "../passes/monomorphize.js";
import { narrowIntegers } from "../passes/narrow-integers.js";
import { staticArrays } from "../passes/static-arrays.js";
import { runTaggedUnions } from "../passes/tagged-unions.js";
import { buildLimits } from "../../shared/contracts/build-preference.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { functionPasses } from "./function-passes.js";
import { assertPreparedIrProgramPopulation } from "../program-population.js";
import {
  preparedIrProgramOwners,
  PreparedIrProgramInvariantError,
  type PreparedIrProgramOwner,
  type PreparedIrProgramProducerInput,
} from "./program.js";
import type { ProgramAbiDerivedUnitRecord } from "./program-abi.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrPreparationControls } from "../program/controls.js";
export type { IrPreparationControls } from "../program/controls.js";

export interface IrProgramOptimizationResult {
  readonly ir: IrModule;
  readonly derivedUnits: readonly ProgramAbiDerivedUnitRecord[];
}

export function optimizePreparedIrProgramIr(
  input: PreparedIrProgramProducerInput,
  allocations: AllocSiteRegistry,
  controls: IrPreparationControls,
  counters: GvnCounters,
  runtimePolicies: readonly PreparedIrProgramProducerInput["policy"][] = [input.policy],
  inlineHeat?: PreparedCallHeat,
): IrProgramOptimizationResult {
  assertPreparedIrProgramPopulation(input);
  const { backend, target, numberBoundary } = input.policy;
  // All projections share one optimized IR. Typed options require a unique backend/target pair per policy.
  const standalone = runtimePolicies.length === 1 && target === "standalone";
  const nativeNumbers = standalone && numberBoundary?.box === "native" && numberBoundary.unbox === "native";
  // js.value.to_boolean is native on standalone and does not require js.boolean.unbox.
  const nativeBoolean = input.policy.booleanBoundary?.box === "native";
  // A number stored into a field of a record that is gone needs no box.
  const withoutLocalRecords = (fn: IrFunction): IrFunction => {
    const scalar = scalarizeRecords(fn, standalone, expanded?.callbacks);
    return scalar === fn || !nativeNumbers ? scalar : forwardBoxedNumbers(scalar);
  };
  const { optimizes, groupsIterations, recursionLevels, guessesParameters } = buildLimits(controls.prefer);
  const { gvnMode, verifyDominanceNaive, verifyIntermediateAllocations } = controls;
  const {
    hygiene,
    foldAnswers,
    validate,
    validateStep,
    withKnownNumbers,
    handOn,
    finish,
    beforeInlining,
    joined,
    folded: foldTests,
    encoded,
    unrolled,
    afterInlining,
    finished,
  } = functionPasses(
    {
      standalone,
      nativeNumbers,
      nativeBoolean,
      gvnMode,
      groupsIterations,
      widensLoops: groupsIterations && backend === "linear" && standalone && controls.laneWidth !== "open",
      searchesInRuns: backend === "linear",
      batch: input.policy.stringConcatMany?.batch ?? "off",
      verifyDominanceNaive,
      verifyIntermediateAllocations,
      // The finished functions are always verified. The states between the passes are this pipeline's own (#7380).
      validatesSteps: preparedValidationEnabled() || verifyIntermediateAllocations || verifyDominanceNaive,
    },
    { allocations, counters, finished: new Set() },
  );
  // New lists: the caller froze its own ones, but not yet what they hold.
  if (!optimizes) {
    const functions = input.ir.functions.map((fn) => encoded(validate(fn)));
    const ir = withCheckedUnions({ ...input.ir, functions });
    return finishOptimization({ ...input, derivedUnits: [...input.derivedUnits] }, ir, allocations, controls);
  }
  const exported = new Set<string>(
    (input.abi.entries?.() ?? []).flatMap(({ intent }) => (intent.kind === "export" ? intent.targetId : [])),
  );
  const lowered = handOn("lowered", input.ir.functions);
  const constants = foldProgramConstants(lowered.map(beforeInlining), exported, foldAnswers);
  const hygienic = handOn("folded", constants).map(encoded);
  const hotCalls = standalone && inlineHeat ? preparedCallPlan(hygienic, inlineHeat) : undefined;
  const small = inlineSmall({ ...input.ir, functions: hygienic }, allocations, {
    cfg: true,
    hotCalls,
    // Preserve the call identity used for fused WasmGC property reads.
    sharedReadBase: input.derivedUnits.find((unit) => unit.role === "runtime-support:property-read-base")?.id,
    integerPredicates: standalone,
  });
  const inlined = { ...input.ir, ...small, functions: handOn("inlined", small.functions) };
  assertPreparedIrProgramPopulation({ ...input, ir: inlined });
  const expanded = standalone ? localCallbacks(inlined.functions, allocations) : undefined;
  const mono = monomorphize(
    {
      ...inlined,
      functions: (expanded?.functions ?? inlined.functions).map((fn, index) => {
        const whole = fn === hygienic[index] ? fn : joined(fn);
        const next = hygiene(withoutLocalRecords(whole));
        return next === hygienic[index] ? next : validateStep(next);
      }),
    },
    allocations,
  );
  const versions = handOn("versions", mono.module.functions);
  // (#9722) A function that emulates `undefined` is falsy, so a truth test tells nothing of the kind.
  const truthTells = !versions.some(makesUndefinedEmulation);
  const unboxBoolean = input.policy.booleanBoundary?.unbox === "native";
  const guessed =
    nativeNumbers && guessesParameters && truthTells
      ? guessParameters(versions, (functions) => withKnownNumbers(functions, unboxBoolean), allocations)
      : { functions: versions, derivedUnits: [] };
  const derivedUnits = [...input.derivedUnits];
  const ownerOf = preparedIrProgramOwners(input);
  const cloneOwners = new Map<IrUnitId, PreparedIrProgramOwner>();
  for (const [unitId, record] of mono.cloneUnitProvenance)
    if (record.id !== unitId || mono.cloneOrigins.get(unitId) !== record.parentId || !mono.cloneSignatures.has(unitId))
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `monomorphization clone ${unitId} has contradictory provenance`,
      );
  for (const record of [...mono.cloneUnitProvenance.values(), ...guessed.derivedUnits]) {
    const owner = cloneOwners.get(record.parentId) ?? ownerOf(record.parentId);
    if (!owner)
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `the version ${record.id} of a function has no original owner`,
      );
    cloneOwners.set(record.id, owner);
    derivedUnits.push({ ...record, sourceId: owner.location.sourceId, terminalOwnerId: owner.unitId });
  }
  const tagged = withCheckedUnions({ ...inlined, functions: handOn("guessed", guessed.functions) });
  const planned = handOn(
    "planned",
    standalone && truthTells ? specializePreparedKindTests(tagged.functions, unboxBoolean) : tagged.functions,
  );
  const reentryOf = reentryIn(planned);
  const folded = planned.map(foldTests);
  const foldedRanges = new ProgramRanges(folded, exported);
  // A checked program computes with f64.
  const { checkProofs: checked } = controls;
  const divided = (fn: IrFunction): IrFunction => {
    const integers = foldedRanges.rangesOf(fn);
    const next = divideIntegers(mathOfIntegers(fn, integers), integers);
    return next === fn ? fn : hygiene(next);
  };
  const functions = checked ? folded : handOn("divided", mapArray(folded, divided));
  const ranges = functions === folded ? foldedRanges : new ProgramRanges(functions, exported);
  const widened = (fn: IrFunction) => (checked ? fn : hygiene(widenIntegers(fn, ranges)));
  const numbered = checked ? checkProofs : narrowIntegers;
  const narrowed = handOn("narrowed", numbered(functions, ranges));
  const wide = handOn(
    "widened",
    narrowed.map((fn) => widened(unrolled(fn))),
  );
  const leadsBack = narrowed.map(reentryOf);
  const single = handOn(
    "arrays",
    wide.map((fn, index) => staticArrays(fn, leadsBack[index]!, allocations)),
  ).map(afterInlining);
  const unfolded = handOn(
    "unfolded",
    single.map((fn, index) => unfoldRecursion(fn, recursionLevels, leadsBack[index]!, allocations)),
  );
  const optimized = unfolded.map((fn) => encoded(finished(fn)));
  finish();
  return finishOptimization({ ...input, derivedUnits }, { ...tagged, functions: optimized }, allocations, controls);
}

/** `ir`, unless it unites types that no backend can hold in one value. */
function withCheckedUnions(ir: IrModule): IrModule {
  const { module, errors } = runTaggedUnions(ir);
  if (errors.length)
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      errors.map((error) => `${error.unitId}: ${error.message}`).join("; "),
    );
  return { ...ir, ...module };
}

/** What the backends read about the functions as they are now. */
function finishOptimization(
  { inventory, derivedUnits }: Pick<PreparedIrProgramProducerInput, "inventory" | "derivedUnits">,
  ir: IrModule,
  allocations: AllocSiteRegistry,
  controls: IrPreparationControls,
): IrProgramOptimizationResult {
  assertPreparedIrProgramPopulation({ inventory, ir, derivedUnits });
  if (controls.ownership || controls.escape)
    for (const fn of ir.functions) {
      const ownership = analyzeOwnership(fn, allocations);
      if (controls.escape) analyzeEscape(fn, allocations, ownership);
    }
  return { ir, derivedUnits };
}
