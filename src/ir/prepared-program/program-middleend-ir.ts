// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { AllocSiteRegistry } from "../alloc-registry.js";
import { preparedCallPlan, type PreparedCallHeat } from "../analysis/prepared-call-plan.js";
import { analyzeOwnership } from "../analysis/ownership.js";
import { analyzeEscape } from "../analysis/escape.js";
import { ProgramRanges } from "../analysis/program-ranges.js";
import { analyzeEncoding } from "../analysis/encoding.js";
import { callsOfProgram, reentryAmong, reentryIn } from "../analysis/reentry.js";
import { mapArray, type IrFunction, type IrModule } from "../nodes.js";
import { checkLoopBounds } from "../passes/check-loop-bounds.js";
import { checkProofs } from "../passes/check-proofs.js";
import { deadCode } from "../passes/dead-code.js";
import { describeCalls } from "../passes/describe-calls.js";
import { shareDirectEnvironments } from "../passes/direct-environments.js";
import { divideIntegers } from "../passes/divide-integers.js";
import { foldIntoArms } from "../passes/fold-into-arms.js";
import { foldProgramConstants } from "../passes/fold-program-constants.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { numberFieldsToValues } from "../passes/slots-to-values.js";
import { scalarizeInstances } from "../passes/scalar-instances.js";
import { scalarizeRecords } from "../passes/scalar-records.js";
import { hasProgramAccessors } from "../program/program-accessors.js";
import { makesUndefinedEmulation } from "../program/dynamic-undefined-emulation.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { type GvnCounters } from "../passes/gvn-core.js";
import { scalarArguments } from "../passes/scalar-arguments.js";
import { projectStringLengths } from "../passes/project-string-length.js";
import { guessParameters, type GuessedModule } from "../passes/guess-parameters.js";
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
import { type BuildLimits, buildLimits } from "../../shared/contracts/build-preference.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { functionPasses } from "./function-passes.js";
import { type LinearLoopSteps, type TellLinearOnlyStep, tellLinearOnlyLoops } from "./linear-only-steps.js";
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

/** What the stages below know beside the functions. */
interface Pipeline {
  readonly directStringIdentities?: GuessedModule["directStringIdentities"];
  readonly input: PreparedIrProgramProducerInput;
  readonly derived: DerivedUnits;
  readonly allocations: AllocSiteRegistry;
  readonly controls: IrPreparationControls;
  readonly limits: BuildLimits;
  readonly passes: ReturnType<typeof functionPasses>;
  readonly standalone: boolean;
  readonly nativeNumbers: boolean;
  readonly nativeBoolean: boolean;
  readonly unboxesBooleans: boolean;
  readonly exported: ReadonlySet<string>;
  readonly inlineHeat?: PreparedCallHeat;
  readonly linearLoopSteps: LinearLoopSteps;
  readonly tellLinearOnlyStep?: TellLinearOnlyStep;
}

