// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Gives a function a version for a function literal that a call passes, where a loop calls it:
 *
 *     each(list, (x) => { sum += x; })   →   each$caller(list, sum)   whose loop calls literal$called(sum, x)
 *
 * The version gets what the literal captures in place of the literal, so nothing makes a closure, and the call in its
 * loop is one that `inline-small.ts` can copy. `inline-callbacks.ts` does this for a function without a loop, which it
 * copies into its caller.
 */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { functionContents } from "../analysis/function-contents.js";
import { ofCallee } from "../analysis/known-callers.js";
import {
  literalOf,
  takesArgumentsOf,
  takesGeneralValues,
  throughCarriers,
  valueCall,
} from "../analysis/value-calls.js";
import { readsCallFrame } from "../core/closure-invocation-callables.js";
import { calledIntrinsic, forEachBodyInstruction, forEachInLoops } from "../core/node-questions.js";
import { type AllocSiteId, directUses, type IrInstrClosureNew } from "../core/nodes.js";
import { closureSignatureEquals, irTypeEquals } from "../core/types.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import {
  collectTerminatorUses,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrParam,
  type IrValueId,
} from "../nodes.js";
import {
  canHaveVersions,
  refTo,
  type Version,
  versionBody,
  versionOf,
  versionProvenance,
  type VersionedFunctions,
} from "./function-versions.js";
import { NewValues } from "./new-values.js";
import { rewriteBlocks } from "./rewriting.js";

/** How many literals a function has versions for: each is a copy of the whole function. */
const MAX_VERSIONS = 8;

/** A call that passes a new closure for the parameter at `position` of `helper`. */
interface Passing {
  readonly call: IrInstrCall;
  readonly helper: IrFunction;
  readonly position: number;
  readonly creation: IrInstrClosureNew;
  readonly literal: Version;
}

/** The names that a function has for a parameter. */
type Called = ReadonlySet<IrValueId>;

interface VersionsForCallbacks extends VersionedFunctions {
  /** The closures that may have lost their last use. */
  readonly callbacks: Set<AllocSiteId>;
}

export function callbackVersions(functions: readonly IrFunction[], registry: AllocSiteRegistry): VersionsForCallbacks {
  const units = new Map(functions.map((fn) => [fn.unitId, fn]));
  const calledIn = new Map<IrFunction, readonly (Called | undefined)[]>();
  const calledParameters = (fn: IrFunction) => {
    // A closure's own function gets its captures from its first parameter.
    const isEligible = () => !fn.closureSubtype && canHaveVersions(fn);
    if (!calledIn.has(fn)) calledIn.set(fn, isEligible() ? fn.params.map((param) => calledAs(param, fn)) : []);
    return calledIn.get(fn)!;
  };
  const passings = new Map<IrInstr, Passing>();
  const literals = new Set<IrUnitId>();
  const versions = new Map<IrFunction, number>();
  for (const fn of functions)
    for (const passing of passingsIn(fn, units, calledParameters)) {
      // A literal in a body that was copied has more than one place.
      if (literals.has(passing.literal.fn.unitId)) continue;
      const count = versions.get(passing.helper) ?? 0;
      if (count === MAX_VERSIONS) continue;
      versions.set(passing.helper, count + 1);
      literals.add(passing.literal.fn.unitId);
      passings.set(passing.call, passing);
    }
  const callbacks = new Set<AllocSiteId>();
  if (passings.size === 0) return { functions, derivedUnits: [], callbacks };
  const made: IrFunction[] = [];
  const derivedUnits: IrDerivedUnitProvenance[] = [];
  const direct = (passing: Passing): IrInstrCall => {
    const { call, helper, position, creation, literal } = passing;
    const [called, caller] = [versionOfLiteral(passing, "called"), versionOfLiteral(passing, "caller")];
    derivedUnits.push(called, caller);
    if (creation.alloc !== undefined) callbacks.add(creation.alloc);
    made.push(versionBody(literal.body, called, "called", registry));
    made.push(
      callingDirectly(
        passing,
        called,
        versionBody(helper, caller, "caller", registry),
        calledIn.get(helper)![position]!,
      ),
    );
    const captured = literal.captures.map(({ index }) => creation.captures[index]!);
    return { ...call, target: refTo(helper, caller, "caller"), args: replacedAt(call.args, position, captured) };
  };
  const changed = functions.map((fn) => {
    if (
      !functionContents(fn)
        .ofKind("call")
        .some((call) => passings.has(call))
    )
      return fn;
    const blocks = rewriteBlocks(fn, (instr, out) => {
      const passing = passings.get(instr);
      out.push(passing ? direct(passing) : instr);
    });
    return { ...fn, blocks };
  });
  return { functions: [...changed, ...made], derivedUnits, callbacks };
}

const versionOfLiteral = ({ literal }: Passing, version: "called" | "caller") =>
  versionProvenance(literal.fn.unitId, version);

