// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { AllocSiteRegistry } from "../alloc-registry.js";
import { preparedCallPlan, type PreparedCallHeat } from "../analysis/prepared-call-plan.js";
import { analyzeOwnership } from "../analysis/ownership.js";
import { analyzeEscape } from "../analysis/escape.js";
import { ProgramRanges } from "../analysis/program-ranges.js";
import { analyzeEncoding } from "../analysis/encoding.js";
import { reentryIn } from "../analysis/reentry.js";
import { mapArray, type IrFunction, type IrModule } from "../nodes.js";
import { checkProofs } from "../passes/check-proofs.js";
import { describeCalls } from "../passes/describe-calls.js";
import { divideIntegers } from "../passes/divide-integers.js";
import { foldIntoArms } from "../passes/fold-into-arms.js";
import { foldProgramConstants } from "../passes/fold-program-constants.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { scalarizeInstances } from "../passes/scalar-instances.js";
import { scalarizeRecords } from "../passes/scalar-records.js";
import { hasProgramAccessors } from "../program/program-accessors.js";
import { makesUndefinedEmulation } from "../program/dynamic-undefined-emulation.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { type GvnCounters } from "../passes/gvn-core.js";
import { projectStringLengths } from "../passes/project-string-length.js";
import { guessParameters } from "../passes/guess-parameters.js";
import { localCallbacks } from "../passes/inline-callbacks.js";
import { inlineSmall } from "../passes/inline-small.js";
import { mathOfIntegers } from "../passes/integer-math.js";
import { joinsInSlots } from "../passes/joins-in-slots.js";
import { mathToOperators } from "../passes/math-operators.js";
import { splitTestedValues } from "../passes/split-tested-values.js";
import { unfoldRecursion } from "../passes/unfold-recursion.js";
import { widenIntegers } from "../passes/widen-integers.js";
import { divideLoops } from "../passes/divide-loops.js";
import { monomorphize } from "../passes/monomorphize.js";
import { narrowIntegers } from "../passes/narrow-integers.js";
import { readFlatStrings } from "../passes/read-flat-strings.js";
import { staticArrays } from "../passes/static-arrays.js";
import { runTaggedUnions } from "../passes/tagged-unions.js";
import { separateUsualTurns } from "../passes/usual-turns.js";
import { buildLimits } from "../../shared/contracts/build-preference.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { functionPasses } from "./function-passes.js";
import { assertPreparedIrProgramPopulation } from "../program-population.js";
import { DerivedUnits } from "./derived-units.js";
import { PreparedIrProgramInvariantError, type PreparedIrProgramProducerInput } from "./program.js";
import type { ProgramAbiDerivedUnitRecord } from "./program-abi.js";
import type { IrPreparationControls } from "../program/controls.js";
export type { IrPreparationControls } from "../program/controls.js";

