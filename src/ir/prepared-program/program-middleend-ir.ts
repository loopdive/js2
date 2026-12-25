// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { AllocSiteRegistry } from "../alloc-registry.js";
import { preparedCallPlan, type PreparedCallHeat } from "../analysis/prepared-call-plan.js";
import { analyzeOwnership } from "../analysis/ownership.js";
import { analyzeEscape } from "../analysis/escape.js";
import { analyzeEncoding } from "../analysis/encoding.js";
import { reentryIn } from "../analysis/reentry.js";
import type { IrFunction, IrModule } from "../nodes.js";
import { branchOnOperands } from "../passes/branch-on-operands.js";
import { checkProofs } from "../passes/check-proofs.js";
import { constantFold } from "../passes/constant-fold.js";
import { foldIntoArms } from "../passes/fold-into-arms.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { projectConversion } from "../passes/project-conversion.js";
import { sinkBoxedNumbers } from "../passes/sink-boxed-numbers.js";
import { scalarizeRecords } from "../passes/scalar-records.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { gvnCore, type GvnCounters, type IrGvnMode } from "../passes/gvn-core.js";
import { deadCode } from "../passes/dead-code.js";
import { hoistInvariants } from "../passes/hoist-invariants.js";
import { slotsToValues } from "../passes/slots-to-values.js";
import { simplifyCFG } from "../passes/simplify-cfg.js";
import { inlineSmall } from "../passes/inline-small.js";
import { joinsInSlots } from "../passes/joins-in-slots.js";
import { monomorphize } from "../passes/monomorphize.js";
import { narrowIntegers } from "../passes/narrow-integers.js";
import { staticArrays } from "../passes/static-arrays.js";
import { runTaggedUnions } from "../passes/tagged-unions.js";
import { splitNumbers } from "../passes/split-numbers.js";
import { unrollAndJam } from "../passes/unroll-and-jam.js";
import { batchStringConcat } from "../passes/batch-string-concat.js";
import { stringConcatManyArityCap } from "../runtime/manifest.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { buildLimits } from "../../shared/contracts/build-preference.js";
import { verifyIrFunction } from "../verify.js";
import { assertFinalAllocProvenance } from "../verify-alloc.js";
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

/**
 * The existing hygiene round with explicit transaction-owned controls. `finished` collects the functions no pass changes
 * any more, so a later round returns them at once. One that ran out of iterations is not among them.
 */
export function runHygienePassesIr(
  fn: IrFunction,
  registry: AllocSiteRegistry | undefined,
  mode: IrGvnMode,
  counters: GvnCounters,
  finished: Set<IrFunction> = new Set(),
): IrFunction {
  let current = fn;
  for (let iteration = 0; iteration < 10 && !finished.has(current); iteration++) {
    const folded = constantFold(current, registry, "take-arm");
    const numbered = mode === "off" ? folded : gvnCore(folded, { poison: mode === "poison" }, counters);
    const next = simplifyCFG(deadCode(numbered, registry));
    if (next === current) finished.add(current);
    current = next;
  }
  return current;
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
  const validate = (fn: IrFunction): IrFunction => {
    const errors = verifyIrFunction(fn, undefined, undefined, { verifyDominanceNaive: controls.verifyDominanceNaive });
    if (errors.length)
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `${fn.unitId}: ${errors.map((error) => error.message).join("; ")}`,
      );
    if (controls.verifyIntermediateAllocations) assertFinalAllocProvenance(fn, allocations);
    return fn;
  };
  // The finished functions are always verified. The states between the passes are this pipeline's own (#7380).
  const validatesSteps =
    preparedValidationEnabled() || controls.verifyIntermediateAllocations || controls.verifyDominanceNaive;
  const validateStep = (fn: IrFunction): IrFunction => (validatesSteps ? validate(fn) : fn);
  const { jamsLoops, optimizes } = buildLimits(controls.prefer);
  // New lists: the caller froze its own ones, but not yet what they hold.
  if (!optimizes)
    return finishOptimization(
      { ...input, derivedUnits: [...input.derivedUnits] },
      withCheckedUnions({ ...input.ir, functions: input.ir.functions.map(validate) }),
      allocations,
      controls,
    );
  const finished = new Set<IrFunction>();
  const hygiene = (fn: IrFunction): IrFunction =>
    runHygienePassesIr(fn, allocations, controls.gvnMode, counters, finished);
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
  /** The number passes, over what `prepare` makes of a function. */
  const withoutBoxes = (fn: IrFunction, prepare: (fn: IrFunction) => IrFunction) =>
    nativeNumbers ? forwardBoxedNumbers(splitNumbers(prepare(fn))) : fn;
  const hygienic = input.ir.functions.map((fn) => {
    const forwarded = withoutBoxes(fn, (whole) => projectConversion(whole, "js.number.unbox"));
    const clean = hygiene(standalone ? projectConversion(forwarded, "js.value.to_boolean", nativeBoolean) : forwarded);
    return validateStep(clean);
  });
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
  const tagged = withCheckedUnions({ ...inlined, ...mono.module });
  const batch = input.policy.stringConcatMany?.batch ?? "off";
  const planned = standalone
    ? specializePreparedKindTests(tagged.functions, input.policy.booleanBoundary?.unbox === "native")
    : tagged.functions;
  const reentryOf = reentryIn(planned);
  const numbered = controls.checkProofs ? checkProofs : narrowIntegers;
  const ir = {
    ...tagged,
    functions: numbered(planned.map(foldIntoArms)).map((fn) => {
      const unrolled = hygiene(jamsLoops ? unrollAndJam(hygiene(fn)) : hygiene(fn));
      const optimized = hygiene(staticArrays(unrolled, reentryOf(fn), allocations));
      const batched =
        batch === "off"
          ? optimized
          : hygiene(batchStringConcat(optimized, allocations, stringConcatManyArityCap(batch)));
      const hoisted = hygiene(hoistInvariants(hygiene(slotsToValues(batched))));
      return validate(branchOnOperands(nativeNumbers ? sinkBoxedNumbers(hoisted) : hoisted));
    }),
  };
  return finishOptimization({ ...input, derivedUnits }, ir, allocations, controls);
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
