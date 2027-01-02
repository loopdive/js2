// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { AllocSiteRegistry } from "../alloc-registry.js";
import { preparedCallPlan, type PreparedCallHeat } from "../analysis/prepared-call-plan.js";
import { analyzeOwnership } from "../analysis/ownership.js";
import { analyzeEscape } from "../analysis/escape.js";
import { ProgramRanges } from "../analysis/program-ranges.js";
import { analyzeEncoding } from "../analysis/encoding.js";
import { callsOfProgram, reentryAmong, reentryIn } from "../analysis/reentry.js";
import { mapArray, type IrFunction, type IrInstr, type IrModule } from "../nodes.js";
import { Kind, Op } from "../packed/codes.js";
import { readingOf } from "../packed/reading.js";
import { answerElementTests } from "../passes/answer-element-tests.js";
import { callOnlyClosures } from "../passes/call-only-closures.js";
import { checkLoopBounds } from "../passes/check-loop-bounds.js";
import { checkProofs } from "../passes/check-proofs.js";
import { deadCode } from "../passes/dead-code.js";
import { describeCalls } from "../passes/describe-calls.js";
import { withSameArguments } from "../passes/same-arguments.js";
import { settleEnvironments, shareDirectEnvironments } from "../passes/direct-environments.js";
import { divideIntegers } from "../passes/divide-integers.js";
import { foldIntoArms } from "../passes/fold-into-arms.js";
import { foldProgramConstants } from "../passes/fold-program-constants.js";
import { forwardBoxedNumbers } from "../passes/forward-boxed-numbers.js";
import { numberFieldsToValues } from "../passes/slots-to-values.js";
import { scalarizeInstances } from "../passes/scalar-instances.js";
import { spareObjects } from "../passes/spare-objects.js";
import { scalarizeRecords } from "../passes/scalar-records.js";
import { hasProgramAccessors } from "../program/program-accessors.js";
import { makesUndefinedEmulation } from "../program/dynamic-undefined-emulation.js";
import { specializePreparedKindTests } from "../program/dynamic-value-chains.js";
import { type GvnCounters } from "../passes/gvn-core.js";
import { scalarArguments } from "../passes/scalar-arguments.js";
import { projectStringLengths } from "../passes/project-string-length.js";
import { callbackVersions } from "../passes/callback-versions.js";
import { constantArgumentVersions } from "../passes/constant-arguments.js";
import { guessParameters, type GuessedModule } from "../passes/guess-parameters.js";
import { wholeNumberVersions } from "../passes/whole-number-versions.js";
import { localCallbacks } from "../passes/inline-callbacks.js";
import { inlineSmall } from "../passes/inline-small.js";
import { mathOfIntegers } from "../passes/integer-math.js";
import { joinsInSlots } from "../passes/joins-in-slots.js";
import { mathToOperators } from "../passes/math-operators.js";
import { splitTestedValues } from "../passes/split-tested-values.js";
import { unfoldRecursion } from "../passes/unfold-recursion.js";
import { widenIntegers } from "../passes/widen-integers.js";
import { deferEnvironments } from "../passes/defer-environments.js";
import { divideLoops } from "../passes/divide-loops.js";
import { monomorphize } from "../passes/monomorphize.js";
import { narrowIntegers } from "../passes/narrow-integers.js";
import { readFlatStrings } from "../passes/read-flat-strings.js";
import { staticArrays } from "../passes/static-arrays.js";
import { runTaggedUnions } from "../passes/tagged-unions.js";
import { separateUsualTurns } from "../passes/usual-turns.js";
import { type BuildLimits, buildLimits } from "../../shared/contracts/build-preference.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { hasUnitReferences, withoutReplacedBodies } from "./inlined-bodies.js";
import { steadyFields } from "../passes/steady-fields.js";
import { fixedBody, optimizeRemainingBodies } from "./settled-bodies.js";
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
  const entries = input.abi.entries?.() ?? [];
  const exported = new Set<string>(entries.flatMap(({ intent }) => (intent.kind === "export" ? intent.targetId : [])));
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
  const functions = [...callOnlyClosures(input.ir.functions)];
  adoptFunctions?.(functions);
  const { truthTells, directStringIdentities } = specializeFunctions(functions, pipeline);
  const optimize = (work: IrFunction[]) =>
    optimizeAfterSpecialization(work, { ...pipeline, directStringIdentities }, truthTells);
  if (standalone && !controls.threads && !controls.checkProofs)
    optimizeRemainingBodies(
      functions,
      passes.folding.finished,
      passes.finished,
      optimize,
      input.wholeRuntime ? undefined : entries,
    );
  else optimize(functions);
  // Sharing and specialization must see declarations at entry until layouts have settled.
  if (standalone)
    replaceEach(functions, (fn) => {
      const placed = deferEnvironments(fn);
      return placed === fn ? fn : passes.validate(placed);
    });
  return finishOptimization(
    { ...input, derivedUnits: derived.records },
    { ...input.ir, functions },
    allocations,
    controls,
  );
}

