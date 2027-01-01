// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10912) A parameter that gets the same constant from every call is that constant:
 *
 *     function search(list, key, from) { let low = from ?? 0; … }   // all calls are search(list, key)
 *
 * The signature stays, as the environment of a closure names it, and a parameter that nothing reads costs nothing.
 */
import { forkAllocInInstr, type AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { functionsWithKnownCallers, ofCallee } from "../analysis/known-callers.js";
import { functionContents } from "../analysis/function-contents.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import type { IrUnitId } from "../identity.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import { mapArray, type IrFunction, type IrInstr, type IrValueId } from "../nodes.js";
import { canRedefineParameters, redefiningParameters } from "./function-versions.js";

/** The instructions that make a constant, each from the one in front of it. */
interface Constant {
  readonly key: string;
  readonly made: readonly IrInstr[];
}

/** What a parameter gets: `undefined` as long as no call was seen, and `null` where the calls differ. */
type Passed = Constant | null | undefined;

interface Edge {
  /** Where the callee keeps what its parameters get. */
  readonly into: Passed[];
  readonly position: number;
  /** What the call passes, now that more may be known of the parameters of its caller. */
  readonly passed: () => Passed;
}

/** `functions` are all of the program, and `tidy` folds what is constant in one of them. */
export function withSameArguments(
  functions: readonly IrFunction[],
  tidy: (changed: readonly IrFunction[]) => readonly IrFunction[],
  registry: AllocSiteRegistry,
): readonly IrFunction[] {
  const callees = functionsWithKnownCallers(functions);
  const passed = new Map<IrUnitId, Passed[]>();
  for (const [unit, { params }] of callees) passed.set(unit, new Array<Passed>(params.length).fill(undefined));
  const edges = functions.flatMap((fn) => edgesFrom(fn, passed));
  for (let isOpen = true; isOpen; ) {
    isOpen = false;
    for (const { into, position, passed } of edges) {
      const [known, next] = [into[position], passed()];
      if (known === null || next === undefined || (known && next?.key === known.key)) continue;
      into[position] = known === undefined ? next : null;
      isOpen = true;
    }
  }
  const changed = [...callees.values()].flatMap((fn) => {
    const constants = passed.get(fn.unitId)!.flatMap((each, position) => (each ? [[position, each] as const] : []));
    return constants.length && canRedefineParameters(fn) ? [withConstants(fn, new Map(constants), registry)] : [];
  });
  const tidied = new Map(tidy(changed).map((fn) => [fn.unitId, fn]));
  return mapArray(functions, (fn) => tidied.get(fn.unitId) ?? fn);
}

function edgesFrom(fn: IrFunction, passed: ReadonlyMap<IrUnitId, Passed[]>): Edge[] {
  const own = passed.get(fn.unitId);
  const positions = new Map(fn.params.map(({ value }, position) => [value, position]));
  const definitions = definitionsOf(fn);
  return functionContents(fn)
    .ofKind("call")
    .flatMap((call) => {
      const into = ofCallee(passed, call);
      if (!into) return [];
      return call.args.map((value, position): Edge => {
        const parameter = positions.get(value);
        if (parameter !== undefined) return { into, position, passed: () => (own ? own[parameter] : null) };
        const constant = constantOf(value, definitions);
        return { into, position, passed: () => constant };
      });
    });
}

/** The constant `value`: a literal, or one as a general value. */
function constantOf(value: IrValueId, definitions: IrDefinitions): Constant | null {
  const made: IrInstr[] = [];
  for (let at: IrValueId | undefined = value; at !== undefined; ) {
    const instr = definitions.get(at);
    if (!instr) return null;
    made.unshift(instr);
    at = undefined;
    if (instr.kind === "coerce.to_externref") at = instr.value;
    else if (instr.kind === "intrinsic" && BOXES.has(instr.id)) at = instr.args[0];
    else if (!isLiteral(instr)) return null;
  }
  return { key: JSON.stringify(made.map(keyOf)), made };
}

const BOXES: ReadonlySet<string> = new Set(["js.number.box", "js.boolean.box"]);

const isLiteral = (instr: IrInstr): boolean =>
  instr.kind === "const" ||
  (instr.kind === "string.const" && !instr.message) ||
  (instr.kind === "intrinsic" && instr.id === "js.value.undefined" && !instr.provider);

/** What tells one constant from another. JSON has no `-0` and no NaN. */
function keyOf(instr: IrInstr): unknown {
  if (instr.kind === "const")
    return [instr.resultType, instr.value.kind, "value" in instr.value && textOf(instr.value.value)];
  if (instr.kind === "string.const") return [instr.resultType, instr.value];
  return [instr.resultType, instr.kind, instr.kind === "intrinsic" && instr.id];
}

const textOf = (value: unknown): string => (Object.is(value, -0) ? "-0" : String(value));

const withConstants = (
  fn: IrFunction,
  constants: ReadonlyMap<number, Constant>,
  registry: AllocSiteRegistry,
): IrFunction =>
  redefiningParameters(fn, constants, ({ made }, { value: result, type }, _, site, fresh) => {
    let last: IrValueId | undefined;
    return {
      type,
      made: made.map((instr, index) => {
        const value = index === made.length - 1 ? result : fresh.next();
        const from = last;
        last = value;
        return forkAllocInInstr({ ...mapDirectUses(instr, () => from!), result: value, site } as IrInstr, registry);
      }),
    };
  });
