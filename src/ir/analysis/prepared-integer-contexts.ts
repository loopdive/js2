// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  directUses,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrIntrinsic,
  type IrValueId,
} from "../core/nodes.js";
import { irTypeEquals, irTypeIsBoolean, type IrType } from "../core/types.js";
import { effectsArePure, effectsOf } from "./effects.js";
import { verifyIrIntrinsicSignature } from "./intrinsics.js";
import { type Answers, leastAnswers } from "./least-fixpoint.js";
import type { ValueSources } from "./value-sources.js";

/** Signed bits for i32, exact integers excluding negative zero for Number. */
export interface IntegerSpan {
  readonly min: number;
  readonly max: number;
}
type Range = IntegerSpan | undefined;
export interface PreparedIntegerContext {
  readonly args: readonly Range[];
  /** A method result only describes the authenticated hit. */
  readonly result: Range;
  /** Ranking only. No permission to drop operands, guards or calls. */
  readonly extraFolds: number;
}
export interface IntegerTarget {
  readonly kind: "unit" | "guarded";
  readonly target: IrFunction;
  readonly args: readonly IrValueId[];
}
type Types = ReadonlyMap<IrValueId, IrType>;
const signed = { min: -2147483648, max: 2147483647 };
function storage(type: IrType | null | undefined) {
  return type?.kind === "val" ? type.val.kind : undefined;
}
function scalar(type: IrType | null | undefined) {
  return isI32(type) || storage(type) === "f64";
}
function isI32(type: IrType | null | undefined) {
  return storage(type) === "i32";
}
function exact(min: number, max = min): Range {
  if (
    Number.isSafeInteger(min) &&
    Number.isSafeInteger(max) &&
    !Object.is(min, -0) &&
    !Object.is(max, -0) &&
    min <= max
  )
    return { min, max };
}
function singleton(r: Range): r is IntegerSpan {
  return !!r && r.min === r.max;
}
// Only Number boxes can supply an exact integer on an externref edge.
// This proves type predicates, never a particular i31 or heap layout.
function numberPredicate(id: string, r: Range): Range {
  if (!r) return;
  switch (id) {
    case "js.value.is_number":
      return exact(1);
    case "js.value.is_boolean":
    case "js.value.is_function":
    case "js.value.is_string":
    case "js.extern.is_undefined":
      return exact(0);
    case "js.value.to_boolean":
      return truth(r.min > 0 || r.max < 0, r.min === 0 && r.max === 0);
  }
}
function binary(i: Extract<IrInstr, { kind: "binary" }>, a: Range, b: Range): Range {
  const op = i.op;
  if (op === "js.bitand" && singleton(a) && singleton(b)) return exact(a.min & b.min);
  if (op === "js.bitand" || op === "i32.and") {
    const mask = [a, b].find((r) => r && r.min >= 0 && r.max <= signed.max);
    return mask ? { min: 0, max: mask.max } : signed;
  }
  if (op === "js.shr_u") {
    if (singleton(a) && singleton(b)) {
      const bits = a.min >>> b.min;
      return exact(isI32(i.resultType) ? bits | 0 : bits);
    }
    const max = singleton(b) ? 0xffffffff >>> b.min : 0xffffffff;
    return isI32(i.resultType) && max > signed.max ? signed : { min: 0, max };
  }
  if (!a || !b) return;
  const { min: l, max: h } = a,
    { min: x, max: y } = b;
  switch (op) {
    case "i32.add":
    case "i32.sub":
    case "f64.add":
    case "f64.sub": {
      const sum = op.endsWith(".add") ? exact(l + x, h + y) : exact(l - y, h - x);
      if (op.startsWith("i32.") && (!sum || sum.min < signed.min || sum.max > signed.max)) return signed;
      return sum;
    }
    case "f64.mul": {
      // A negative operand and an interior zero can produce -0 even
      // when neither of the extreme products is zero.
      if ((l < 0 && x <= 0 && y >= 0) || (x < 0 && l <= 0 && h >= 0)) return;
      const products = [l * x, l * y, h * x, h * y];
      return exact(Math.min(...products), Math.max(...products));
    }
    case "f64.lt":
    case "i32.lt_s":
      return truth(h < x, l >= y);
    case "f64.le":
    case "i32.le_s":
      return truth(h <= x, l > y);
    case "f64.gt":
    case "i32.gt_s":
      return truth(l > y, h <= x);
    case "f64.ge":
    case "i32.ge_s":
      return truth(l >= y, h < x);
    case "f64.eq":
    case "i32.eq":
      return truth(l === h && h === x && x === y, h < x || y < l);
    case "f64.ne":
    case "i32.ne":
      return truth(h < x || y < l, l === h && h === x && x === y);
  }
}
function truth(always: boolean, never: boolean) {
  return { min: +always, max: +!never };
}

/** What is found for a value: its range, and how often it has grown. Undefined as long as no code that runs gives it. */
type Found = { readonly range: Range; readonly growths: number } | undefined;