/** (#10016) Measured in V8: an instruction for many elements calls a function of the engine, which takes its time. */
const BULK_ELEMENTS = { wasmgc: { fill: 96, copy: 32 }, linear: { fill: 64, copy: 32 } } as const;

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
  /** Give the preparation's private draft the optimizer's list once no pass needs the input list. */
  adoptFunctions?: (functions: readonly IrFunction[]) => void,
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
  const { optimizes, groupsIterations, recursionLevels, guessesParameters, lengthVersionValues } = buildLimits(
    controls.prefer,
  );
  const { gvnMode, verifyDominanceNaive, verifyIntermediateAllocations } = controls;
  const {
    hygiene,
    foldAnswers,
    validate,
    validateStep,
    withoutBoxes,
    withKnownNumbers,
    beforeInlining,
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
      bulkElements: groupsIterations ? BULK_ELEMENTS[backend] : undefined,
      batch: input.policy.stringConcatMany?.batch ?? "off",
      verifyDominanceNaive,
      verifyIntermediateAllocations,
      // The finished functions are always verified. The states between the passes are this pipeline's own (#7380).
      validatesSteps: preparedValidationEnabled() || verifyIntermediateAllocations || verifyDominanceNaive,
    },
    { allocations, counters, finished: new Set() },
  );
  // New lists: the caller froze its own ones, but not yet what they hold.
  if (!optimizes)
    return finishOptimization(
      { ...input, derivedUnits: [...input.derivedUnits] },
      withCheckedUnions({ ...input.ir, functions: input.ir.functions.map(validate) }),
      allocations,
      controls,
    );
  /** An instance in a field of another one is local once that one is gone. */
  const withoutLocalInstances = (fn: IrFunction): IrFunction => {
    const scalar = scalarizeInstances(fn, allocations);
    return scalar === fn ? fn : withoutLocalInstances(hygiene(scalar));
  };
  const exported = new Set<string>(
    (input.abi.entries?.() ?? []).flatMap(({ intent }) => (intent.kind === "export" ? intent.targetId : [])),
  );
  const hygienic = foldProgramConstants(input.ir.functions.map(beforeInlining), exported, foldAnswers);
  adoptFunctions?.(hygienic);
  for (const fn of hygienic) analyzeEncoding(fn, allocations);
  const hotCalls = standalone && inlineHeat ? preparedCallPlan(hygienic, inlineHeat) : undefined;
  const inlined = {
    ...input.ir,
    ...inlineSmall({ ...input.ir, functions: hygienic }, allocations, {
      cfg: true,
      hotCalls,
      // Preserve the call identity used for fused WasmGC property reads.
      sharedReadBase: input.derivedUnits.find((unit) => unit.role === "runtime-support:property-read-base")?.id,
      integerPredicates: standalone,
    }),
  };
  assertPreparedIrProgramPopulation({ ...input, ir: inlined });
  const expanded = standalone ? localCallbacks(inlined.functions, allocations) : undefined;
  const mono = monomorphize(
    {
      ...inlined,
      functions: (expanded?.functions ?? inlined.functions).map((fn, index) => {
        const plain = withoutLocalInstances(fn);
        const whole = plain === hygienic[index] ? plain : withoutBoxes(plain, joinsInSlots);
        const next = hygiene(withoutLocalRecords(whole));
        return next === hygienic[index] ? next : validateStep(next);
      }),
    },
    allocations,
  );
  // (#9722) A function that emulates `undefined` is falsy, so a truth test tells nothing of the kind.
  const truthTells = !mono.module.functions.some(makesUndefinedEmulation);
  const unboxBoolean = input.policy.booleanBoundary?.unbox === "native";
  const guessed =
    nativeNumbers && guessesParameters && truthTells
      ? guessParameters(mono.module.functions, (functions) => withKnownNumbers(functions, unboxBoolean), allocations)
      : { functions: mono.module.functions, derivedUnits: [] };
  const derived = new DerivedUnits(input);
  for (const [unitId, record] of mono.cloneUnitProvenance)
    if (record.id !== unitId || mono.cloneOrigins.get(unitId) !== record.parentId || !mono.cloneSignatures.has(unitId))
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `monomorphization clone ${unitId} has contradictory provenance`,
      );
  for (const record of [...mono.cloneUnitProvenance.values(), ...guessed.derivedUnits]) derived.add(record);
  const described = standalone
    ? describeCalls(guessed.functions, {
        hasAllClosures: !input.wholeRuntime,
        hasAccessors: input.wholeRuntime || hasProgramAccessors(guessed.functions),
      })
    : guessed.functions;
  const tagged = withCheckedUnions({ ...inlined, functions: described });
  const planned =
    standalone && truthTells ? specializePreparedKindTests(tagged.functions, unboxBoolean) : tagged.functions;
  const folded = planned.map((fn) =>
    // The tests of a copy bound its variables too, so it is made before the tested values are split.
    splitTestedValues(separateUsualTurns(mathToOperators(foldIntoArms(readFlatStrings(fn))))),
  );
  const foldedRanges = new ProgramRanges(folded, exported);
  // A checked program computes with f64.
  const { checkProofs: checked } = controls;
  const divided = (fn: IrFunction): IrFunction => {
    const integers = foldedRanges.rangesOf(fn);
    const next = divideIntegers(mathOfIntegers(fn, integers), integers);
    return next === fn ? fn : hygiene(next);
  };
  const functions = checked ? folded : mapArray(folded, divided);
  const ranges = functions === folded ? foldedRanges : new ProgramRanges(functions, exported);
  const widened = (fn: IrFunction) => (checked ? fn : hygiene(widenIntegers(fn, ranges)));
  const numbered = (checked ? checkProofs : narrowIntegers)(functions, ranges);
  const shared =
    controls.threads && backend === "linear" && standalone
      ? divideLoops(numbered, (unit) => derived.add(unit))
      : numbered;
  const ready = shared.map((fn) => widened(unrolled(fn)));
  // Folding the kind tests exposes the length read. Do this before batching appends hides their individual uses.
  const projected =
    standalone && nativeBoolean && lengthVersionValues
      ? projectStringLengths(ready, allocations, lengthVersionValues)
      : { functions: ready, derivedUnits: [] };
  for (const record of projected.derivedUnits) derived.add(record);
  // Of a function in both lists the later one counts, so that new functions change no answer about the others.
  const reentryOf = reentryIn(projected.functions === ready ? [...shared, ...planned] : projected.functions);
  const optimized = projected.functions.map((fn) => {
    const leadsBack = reentryOf(fn);
    const single = afterInlining(staticArrays(fn, leadsBack, allocations));
    return finished(unfoldRecursion(single, recursionLevels, leadsBack, allocations));
  });
  return finishOptimization(
    { ...input, derivedUnits: derived.records },
    { ...tagged, functions: optimized },
    allocations,
    controls,
  );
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
  for (const fn of ir.functions) {
    analyzeEncoding(fn, allocations);
    if (controls.ownership || controls.escape) {
      const ownership = analyzeOwnership(fn, allocations);
      if (controls.escape) analyzeEscape(fn, allocations, ownership);
    }
  }
  return { ir, derivedUnits };
}