export function optimizePreparedIrProgramIr(
  input: PreparedIrProgramProducerInput,
  allocations: AllocSiteRegistry,
  controls: IrPreparationControls,
  counters: GvnCounters,
  runtimePolicies: readonly PreparedIrProgramProducerInput["policy"][] = [input.policy],
  inlineHeat?: PreparedCallHeat,
  /** Gives the private draft of the preparation the list that the stages work on, in the place of the input list. */
  adoptFunctions?: (functions: readonly IrFunction[]) => void,
  tellLinearOnlyStep?: TellLinearOnlyStep,
): IrProgramOptimizationResult {
  assertPreparedIrProgramPopulation(input);
  const { backend, target, numberBoundary } = input.policy;
  // All projections share one optimized IR. Typed options require a unique backend/target pair per policy.
  const standalone = runtimePolicies.length === 1 && target === "standalone";
  const nativeNumbers = standalone && numberBoundary?.box === "native" && numberBoundary.unbox === "native";
  // js.value.to_boolean is native on standalone and does not require js.boolean.unbox.
  const nativeBoolean = input.policy.booleanBoundary?.box === "native";
  const limits = buildLimits(controls.prefer);
  const { gvnMode, verifyDominanceNaive, verifyIntermediateAllocations } = controls;
  const linearLoopSteps: LinearLoopSteps = {
    widensLoops: limits.groupsIterations && standalone && controls.laneWidth !== "open",
    searchesInRuns: true,
  };
  const passes = functionPasses(
    {
      standalone,
      nativeNumbers,
      nativeBoolean,
      gvnMode,
      groupsIterations: limits.groupsIterations,
      ...(backend === "linear" ? linearLoopSteps : { widensLoops: false, searchesInRuns: false }),
      bulkElements: limits.groupsIterations ? BULK_ELEMENTS[backend] : undefined,
      batch: input.policy.stringConcatMany?.batch ?? "off",
      verifyDominanceNaive,
      verifyIntermediateAllocations,
      // The finished functions are always verified. The states between the passes are this pipeline's own (#7380).
      validatesSteps: preparedValidationEnabled() || verifyIntermediateAllocations || verifyDominanceNaive,
    },
    { allocations, counters, finished: new WeakSet() },
  );
  // New lists: the caller froze its own ones, but not yet what they hold. Lowering makes a value where it is used, so one
  // that only a dead value uses would be lost with its effects.
  if (!limits.optimizes)
    return finishOptimization(
      { ...input, derivedUnits: [...input.derivedUnits] },
      withCheckedUnions({
        ...input.ir,
        functions: input.ir.functions.map((fn) => passes.validate(deadCode(fn, allocations))),
      }),
      allocations,
      controls,
    );
  const exported = new Set<string>(
    (input.abi.entries?.() ?? []).flatMap(({ intent }) => (intent.kind === "export" ? intent.targetId : [])),
  );
  const derived = new DerivedUnits(input);
  const pipeline: Pipeline = {
    input,
    derived,
    allocations,
    controls,
    limits,
    passes,
    standalone,
    nativeNumbers,
    nativeBoolean,
    unboxesBooleans: input.policy.booleanBoundary?.unbox === "native",
    exported,
    inlineHeat,
    linearLoopSteps,
    tellLinearOnlyStep,
  };
  // (#9931) One list, in which every stage puts its functions in the place of those it got. A list for each stage would
  // hold all versions of the program until the last one is done, which was more than half of a large compile's memory.
  const functions = [...input.ir.functions];
  adoptFunctions?.(functions);
  const { truthTells, directStringIdentities } = specializeFunctions(functions, pipeline);
  if (standalone)
    replaceFunctions(
      functions,
      describeCalls(functions, {
        hasAllClosures: !input.wholeRuntime,
        hasAccessors: input.wholeRuntime || hasProgramAccessors(functions),
      }),
    );
  const ir = withCheckedUnions({ ...input.ir, functions });
  replaceFunctions(functions, ir.functions);
  if (standalone && truthTells)
    replaceFunctions(functions, specializePreparedKindTests(functions, pipeline.unboxesBooleans));
  let calls = callsOfProgram(functions);
  const dividesLoops = controls.threads === true && backend === "linear" && standalone;
  // The tests of a copy bound its variables too, so it is made before the tested values are split.
  replaceEach(functions, (fn) =>
    splitTestedValues(separateUsualTurns(mathToOperators(foldIntoArms(readFlatStrings(fn))), dividesLoops)),
  );
  const ranges = narrowNumbers(functions, checkBounds(functions, pipeline), pipeline);
  if (dividesLoops) {
    replaceFunctions(
      functions,
      divideLoops(functions, (unit) => derived.add(unit)),
    );
    // The earlier answer about a function counts, so that new functions change none about the others.
    calls = new Map([...callsOfProgram(functions), ...calls]);
  }
  finishFunctions(functions, ranges, reentryAmong(calls), { ...pipeline, directStringIdentities });
  if (standalone) replaceFunctions(functions, shareDirectEnvironments(functions, allocations, passes.validate));
  return finishOptimization({ ...input, derivedUnits: derived.records }, { ...ir, functions }, allocations, controls);
}

/** Puts `next` into `functions` in the place of what it holds. */
function replaceFunctions(functions: IrFunction[], next: readonly IrFunction[]): void {
  functions.length = next.length;
  next.forEach((fn, index) => (functions[index] = fn));
}