function optimizeAfterSpecialization(functions: IrFunction[], pipeline: Pipeline, truthTells: boolean): void {
  const { input, standalone, controls, derived, allocations, limits, passes } = pipeline;
  const { backend } = input.policy;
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
    splitTestedValues(
      separateUsualTurns(mathToOperators(foldIntoArms(readFlatStrings(fn))), dividesLoops, allocations),
    ),
  );
  const ranges = narrowNumbers(functions, checkBounds(functions, pipeline), pipeline);
  if (limits.checksLoopBounds && backend === "linear" && standalone)
    replaceFunctions(functions, answerElementTests(functions, allocations));
  if (dividesLoops) {
    replaceFunctions(
      functions,
      divideLoops(functions, (unit) => derived.add(unit)),
    );
    // The earlier answer about a function counts, so that new functions change none about the others.
    calls = new Map([...callsOfProgram(functions), ...calls]);
  }
  finishFunctions(functions, ranges, reentryAmong(calls), pipeline);
  if (standalone)
    replaceFunctions(functions, settleEnvironments(functions, allocations, passes.validate, derived.originOf));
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
  const local = passes.beforeInliningAll(functions);
  const folded = foldProgramConstants(local, exported, passes.foldAnswers, passes.folding);
  // A constant answer can have replaced the last call to a whole tree. Avoid copying its bodies into one another.
  replaceFunctions(
    functions,
    pipeline.standalone ? withoutReplacedBodies(input, exported, local, folded, allocations) : folded,
  );
  for (const fn of functions) analyzeEncoding(fn, allocations);
  replaceFunctions(functions, withInlinedCalls(functions, pipeline));
  if (pipeline.standalone && !input.wholeRuntime) replaceFunctions(functions, steadyFields(functions));
  if (hasUnitReferences(functions)) specializeCalls(functions, pipeline);
  // (#9722) A function that emulates `undefined` is falsy, so a truth test tells nothing of the kind.
  const truthTells = !functions.some(makesUndefinedEmulation);
  const tidy = (made: readonly IrFunction[]) =>
    nativeNumbers && truthTells ? passes.withKnownNumbers(made, unboxesBooleans) : made.map(passes.hygiene);
  if (pipeline.standalone) replaceFunctions(functions, withSameArguments(functions, tidy, allocations));
  if (allowsDirectSpecialization(pipeline)) {
    const constant = constantArgumentVersions(functions, passes.hygiene, allocations);
    replaceFunctions(functions, constant.functions);
    for (const unit of constant.derivedUnits) derived.add(unit);
  }
  if (nativeNumbers && limits.guessesParameters && truthTells) {
    const guessed = guessParameters(
      functions,
      tidy,
      allowsDirectSpecialization(pipeline),
      allocations,
      pipeline.standalone
        ? (all, beforeSplit) =>
            shareDirectEnvironments(all, allocations, passes.validate, derived.originOf, beforeSplit)
        : undefined,
    );
    const whole = wholeNumberVersions(guessed.functions, exported, allocations);
    replaceFunctions(functions, whole.functions);
    for (const unit of [...guessed.derivedUnits, ...whole.derivedUnits]) derived.add(unit);
    return { truthTells, directStringIdentities: guessed.directStringIdentities };
  }
  return { truthTells };
}

