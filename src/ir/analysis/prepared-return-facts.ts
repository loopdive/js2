// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What each function of a program answers when it returns: one of its arguments, or a primitive. */
import type { IrFunction, IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { type Answers, leastAnswers, memoized } from "./least-fixpoint.js";
import { ValueSources } from "./value-sources.js";

/** Representation of normal returns only. A number without bounds may
 * include NaN, signed zero or infinities. Bounds certify exact integers. */
export type PreparedResult =
  | { readonly kind: "unknown" }
  | { readonly kind: "undefined" }
  | { readonly kind: "argument"; readonly parameter: number }
  | { readonly kind: "i32" | "number" | "boolean"; readonly min?: number; readonly max?: number };

const unknown: PreparedResult = { kind: "unknown" };
const bool: PreparedResult = { kind: "boolean", min: 0, max: 1 };
const signed: PreparedResult = { kind: "i32", min: -2147483648, max: 2147483647 };
const number: PreparedResult = { kind: "number" };

function join(old: PreparedResult, add: PreparedResult): PreparedResult {
  if (old.kind === "unknown" || old === add) return old;
  if (old.kind !== add.kind) return unknown;
  if (old.kind === "argument") return add.kind === "argument" && add.parameter === old.parameter ? old : unknown;
  if (old.kind === "undefined") return old;
  if (add.kind === "argument" || add.kind === "undefined") return unknown;
  if (old.min === undefined || old.max === undefined) return old;
  if (add.min === undefined || add.max === undefined) return { kind: add.kind };
  const min = Math.min(old.min, add.min),
    max = Math.max(old.max, add.max);
  return min === old.min && max === old.max ? old : { kind: add.kind, min, max };
}

/** Undefined as long as no code that runs gives the value. */
type Found = PreparedResult | undefined;
type Value = { readonly sources: ValueSources; readonly value: IrValueId };

const RESULTS: Answers<Found> = {
  none: undefined,
  join: (held, added) => (held && added ? join(held, added) : (held ?? added)),
  isLast: (held) => held?.kind === "unknown",
};

function leaf(i: IrInstr): PreparedResult {
  if (i.kind === "const") {
    const c = i.value;
    if (c.kind === "i32") return { kind: "i32", min: c.value | 0, max: c.value | 0 };
    if (c.kind === "bool") return { kind: "i32", min: +c.value, max: +c.value };
    if (c.kind === "f64" && Number.isSafeInteger(c.value) && !Object.is(c.value, -0))
      return { kind: "number", min: c.value, max: c.value };
  }
  if (i.kind === "intrinsic" && !i.provider) {
    if (i.id === "js.value.undefined") return { kind: "undefined" };
    if (i.id === "js.boolean.box") return bool;
    if (i.id === "js.number.box") return number;
    if (i.id === "js.value.to_boolean" || i.id === "js.value.strict_eq") return { kind: "i32", min: 0, max: 1 };
  }
  if (i.kind === "unary" && i.op === "i32.eqz") return { kind: "i32", min: 0, max: 1 };
  if (i.resultType?.kind === "val") {
    if (i.resultType.val.kind === "i32") return signed;
    if (i.resultType.val.kind === "f64") return number;
  }
  return unknown;
}

/** `targetOf`: the function of the program that a call always runs, with these arguments. */
export function preparedResults(
  sourcesOf: (fn: IrFunction) => ValueSources,
  targetOf: (call: IrInstrCall) => IrFunction | undefined,
): (fn: IrFunction) => PreparedResult {
  const valuesOf = memoized((sources: ValueSources) => memoized((value: IrValueId): Value => ({ sources, value })));
  const returnedBy = (fn: IrFunction) => {
    const sources = sourcesOf(fn);
    return resultAt(valuesOf(sources)(sources.returned));
  };
  const resultAt: (value: Value) => Found = leastAnswers(RESULTS, ({ sources, value }): Found => {
    const at = (each: IrValueId | undefined) => (each === undefined ? unknown : resultAt(valuesOf(sources)(each)));
    const source = sources.of(value);
    if (source.kind === "open") return unknown;
    if (source.kind === "parameter") return { kind: "argument", parameter: source.index };
    if (source.kind === "either") return source.values.map(at).reduce(RESULTS.join, RESULTS.none);
    const { instr } = source;
    const target = instr.kind === "call" ? targetOf(instr) : undefined;
    if (!target) return leaf(instr);
    const result = returnedBy(target);
    return result?.kind === "argument" ? at((instr as IrInstrCall).args[result.parameter]) : result;
  });
  return (fn) => returnedBy(fn) ?? unknown;
}

/** The function of `functions` that a call names, where it passes as many arguments as that takes. */
export function directTargets(functions: readonly IrFunction[]): (call: IrInstrCall) => IrFunction | undefined {
  const targets = new Map<IrFunction["unitId"], IrFunction | undefined>();
  for (const fn of functions) targets.set(fn.unitId, targets.has(fn.unitId) ? undefined : fn);
  return ({ target: { binding }, args }) => {
    const target = binding.kind === "unit" ? targets.get(binding.unitId) : undefined;
    return target?.params.length === args.length ? target : undefined;
  };
}

/** The parameter, any explicit receiver included, that each function returns whatever path it takes. It never licenses
 * removing the call. */
export function preparedReturnedArguments(functions: readonly IrFunction[]): ReadonlyMap<IrFunction, number> {
  const resultOf = preparedResults(
    memoized((fn) => new ValueSources(fn)),
    directTargets(functions),
  );
  return new Map(
    functions.flatMap((fn) => {
      const result = resultOf(fn);
      return result.kind === "argument" ? [[fn, result.parameter] as const] : [];
    }),
  );
}