/**
 * Copies functions into their callers and gives them versions for what they are called with. Answers whether a truth
 * test tells the kind of a value.
 */
function specializeFunctions(functions: IrFunction[], pipeline: Pipeline) {
  const { input, derived, allocations, limits, passes, nativeNumbers, unboxesBooleans, exported } = pipeline;
  replaceFunctions(functions, foldProgramConstants(functions.map(passes.beforeInlining), exported, passes.foldAnswers));
  for (const fn of functions) analyzeEncoding(fn, allocations);
  replaceFunctions(functions, withInlinedCalls(functions, pipeline));
  const { module, cloneUnitProvenance, cloneOrigins, cloneSignatures } = monomorphize(
    { ...input.ir, functions },
    allocations,
  );
  for (const [unitId, record] of cloneUnitProvenance)
    if (record.id !== unitId || cloneOrigins.get(unitId) !== record.parentId || !cloneSignatures.has(unitId))
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `monomorphization clone ${unitId} has contradictory provenance`,
      );
  replaceFunctions(functions, module.functions);
  for (const unit of cloneUnitProvenance.values()) derived.add(unit);
  // (#9722) A function that emulates `undefined` is falsy, so a truth test tells nothing of the kind.
  const truthTells = !functions.some(makesUndefinedEmulation);
  if (nativeNumbers && limits.guessesParameters && truthTells) {
    const tidy = (made: readonly IrFunction[]) => passes.withKnownNumbers(made, unboxesBooleans);
    const guessed = guessParameters(functions, tidy, allowsDirectSpecialization(pipeline), allocations);
    replaceFunctions(functions, guessed.functions);
    for (const unit of guessed.derivedUnits) derived.add(unit);
    return { truthTells, directStringIdentities: guessed.directStringIdentities };
  }
  return { truthTells };
}

/** `functions` with small ones copied into their callers, without the records and boxes that nobody needs then. */
function withInlinedCalls(
  functions: readonly IrFunction[],
  { input, allocations, passes, standalone, nativeNumbers, inlineHeat }: Pipeline,
): readonly IrFunction[] {
  const inlined = inlineSmall({ ...input.ir, functions }, allocations, {
    cfg: true,
    hotCalls: standalone && inlineHeat ? preparedCallPlan(functions, inlineHeat) : undefined,
    // Preserve the call identity used for fused WasmGC property reads.
    sharedReadBase: input.derivedUnits.find((unit) => unit.role === "runtime-support:property-read-base")?.id,
    integerPredicates: standalone,
  });
  assertPreparedIrProgramPopulation({ ...input, ir: { ...input.ir, ...inlined } });
  const expanded = standalone ? localCallbacks(inlined.functions, allocations) : undefined;
  const queries = new Map(
    functions.flatMap((fn) => (fn.literalFieldQuery ? [[fn.unitId, fn.literalFieldQuery] as const] : [])),
  );
  // A number stored into a field of a record that is gone needs no box.
  const withoutLocalRecords = (fn: IrFunction): IrFunction => {
    const scalar = scalarizeRecords(fn, standalone, expanded?.callbacks, queries);
    if (scalar === fn || !nativeNumbers) return scalar;
    return forwardBoxedNumbers(numberFieldsToValues(scalar, fn.slots?.length ?? 0));
  };
  /** An instance in a field of another one is local once that one is gone. */
  const withoutLocalInstances = (fn: IrFunction): IrFunction => {
    const scalar = scalarizeInstances(fn, allocations);
    return scalar === fn ? fn : withoutLocalInstances(passes.hygiene(scalar));
  };
  return (expanded?.functions ?? inlined.functions).map((fn, index) => {
    const plain = withoutLocalInstances(fn);
    const whole = plain === functions[index] ? plain : passes.withoutBoxes(plain, joinsInSlots);
    const next = passes.hygiene(withoutLocalRecords(whole));
    return next === functions[index] ? next : passes.validateStep(next);
  });
}

/** Gives each function its successor. The old one is free before the next is made. */
function replaceEach(functions: IrFunction[], next: (fn: IrFunction) => IrFunction): void {
  functions.forEach((fn, index) => (functions[index] = next(fn)));
}

