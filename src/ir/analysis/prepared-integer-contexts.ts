// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrFunction, IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import { irTypeEquals, irTypeIsBoolean, type IrType } from "../core/types.js";
import { effectsArePure, effectsOf } from "./effects.js";
import { verifyIrIntrinsicSignature } from "./intrinsics.js";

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
interface Body {
  readonly out: IrValueId;
  readonly users: ReadonlyMap<IrValueId, ReadonlySet<IrValueId>>;
  readonly operations: readonly IrInstr[];
  readonly incomplete: ReadonlySet<IrValueId>;
  readonly opaque: boolean;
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

interface State {
  values: Readonly<Record<IrValueId, Range>>;
  constants: Set<IrValueId>;
  result: Range;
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

// Reuse the return graph's CFG/slot-SSA joins, structured returns and
// identity edges. An absent key is bottom; a present undefined is top.
function solve(
  fn: IrFunction,
  body: Body,
  types: Types,
  targets: ReadonlyMap<IrInstrCall, IntegerTarget>,
  args: readonly Range[],
  invoke: Invoke,
): State {
  // A missing ID is bottom. An own property holding undefined is top. Keep sparse IDs independent of prototypes.
  const values: Record<IrValueId, Range> = Object.create(null);
  const constants = new Set<IrValueId>();
  const pending = new Set<IrValueId>(),
    changes = new Map<IrValueId, number>();
  const listeners = new Map<IrValueId, Set<() => void>>();
  const pure: IrValueId[] = [];
  const typeAt = (id: IrValueId) => (id === body.out ? fn.resultTypes[0] : types.get(id));
  function offer(id: IrValueId, next: Range) {
    const type = typeAt(id);
    if (!scalar(type) && storage(type) !== "externref") next = undefined;
    const wide = isI32(type) ? signed : undefined;
    if (!next || (wide && (next.min < signed.min || next.max > signed.max))) next = wide;
    if (Object.hasOwn(values, id)) {
      const old = values[id];
      if (!old || (next && old.min <= next.min && old.max >= next.max)) return;
      const count = (changes.get(id) ?? 0) + 1;
      changes.set(id, count);
      // A loop may increase one unit per iteration. Widen permanently,
      // then propagate that loss of precision through every dependent.
      if (count >= 4) next = wide;
      else if (next) next = { min: Math.min(old.min, next.min), max: Math.max(old.max, next.max) };
    }
    values[id] = next;
    pending.add(id);
  }
  function bind(id: IrValueId, sources: readonly IrValueId[], compute: (args: Range[]) => Range) {
    const update = () => {
      if (sources.every((v) => Object.hasOwn(values, v))) offer(id, compute(sources.map((v) => values[v])));
    };
    if (!sources.length) update();
    for (const source of sources) {
      const uses = listeners.get(source) ?? new Set();
      uses.add(update);
      listeners.set(source, uses);
    }
  }
  fn.params.forEach((p, k) => offer(p.value, args[k]));
  for (const id of body.incomplete) offer(id, undefined);
  for (const op of body.operations) {
    const id = op.result;
    if (id === null) continue;
    if (op.kind === "const") {
      const c = op.value;
      offer(
        id,
        c.kind === "i32" && isI32(op.resultType)
          ? exact(c.value | 0)
          : c.kind === "bool" && isI32(op.resultType)
            ? exact(+c.value)
            : c.kind === "f64" && storage(op.resultType) === "f64"
              ? exact(c.value)
              : undefined,
      );
    } else if (op.kind === "binary") {
      // js.bit* accepts mixed i32/f64 and has no fixed result kind in
      // the verifier. A generic carrier might instead denote a BigInt.
      if (!scalar(op.resultType) || !scalar(types.get(op.lhs)) || !scalar(types.get(op.rhs))) {
        offer(id, undefined);
        continue;
      }
      bind(id, [op.lhs, op.rhs], ([a, b]) => binary(op, a, b));
      if (!op.alloc && effectsArePure(effectsOf(op))) pure.push(id);
    } else if (op.kind === "unary") {
      bind(id, [op.rand], ([r]) => {
        if (!scalar(op.resultType)) return;
        if (op.op === "f64.convert_i32_s" && isI32(types.get(op.rand))) return r ?? signed;
        if (op.op === "ref.is_null" && r) return exact(0);
        if (op.op === "i32.eqz") return truth(r?.min === 0 && r.max === 0, !!r && (r.max < 0 || r.min > 0));
        if (op.op === "i32.trunc_sat_f64_s" && r && r.min >= signed.min && r.max <= signed.max) return r;
        return undefined;
      });
      if (!op.alloc && effectsArePure(effectsOf(op))) pure.push(id);
    } else if (
      op.kind === "intrinsic" &&
      !op.provider &&
      op.args.length === 1 &&
      !verifyIrIntrinsicSignature(op, types).length
    ) {
      if (op.id === "js.number.box" || op.id === "js.number.unbox") bind(id, op.args, ([a]) => a);
      else {
        bind(id, op.args, ([r]) => numberPredicate(op.id, r));
        if (!op.alloc && effectsArePure(effectsOf(op))) pure.push(id);
      }
    } else if (op.kind === "call") {
      const target = targets.get(op);
      // A replaceable JS method may have an arbitrary miss result.
      if (
        target?.kind === "unit" &&
        target.target.resultTypes.length === 1 &&
        op.resultType &&
        irTypeEquals(op.resultType, target.target.resultTypes[0]!) &&
        accepts(target.target, op.args, types)
      )
        bind(id, op.args, (actual) => invoke(target.target, actual)?.result);
      else offer(id, undefined);
    } else offer(id, undefined);
  }
  function drain() {
    for (const id of pending) {
      pending.delete(id);
      // A join or identity alias may transport a boxed Number proof only
      // along another externref edge. Never reinterpret raw bits as a box.
      for (const to of body.users.get(id) ?? [])
        offer(to, storage(typeAt(id)) === storage(typeAt(to)) ? values[id] : undefined);
      for (const update of listeners.get(id) ?? []) update();
    }
  }
  drain();
  // Never publish a partial join if one predecessor lacked a source.
  for (const ids of [body.users.keys(), listeners.keys()])
    for (const id of ids) if (!Object.hasOwn(values, id)) offer(id, undefined);
  drain();
  for (const id of pure) if (singleton(values[id])) constants.add(id);
  return { values, constants, result: fn.resultTypes.length === 1 ? values[body.out] : undefined };
}

export function preparedIntegerContexts(
  flow: (fn: IrFunction) => { body: Body; types: Types } | undefined,
  targets: ReadonlyMap<IrInstrCall, IntegerTarget>,
  owners: ReadonlyMap<IrInstrCall, IrFunction>,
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
    const source = flow(fn);
    if (!source || source.body.opaque) return;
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
    const result = solve(fn, source.body, source.types, targets, args, context);
    active.delete(fn);
    states.set(key, result);
    return result;
  }
  function integerAt(call: IrInstrCall): PreparedIntegerContext | undefined {
    const owner = owners.get(call),
      site = targets.get(call);
    if (!owner || !site) return;
    const caller = context(owner);
    if (!caller) return;
    const args = site.target.params.map((_, k) => {
      const source = site.args[k];
      return source === undefined || (site.kind === "guarded" && k === 0) ? undefined : caller.values[source];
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
    if (edge?.kind !== "unit" || edge.target !== callee || owners.get(call) !== caller || caller === callee) return;
    const source = flow(caller);
    if (!source || !accepts(callee, call.args, source.types)) return;
    const parent = context(caller);
    if (!parent) return;
    const hit = context(
      callee,
      call.args.map((arg) => parent.values[arg]),
    );
    if (!hit?.constants.size) return;
    // The body has the callee's own IDs, and fresh ones for what it took in from its callees and for the joins of CFG
    // synthesis. They are renamed for the caller later.
    return (op) => {
      if (op.result === null || !op.resultType || !hit.constants.has(op.result) || !isIntegerPredicate(op)) return op;
      const result = hit.values[op.result];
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
