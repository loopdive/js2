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
import { divideIntegers } from "../passes/divide-integers.js";
import { foldIntoArms } from "../passes/fold-into-arms.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { scalarizeRecords } from "../passes/scalar-records.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { type GvnCounters } from "../passes/gvn-core.js";
import { inlineSmall } from "../passes/inline-small.js";
import { mathOfIntegers } from "../passes/integer-math.js";
import { joinsInSlots } from "../passes/joins-in-slots.js";
import { mathToOperators } from "../passes/math-operators.js";
import { splitTestedValues } from "../passes/split-tested-values.js";
import { unfoldRecursion } from "../passes/unfold-recursion.js";
import { widenIntegers } from "../passes/widen-integers.js";
import { monomorphize } from "../passes/monomorphize.js";
import { narrowIntegers } from "../passes/narrow-integers.js";
import { readFlatStrings } from "../passes/read-flat-strings.js";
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
    const scalar = scalarizeRecords(fn);
    return scalar === fn || !nativeNumbers ? scalar : forwardBoxedNumbers(scalar);
  };
  const { jamsLoops, recursionLevels } = buildLimits(controls.prefer);
  const { gvnMode, verifyDominanceNaive, verifyIntermediateAllocations } = controls;
  const { hygiene, validateStep, withoutBoxes, beforeInlining, unrolled, afterInlining, finished } = functionPasses(
    {
      standalone,
      nativeNumbers,
      nativeBoolean,
      gvnMode,
      jamsLoops,
      searchesInRuns: backend === "linear",
      batch: input.policy.stringConcatMany?.batch ?? "off",
      verifyDominanceNaive,
      verifyIntermediateAllocations,
      // The finished functions are always verified. The states between the passes are this pipeline's own (#7380).
      validatesSteps: preparedValidationEnabled() || verifyIntermediateAllocations || verifyDominanceNaive,
    },
    { allocations, counters, finished: new Set() },
  );
  const hygienic = input.ir.functions.map(beforeInlining);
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
  const mono = monomorphize(
    {
      ...inlined,
      functions: inlined.functions.map((fn, index) => {
        const whole = fn === hygienic[index] ? fn : withoutBoxes(fn, joinsInSlots);
        const next = hygiene(withoutLocalRecords(whole));
        return next === hygienic[index] ? next : validateStep(next);
      }),
    },
    allocations,
  );
  const derivedUnits = [...input.derivedUnits];
  const ownerOf = preparedIrProgramOwners(input);
  const cloneOwners = new Map<IrUnitId, PreparedIrProgramOwner>();
  for (const [unitId, record] of mono.cloneUnitProvenance) {
    if (record.id !== unitId || mono.cloneOrigins.get(unitId) !== record.parentId || !mono.cloneSignatures.has(unitId))
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `monomorphization clone ${unitId} has contradictory provenance`,
      );
    const owner = cloneOwners.get(record.parentId) ?? ownerOf(record.parentId);
    if (!owner)
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `monomorphization clone ${unitId} has no original owner`,
      );
    cloneOwners.set(unitId, owner);
    derivedUnits.push({ ...record, sourceId: owner.location.sourceId, terminalOwnerId: owner.unitId });
  }
  const tagged = runTaggedUnions({ ...inlined, ...mono.module });
  if (tagged.errors.length)
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      tagged.errors.map((error) => `${error.unitId}: ${error.message}`).join("; "),
    );
  const planned = standalone
    ? specializePreparedKindTests(tagged.module.functions, input.policy.booleanBoundary?.unbox === "native")
    : tagged.module.functions;
  const reentryOf = reentryIn(planned);
  const folded = planned.map((fn) => splitTestedValues(mathToOperators(foldIntoArms(readFlatStrings(fn)))));
  const foldedRanges = new ProgramRanges(folded);
  // A checked program computes with f64.
  const { checkProofs: checked } = controls;
  const divided = (fn: IrFunction): IrFunction => {
    const integers = foldedRanges.rangesOf(fn);
    const next = divideIntegers(mathOfIntegers(fn, integers), integers);
    return next === fn ? fn : hygiene(next);
  };
  const functions = checked ? folded : mapArray(folded, divided);
  const ranges = functions === folded ? foldedRanges : new ProgramRanges(functions);
  const widened = (fn: IrFunction) => (checked ? fn : hygiene(widenIntegers(fn, ranges)));
  const numbered = checked ? checkProofs : narrowIntegers;
  const optimized = numbered(functions, ranges).map((fn) => {
    const leadsBack = reentryOf(fn);
    const single = afterInlining(staticArrays(widened(unrolled(fn)), leadsBack, allocations));
    return finished(unfoldRecursion(single, recursionLevels, leadsBack, allocations));
  });
  const ir = { ...inlined, ...tagged.module, functions: optimized };
  assertPreparedIrProgramPopulation({ inventory: input.inventory, ir, derivedUnits });
  for (const fn of ir.functions) {
    analyzeEncoding(fn, allocations);
    if (controls.ownership || controls.escape) {
      const ownership = analyzeOwnership(fn, allocations);
      if (controls.escape) analyzeEscape(fn, allocations, ownership);
    }
  }
  return { ir, derivedUnits };
}
