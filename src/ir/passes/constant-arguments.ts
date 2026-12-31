// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10748) Gives a function a version for the constant numbers that a call passes, where a loop has less to do with them:
 *
 *     solve(x, 1)   →   solve$constant(x, 1)   whose loop computes `sum` instead of `sum * scale`
 *
 * All other calls keep the function as it is.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { calledUnit, calls } from "../analysis/parameter-guesses.js";
import { forEachBodyInstruction, forEachLoop } from "../core/node-questions.js";
import { asVal } from "../core/types.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import {
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../nodes.js";
import { retireAllocsOf } from "./alloc-discipline.js";
import {
  canHaveVersions,
  definingFirst,
  refTo,
  versionBody,
  versionProvenance,
  type VersionedFunctions,
} from "./function-versions.js";
import { F64, NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";

/** The constants among the arguments of a call, by their positions. */
type Constants = ReadonlyMap<number, number>;

interface ConstantVersion {
  readonly fn: IrFunction;
  readonly constants: Constants;
  readonly provenance: IrDerivedUnitProvenance;
  readonly body: IrFunction;
}

/** Folds what is constant in a function, and drops what nothing needs then. */
type Tidy = (fn: IrFunction) => IrFunction;

/** How many different constants are tried for each function. */
const MAX_TRIALS = 4;

/** `functions` are all of the program, and `tidy` left each of them. */
export function constantArgumentVersions(
  functions: readonly IrFunction[],
  tidy: Tidy,
  registry?: AllocSiteRegistry,
): VersionedFunctions {
  const candidates = new Map(functions.filter(isCandidate).map((fn) => [fn.unitId, fn]));
  const versions = new Map<IrUnitId, ConstantVersion>();
  for (const [unitId, trials] of constantsPassed(functions, candidates))
    for (const constants of trials.values()) {
      const version = versionFor(candidates.get(unitId)!, constants, tidy, registry);
      if (!version) continue;
      versions.set(unitId, version);
      break;
    }
  if (versions.size === 0) return { functions, derivedUnits: [] };
  const made = [...versions.values()];
  return {
    functions: [...functions.map((fn) => withVersionsCalled(fn, versions)), ...made.map(({ body }) => body)],
    derivedUnits: made.map(({ provenance }) => provenance),
  };
}

const isCandidate = (fn: IrFunction): boolean =>
  fn.params.some(({ type }) => asVal(type)?.kind === "f64") && valuesOfLoops(fn).length > 0 && canHaveVersions(fn);

/** The different constants that calls pass to each candidate. */
function constantsPassed(
  functions: readonly IrFunction[],
  candidates: ReadonlyMap<IrUnitId, IrFunction>,
): ReadonlyMap<IrUnitId, ReadonlyMap<string, Constants>> {
  const passed = new Map<IrUnitId, Map<string, Constants>>();
  for (const fn of functions) {
    if (!calls(fn, (unitId) => candidates.has(unitId))) continue;
    const constantsOf = constantArguments(fn);
    forEachBodyInstruction(fn, (instr) => {
      const callee = calledUnit(instr);
      if (callee === undefined || !candidates.has(callee)) return;
      const constants = constantsOf(instr as IrInstrCall);
      const trials = passed.get(callee) ?? new Map<string, Constants>();
      passed.set(callee, trials);
      if (constants.size > 0 && trials.size < MAX_TRIALS) trials.set(keyOf(constants), constants);
    });
  }
  return passed;
}

/** Tells the constants among the arguments of a call in `caller`. */
function constantArguments(caller: IrFunction): (call: IrInstrCall) => Constants {
  const numbers = new Map<IrValueId, number>();
  forEachBodyInstruction(caller, (instr) => {
    if (instr.kind === "const" && instr.value.kind === "f64") numbers.set(instr.result!, instr.value.value);
  });
  return ({ args }) =>
    new Map(args.flatMap((value, position) => (numbers.has(value) ? [[position, numbers.get(value)!] as const] : [])));
}

const keyOf = (constants: Constants): string =>
  [...constants].map(([position, value]) => `${position}:${Object.is(value, -0) ? "-0" : value}`).join();

/** The version of `fn` for `constants`, or undefined where its loops do as much as before. */
function versionFor(
  fn: IrFunction,
  constants: Constants,
  tidy: Tidy,
  registry: AllocSiteRegistry | undefined,
): ConstantVersion | undefined {
  const provenance = versionProvenance(fn.unitId, "constant");
  const copy = versionBody(fn, provenance, "constant", registry);
  const [entry, ...others] = copy.blocks;
  const { site } = entry!.instrs[0] ?? {};
  const fresh = new NewValues(copy.valueCount);
  const made: IrInstr[] = [];
  // The signature stays, as the environment of a closure names it. Nothing reads these parameters any more.
  const params = fn.params.map((param, position) => {
    const value = constants.get(position);
    if (value === undefined) return param;
    made.push({ kind: "const", value: { kind: "f64", value }, result: param.value, resultType: F64, site });
    return { ...param, value: fresh.next() };
  });
  const blocks = [definingFirst(entry!, made), ...others];
  const body = tidy({ ...copy, params, blocks, valueCount: fresh.valueCount });
  if (hasShorterLoop(fn, body)) return { fn, constants, provenance, body };
  retireAllocsOf(body, registry);
  return undefined;
}

/** Whether a loop of `fn` lacks something in `body`. One that is gone altogether is no gain: nothing ran it. */
function hasShorterLoop(fn: IrFunction, body: IrFunction): boolean {
  const left = new Set(valuesOfLoops(body).flat());
  return valuesOfLoops(fn).some((values) => {
    const kept = values.filter((value) => left.has(value)).length;
    return kept > 0 && kept < values.length;
  });
}

/** What the instructions in each outermost loop define. */
function valuesOfLoops(fn: IrFunction): readonly (readonly IrValueId[])[] {
  const loops: IrValueId[][] = [];
  forEachLoop(fn, (loop) => {
    const values: IrValueId[] = [];
    const define = ({ result }: IrInstr): void => {
      if (result !== null) values.push(result);
    };
    forEachNestedBuffer(loop, (buffer) => buffer.forEach((nested) => forEachInstrDeep(nested, define)));
    loops.push(values);
  });
  return loops;
}

function withVersionsCalled(caller: IrFunction, versions: ReadonlyMap<IrUnitId, ConstantVersion>): IrFunction {
  if (!calls(caller, (unitId) => versions.has(unitId))) return caller;
  const constantsOf = constantArguments(caller);
  const blocks = rewriteBlocks(caller, (instr, out) => {
    const version = versions.get(calledUnit(instr)!);
    const isFor = version && includes(constantsOf(instr as IrInstrCall), version.constants);
    out.push(isFor ? { ...(instr as IrInstrCall), target: refTo(version.fn, version.provenance, "constant") } : instr);
  });
  return { ...caller, blocks };
}

const includes = (given: Constants, wanted: Constants): boolean =>
  [...wanted].every(([position, value]) => Object.is(given.get(position), value));