/** Copies the loops that gain integers by a check of their bounds. Answers the ranges, if any that still hold. */
function checkBounds(
  functions: IrFunction[],
  { allocations, exported, limits, standalone }: Pipeline,
): ProgramRanges | undefined {
  if (!limits.checksLoopBounds) return undefined;
  const ranges = new ProgramRanges(functions, exported);
  let holds = true;
  replaceEach(functions, (fn) => {
    const next = checkLoopBounds(fn, (copied) => ranges.rangesOf(copied), allocations, standalone);
    holds &&= next === fn;
    return next;
  });
  return holds ? ranges : undefined;
}

/**
 * Computes numbers that are proven to be integers as such, or checks the proofs in a program that is to keep f64. Answers
 * what is known of the places of the program. `known` are the ranges of `functions`, if there are any yet.
 */
function narrowNumbers(functions: IrFunction[], known: ProgramRanges | undefined, pipeline: Pipeline): ProgramRanges {
  const { controls, exported } = pipeline;
  const isChecked = controls.checkProofs;
  const integers = known ?? new ProgramRanges(functions, exported);
  const ranges =
    isChecked || divideNumbers(functions, integers, pipeline) ? integers : new ProgramRanges(functions, exported);
  replaceFunctions(functions, (isChecked ? checkProofs : narrowIntegers)(functions, ranges));
  return ranges;
}

/** Uses integer division and integer math where a quotient is proven. Answers whether `ranges` still hold. */
function divideNumbers(functions: IrFunction[], ranges: ProgramRanges, { passes }: Pipeline): boolean {
  let holds = true;
  replaceEach(functions, (fn) => {
    if (fn.asyncPlan) return fn;
    const integers = ranges.rangesOf(fn);
    const next = passes.cleanedAfter(fn, (packed) => {
      // Division reads the original operands. Forward integer identities in the new divisions too.
      const divided = divideIntegers(packed, integers);
      return mathOfIntegers(packed, integers) || divided;
    });
    holds &&= next === fn;
    return next;
  });
  return holds;
}

/** The passes that need no other function of the program, but for what `ranges` and `reentryOf` know of it. */
function finishFunctions(
  functions: IrFunction[],
  ranges: ProgramRanges,
  reentryOfThem: ReturnType<typeof reentryAmong>,
  pipeline: Pipeline,
): void {
  const { allocations, controls, limits, passes, linearLoopSteps, tellLinearOnlyStep } = pipeline;
  const { hygiene, cleanedAfter, unrolled, afterInlining, finished } = passes;
  const widened = (fn: IrFunction) => (controls.checkProofs ? fn : hygiene(widenIntegers(fn, ranges, cleanedAfter)));
  replaceEach(functions, (fn) => widened(unrolled(fn)));
  const reentryOf = specializeDirectCalls(functions, pipeline) ? reentryIn(functions) : reentryOfThem;
  replaceEach(functions, (fn) => {
    const leadsBack = reentryOf(fn);
    const flat = staticArrays(fn, leadsBack, allocations);
    if (tellLinearOnlyStep) tellLinearOnlyLoops(flat, linearLoopSteps, tellLinearOnlyStep);
    const single = afterInlining(flat);
    return finished(unfoldRecursion(single, limits.recursionLevels, leadsBack, allocations));
  });
}

const allowsDirectSpecialization = ({ standalone, nativeBoolean, limits }: Pipeline) =>
  standalone && nativeBoolean && !limits.shrinks;

/**
 * Folded kind tests expose length-only uses before append batching. Specialize the resulting calls
 * too, so counting a string need not allocate an arguments vector. Recompute reentry once for both.
 */
function specializeDirectCalls(functions: IrFunction[], pipeline: Pipeline): boolean {
  if (!allowsDirectSpecialization(pipeline)) return false;
  const { derived, allocations, limits, directStringIdentities } = pipeline;
  const projected = projectStringLengths(functions, allocations, limits.lengthVersionValues);
  const scalar = scalarArguments(projected.functions, allocations, directStringIdentities);
  if (scalar.functions === functions) return false;
  replaceFunctions(functions, scalar.functions);
  for (const unit of projected.derivedUnits) derived.add(unit);
  for (const unit of scalar.derivedUnits) derived.add(unit);
  return true;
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