function passingsIn(
  fn: IrFunction,
  units: ReadonlyMap<IrUnitId, IrFunction>,
  calledParameters: (fn: IrFunction) => readonly (Called | undefined)[],
): readonly Passing[] {
  const contents = functionContents(fn);
  const closures = new Map(contents.ofKind("closure.new").map((creation) => [creation.result!, creation]));
  if (closures.size === 0) return [];
  throughCarriers(fn, closures);
  return contents.ofKind("call").flatMap((call) => {
    const helper = call.args.some((value) => closures.has(value)) ? ofCallee(units, call) : undefined;
    if (!helper) return [];
    const ofPosition = (called: Called | undefined, position: number): Passing[] => {
      const creation = closures.get(call.args[position]!);
      const literal = called && creation && literalOf(creation, units);
      if (!literal || !acceptsCalls(literal, creation, helper, called)) return [];
      const version = withoutClosure(literal, creation);
      return version ? [{ call, helper, position, creation, literal: version }] : [];
    };
    return calledParameters(helper).flatMap(ofPosition).slice(0, 1);
  });
}

const replacedAt = <T>(list: readonly T[], position: number, by: readonly T[]): readonly T[] =>
  list.flatMap((each, at) => (at === position ? by : [each]));

/** `literal`, which `creation` makes, with its captures as parameters. */
function withoutClosure(literal: IrFunction, creation: IrInstrClosureNew): Version | undefined {
  const calls = functionContents(literal).ofKind("call");
  if (!canHaveVersions(literal) || calls.some((call) => readsCallFrame(calledIntrinsic(call) ?? ""))) return undefined;
  const version = versionOf(literal, new Map());
  const hasFields = version?.captures.every(({ index, resultType }) =>
    irTypeEquals(creation.captureFieldTypes[index]!, resultType!),
  );
  return hasFields ? version : undefined;
}

/** Whether `instr` calls one of the values `names`. */
function callsOneOf(names: { has(value: IrValueId): boolean }, instr: IrInstr): boolean {
  const call = valueCall(instr);
  return call !== undefined && names.has(call.callee);
}

/** The names of the parameter `value` in `fn`, if all that happens to it are calls, and a loop has one of them. */
function calledAs({ value }: IrParam, fn: IrFunction): Called | undefined {
  const names = throughCarriers(fn, new Map([[value, value]]));
  const isCall = (instr: IrInstr) => callsOneOf(names, instr);
  const isNamed = (used: IrValueId) => names.has(used);
  let escapes = fn.blocks.some((block) => collectTerminatorUses(block).some(isNamed));
  forEachBodyInstruction(fn, (instr) => {
    if (instr.result !== null && names.has(instr.result)) return;
    escapes ||= directUses(instr).filter(isNamed).length > (isCall(instr) ? 1 : 0);
  });
  if (escapes) return undefined;
  let isCalled = false;
  forEachInLoops(fn, (instr) => (isCalled ||= isCall(instr)));
  return isCalled ? new Set(names.keys()) : undefined;
}

/** Whether `literal` takes the calls of `names` in `fn` as they are: by its signature, or with enough general values. */
function acceptsCalls(literal: IrFunction, creation: IrInstrClosureNew, fn: IrFunction, names: Called): boolean {
  const contents = functionContents(fn);
  const bySignature = contents.ofKind("coerce.to_externref").every(({ result, resultType }) => {
    const isFunction = resultType?.kind === "callable" || resultType?.kind === "closure";
    return !names.has(result!) || !isFunction || closureSignatureEquals(resultType.signature, creation.signature);
  });
  const found = contents.ofKind("call").filter((call) => callsOneOf(names, call));
  const takesFound = (call: IrInstr) => takesGeneralValues(literal) && takesArgumentsOf(valueCall(call)!, creation);
  return bySignature && found.every(takesFound);
}

/** `copy` of the helper, which gets the captures and calls the literal itself. */
function callingDirectly(
  { position, literal }: Passing,
  called: IrDerivedUnitProvenance,
  copy: IrFunction,
  names: Called,
): IrFunction {
  const fresh = new NewValues(copy.valueCount);
  const captured = literal.captures.map(
    ({ index }, at): IrParam => ({ ...literal.body.params[at]!, name: `capture${index}`, value: fresh.next() }),
  );
  const target = refTo(literal.fn, called, "called");
  const blocks = rewriteBlocks(copy, (instr, out) => {
    if (instr.result !== null && names.has(instr.result)) return;
    const call = valueCall(instr);
    if (!call || !names.has(call.callee)) return void out.push(instr);
    const args = [...captured.map(({ value }) => value), ...call.args.slice(0, literal.fn.params.length - 1)];
    const { result, resultType, site } = instr;
    out.push({ kind: "call", target, args, result, resultType, site });
  });
  return { ...copy, params: replacedAt(copy.params, position, captured), blocks, valueCount: fresh.valueCount };
}