function specializeCalls(functions: IrFunction[], { input, allocations, derived }: Pipeline) {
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
}

/** `functions` with small ones copied into their callers, without the records and boxes that nobody needs then. */
function withInlinedCalls(
  functions: readonly IrFunction[],
  { input, derived, exported, allocations, passes, standalone, nativeNumbers, inlineHeat }: Pipeline,
): readonly IrFunction[] {
  const copies = !!inlineHeat || hasUnitReferences(functions);
  const direct =
    copies && standalone ? callbackVersions(functions, exported, allocations, derived.originOf) : undefined;
  for (const unit of direct?.derivedUnits ?? []) derived.add(unit);
  const spared = direct ? spareObjects(direct.functions, allocations) : functions;
  const inlined = copies
    ? inlineSmall({ ...input.ir, functions: spared }, allocations, {
        rebuild: passes.rebuild,
        cfg: true,
        hotCalls: standalone && inlineHeat ? preparedCallPlan(spared, inlineHeat) : undefined,
        // Preserve the call identity used for fused WasmGC property reads.
        sharedReadBase: input.derivedUnits.find((unit) => unit.role === "runtime-support:property-read-base")?.id,
        integerPredicates: standalone,
      })
    : { functions };
  assertPreparedIrProgramPopulation({ ...input, derivedUnits: derived.records, ir: { ...input.ir, ...inlined } });
  const bodies = standalone
    ? withoutReplacedBodies(
        { ...input, derivedUnits: derived.records },
        exported,
        // A version has only calls among `spared`, and its original only ones in front of that.
        spared === functions ? functions : [...functions, ...spared],
        inlined.functions,
        allocations,
      )
    : inlined.functions;
  const expanded = standalone && copies ? localCallbacks(bodies, allocations, direct?.callbacks) : undefined;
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
  const tidyCopy = (plain: IrFunction) => passes.hygiene(withoutLocalRecords(passes.withoutBoxes(plain, joinsInSlots)));
  const tidy = passes.rebuild?.stage("after copies", tidyCopy) ?? tidyCopy;
  return (expanded?.functions ?? bodies).map((fn, index) => {
    // No records, instances or boxes. Keep normal cleanup for any newly retired slot.
    if (fn === functions[index] && fixedBody(fn)) return passes.hygiene(fn);
    const plain = withoutLocalInstances(fn);
    const next = plain === functions[index] ? passes.hygiene(withoutLocalRecords(plain)) : tidy(plain);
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

/** Only these forms can change in mathOfIntegers or divideIntegers, including in nested arms. */
function hasIntegerMath(fn: IrFunction): boolean {
  const packed = readingOf(fn);
  return packed.someRow((row) => {
    const kind = packed.kindOf(row);
    if (kind === Kind.if || kind === Kind.intrinsic) return true;
    if (kind === Kind.const) return isNegativeZero(packed.sources[row]!);
    const op = packed.operationOf(row);
    return (
      op === Op["f64.neg"] ||
      op === Op["f64.abs"] ||
      op === Op["f64.floor"] ||
      op === Op["f64.trunc"] ||
      op === Op["f64.copysign"]
    );
  });
}

/** One can be the operand of `x + -0`, which is no work for an integer. */
const isNegativeZero = (instr: IrInstr): boolean =>
  instr.kind === "const" && instr.value.kind === "f64" && Object.is(instr.value.value, -0);

/** Uses integer division and integer math where a quotient is proven. Answers whether `ranges` still hold. */
function divideNumbers(functions: IrFunction[], ranges: ProgramRanges, { passes }: Pipeline): boolean {
  let holds = true;
  replaceEach(functions, (fn) => {
    if (fn.asyncPlan || !hasIntegerMath(fn)) return fn;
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