/** A loop may increase one unit per iteration, so a range that grew this often has no bounds. */
const MAX_GROWTHS = 4;

const FOUND: Answers<Found> = {
  none: undefined,
  join(held, added) {
    if (!held || !added) return held ?? added;
    const [old, next] = [held.range, added.range];
    if (!old || (next && old.min <= next.min && old.max >= next.max)) return held;
    const growths = held.growths + 1;
    return { range: growths < MAX_GROWTHS ? eitherOf(old, next) : undefined, growths };
  },
};

const eitherOf = (a: Range, b: Range): Range => a && b && { min: Math.min(a.min, b.min), max: Math.max(a.max, b.max) };

interface State {
  readonly rangeOf: ReadonlyMap<IrValueId, Range>;
  /** The operations that give the same number for these arguments every time. */
  readonly constants: ReadonlySet<IrValueId>;
  readonly result: Range;
}
function accepts(target: IrFunction, actual: readonly IrValueId[], types: Types) {
  return (
    target.params.length === actual.length &&
    target.params.every(({ type }, k) => {
      const source = types.get(actual[k]!);
      return source !== undefined && irTypeEquals(source, type);
    })
  );
}

// The analysis can also prove singletons for arithmetic. Only pure, nonallocating
// predicates are substituted, never their operands, calls or control flow.
export function isIntegerPredicate(i: IrInstr): boolean {
  if (i.result === null || i.alloc !== undefined || !isI32(i.resultType)) return false;
  if (i.kind === "unary") return i.op === "i32.eqz" || i.op === "ref.is_null";
  if (i.kind === "binary") return /^(i32[.](eq|ne|lt_s|le_s|gt_s|ge_s)|f64[.](eq|ne|lt|le|gt|ge))$/.test(i.op);
  return i.kind === "intrinsic" && !i.provider && numberPredicate(i.id, signed) !== undefined;
}
export type InlinePredicateFold = (i: IrInstr) => IrInstr;

type Invoke = (fn: IrFunction, args: readonly Range[]) => State | undefined;

/** The range that `op` gives numbers of these ranges; undefined where nothing is known of it. */
function operationRange(op: IrInstr, [a, b]: readonly Range[], types: Types): Range {
  switch (op.kind) {
    case "const": {
      const c = op.value;
      if (c.kind === "i32" && isI32(op.resultType)) return exact(c.value | 0);
      if (c.kind === "bool" && isI32(op.resultType)) return exact(+c.value);
      return c.kind === "f64" && storage(op.resultType) === "f64" ? exact(c.value) : undefined;
    }
    case "binary":
      // js.bit* accepts mixed i32/f64 and has no fixed result kind in
      // the verifier. A generic carrier might instead denote a BigInt.
      return [op.resultType, types.get(op.lhs), types.get(op.rhs)].every(scalar) ? binary(op, a, b) : undefined;
    case "unary":
      if (!scalar(op.resultType)) return undefined;
      if (op.op === "f64.convert_i32_s" && isI32(types.get(op.rand))) return a;
      if (op.op === "ref.is_null" && a) return exact(0);
      if (op.op === "i32.eqz") return truth(a?.min === 0 && a.max === 0, !!a && (a.max < 0 || a.min > 0));
      return op.op === "i32.trunc_sat_f64_s" && a && a.min >= signed.min && a.max <= signed.max ? a : undefined;
    case "intrinsic":
      if (op.provider || op.args.length !== 1 || verifyIrIntrinsicSignature(op, types).length) return undefined;
      return isNumberCarry(op) ? a : numberPredicate(op.id, a);
  }
}

const isNumberCarry = ({ id }: IrInstrIntrinsic): boolean => id === "js.number.box" || id === "js.number.unbox";

/** An operation that a constant can stand for: it does nothing but answer. */
const isReplaceable = (op: IrInstr): boolean =>
  (op.kind === "binary" || op.kind === "unary" || (op.kind === "intrinsic" && !isNumberCarry(op))) &&
  !op.alloc &&
  effectsArePure(effectsOf(op));

/** The ranges in a function that is called with `args`. */
function solve(
  fn: IrFunction,
  sources: ValueSources,
  targets: ReadonlyMap<IrInstrCall, IntegerTarget>,
  args: readonly Range[],
  invoke: Invoke,
): State {
  const { types, returned } = sources;
  const typeAt = (id: IrValueId) => (id === returned ? fn.resultTypes[0] : types.get(id));
  /** `range` where a value of the type can have it; an i32 without one has all of its own. */
  const fitted = (range: Range, type: IrType | undefined): Range => {
    if (!isI32(type)) return scalar(type) || storage(type) === "externref" ? range : undefined;
    return range && range.min >= signed.min && range.max <= signed.max ? range : signed;
  };
  const rangeAt = (id: IrValueId): Range => fitted(foundAt(id)?.range, typeAt(id));
  const callRange = (call: IrInstrCall): Range => {
    const site = targets.get(call);
    // A replaceable JS method may have an arbitrary miss result.
    if (site?.kind !== "unit" || site.target.resultTypes.length !== 1 || !call.resultType) return undefined;
    if (!irTypeEquals(call.resultType, site.target.resultTypes[0]!) || !accepts(site.target, call.args, types))
      return undefined;
    return invoke(site.target, call.args.map(rangeAt))?.result;
  };
  const foundAt = leastAnswers(FOUND, (id: IrValueId): Found => {
    const type = typeAt(id);
    const found = (range: Range): Found => ({ range: fitted(range, type), growths: 0 });
    const source = sources.of(id);
    if (source.kind === "open") return found(undefined);
    if (source.kind === "parameter") return found(args[source.index]);
    if (source.kind === "either") {
      // A join or identity alias may transport a boxed Number proof only
      // along another externref edge. Never reinterpret raw bits as a box.
      const isSame = (from: IrValueId): boolean => storage(typeAt(from)) === storage(type);
      const reached = source.values.filter((from) => foundAt(from));
      return reached.length === 0
        ? undefined
        : found(reached.map((from) => (isSame(from) ? rangeAt(from) : undefined)).reduce(eitherOf));
    }
    const { instr } = source;
    const operands = directUses(instr);
    if (!operands.every((operand) => foundAt(operand))) return undefined;
    return found(instr.kind === "call" ? callRange(instr) : operationRange(instr, operands.map(rangeAt), types));
  });
  const constants = new Set<IrValueId>();
  for (const op of sources.instructions)
    if (singleton(rangeAt(op.result!)) && isReplaceable(op)) constants.add(op.result!);
  return {
    rangeOf: new Map([...types.keys()].map((id) => [id, rangeAt(id)])),
    constants,
    result: fn.resultTypes.length === 1 ? rangeAt(returned) : undefined,
  };
}

export function preparedIntegerContexts(
  sourcesOf: (fn: IrFunction) => ValueSources | undefined,
  targets: ReadonlyMap<IrInstrCall, IntegerTarget>,
) {
  const cache = new Map<IrFunction, Map<string, State>>();
  const active = new Set<IrFunction>();
  function context(fn: IrFunction, args: readonly Range[] = []): State | undefined {
    if (
      active.has(fn) ||
      active.size >= 8 ||
      ("asyncRuntime" in fn && fn.asyncRuntime) ||
      fn.generatorBufferSlot !== undefined
    )
      return;
    const sources = sourcesOf(fn);
    if (!sources || sources.isOpaque) return;
    const key = fn.params
      .map((p, k) => {
        const r = args[k];
        return !r || (isI32(p.type) && r.min === signed.min && r.max === signed.max) ? "" : r.min + ":" + r.max;
      })
      .join(",");
    const states = cache.get(fn) ?? new Map<string, State>();
    if (states.has(key)) return states.get(key);
    // Always reserve the generic entry. Exhaustion loses information.
    if (states.size >= 12 && args.some(Boolean)) return;
    cache.set(fn, states);
    active.add(fn);
    const result = solve(fn, sources, targets, args, context);
    active.delete(fn);
    states.set(key, result);
    return result;
  }
  function integerAt(owner: IrFunction, call: IrInstrCall): PreparedIntegerContext | undefined {
    const site = targets.get(call);
    const caller = site && context(owner);
    if (!caller) return;
    const args = site.target.params.map((_, k) => {
      const source = site.args[k];
      return source === undefined || (site.kind === "guarded" && k === 0) ? undefined : caller.rangeOf.get(source);
    });
    const base = context(site.target);
    const hit = context(site.target, args);
    if (!base || !hit) return;
    let extraFolds = 0;
    for (const id of hit.constants) if (!base.constants.has(id)) extraFolds++;
    return { args, result: hit.result, extraFolds };
  }

  function inlinePredicates(
    caller: IrFunction,
    call: IrInstrCall,
    callee: IrFunction,
  ): InlinePredicateFold | undefined {
    const edge = targets.get(call);
    if (edge?.kind !== "unit" || edge.target !== callee || caller === callee) return;
    const sources = sourcesOf(caller);
    if (!sources || !accepts(callee, call.args, sources.types)) return;
    const parent = context(caller);
    if (!parent) return;
    const hit = context(
      callee,
      call.args.map((arg) => parent.rangeOf.get(arg)),
    );
    if (!hit?.constants.size) return;
    // The body has the callee's own IDs, and fresh ones for what it took in from its callees and for the joins of CFG
    // synthesis. They are renamed for the caller later.
    return (op) => {
      if (op.result === null || !op.resultType || !hit.constants.has(op.result) || !isIntegerPredicate(op)) return op;
      const result = hit.rangeOf.get(op.result);
      if (!singleton(result) || (result.min !== 0 && result.min !== 1)) return op;
      return {
        kind: "const",
        result: op.result,
        resultType: op.resultType,
        site: op.site,
        value: irTypeIsBoolean(op.resultType)
          ? { kind: "bool", value: result.min === 1 }
          : { kind: "i32", value: result.min },
      };
    };
  }
  return { integerAt, inlinePredicates };
}
