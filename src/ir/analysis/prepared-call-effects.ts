// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  asValueId,
  directUses,
  forEachInstrDeep,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { effectsOf } from "./effects.js";
import { irValueTypes } from "./value-types.js";

type Writes = ReadonlySet<number> | "unknown";

/** Parameter positions include any explicit receiver. Callers must invalidate all
 * aliases of each affected operand. These facts never license removing a call. */
export interface PreparedCallEffects {
  readonly returnsArgument?: number;
  readonly writesValues: Writes;
  readonly writesLayouts: Writes;
}

type Origin = number | "unknown";
type Call = { target: IrFunction; args: readonly IrValueId[]; result: IrValueId | null };

function directTargets(functions: readonly IrFunction[]) {
  const targets = new Map<IrFunction["unitId"], IrFunction | undefined>();
  for (const fn of functions) targets.set(fn.unitId, targets.has(fn.unitId) ? undefined : fn);
  return (call: Extract<IrInstr, { kind: "call" }>) => {
    const binding = call.target.binding;
    const target = binding.kind === "unit" ? targets.get(binding.unitId) : undefined;
    return target?.params.length === call.args.length ? target : undefined;
  };
}

function callersOf(bodies: ReadonlyMap<IrFunction, { calls: readonly Call[] }>) {
  const callers = new Map<IrFunction, Set<IrFunction>>();
  for (const [fn, body] of bodies) {
    for (const { target } of body.calls) {
      const users = callers.get(target) ?? new Set();
      users.add(fn);
      callers.set(target, users);
    }
  }
  return callers;
}

function inspect(
  fn: IrFunction,
  types: ReturnType<typeof irValueTypes>,
  resolve: (fn: Extract<IrInstr, { kind: "call" }>) => IrFunction | undefined,
) {
  const origins = new Map<IrValueId, Origin>();
  const edges = new Map<IrValueId, IrValueId[]>();
  const returned = asValueId(fn.valueCount);
  const calls: Call[] = [];
  const writes: IrValueId[] = [];
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  let unknown = !!fn.asyncPlan || fn.funcKind === "generator" || fn.funcKind === "async";
  if (unknown || fn.resultTypes.length !== 1) origins.set(returned, "unknown");
  fn.params.forEach(({ value }, index) => origins.set(value, index));

  function edge(from: IrValueId | null | undefined, to: IrValueId) {
    if (from == null) {
      origins.set(to, "unknown");
      return;
    }
    const targets = edges.get(from) ?? [];
    targets.push(to);
    edges.set(from, targets);
  }
  function branch({ target, args }: IrBranch) {
    blocks.get(target)?.blockArgs.forEach((value, i) => edge(args[i], value));
  }
  function visit(i: IrInstr) {
    if (i.kind === "call") {
      const target = resolve(i);
      if (target) {
        calls.push({ target, args: i.args, result: i.result });
        return;
      }
    }
    if (i.kind === "early.return") {
      edge(i.value, returned);
      return;
    }
    if (i.kind === "raw.wasm") origins.set(returned, "unknown");
    if (i.result !== null) {
      if (i.kind === "if" || i.kind === "select") {
        edge(i.kind === "if" ? i.thenValue : i.whenTrue, i.result);
        edge(i.kind === "if" ? i.elseValue : i.whenFalse, i.result);
        return;
      }
      if (i.kind === "coerce.to_externref") {
        const input = types.get(i.value);
        if (input?.kind === "val" && input.val.kind === "externref") {
          edge(i.value, i.result);
          return;
        }
      }
      origins.set(i.result, "unknown");
    }
    // Deep traversal visits every nested write, including loop updates and finally.
    // Avoid re-merging the scheduler's full call barriers over the resolved calls.
    switch (i.kind) {
      case "if":
      case "if.stmt":
      case "try":
      case "switch":
      case "labeled.block":
      case "while.loop":
      case "for.loop":
      case "forof.vec":
      case "forof.string":
      case "br.label":
        return;
      case "class.set":
      case "object.set":
        writes.push(i.value);
        return;
      case "refcell.set":
        writes.push(i.cell);
        return;
      case "vec.set":
      case "vec.set_length":
        writes.push(i.vec);
        return;
      case "dyn.to_string":
      case "dyn.json_stringify":
      case "dyn.object_tag":
        unknown = true;
        return;
      default:
        unknown ||= (i.kind === "intrinsic" && !!i.provider) || effectsOf(i).writesHeap;
    }
  }
  for (const block of fn.blocks) {
    for (const root of block.instrs) forEachInstrDeep(root, visit);
    const t = block.terminator;
    if (t.kind === "return") edge(t.values.length === 1 ? t.values[0] : undefined, returned);
    if (t.kind === "br") branch(t.branch);
    if (t.kind === "br_if") {
      branch(t.ifTrue);
      branch(t.ifFalse);
    }
  }
  return { origins, edges, returned, calls, writes, unknown };
}

/** A single parameter is a must-alias. Different inputs widen to unknown.
 * Propagate each callee's return position through its own call arguments,
 * keeping different callers separate even at recursive edges. */
export function preparedCallEffects(
  functions: readonly IrFunction[],
  typesOf: typeof irValueTypes = irValueTypes,
): ReadonlyMap<IrFunction, PreparedCallEffects> {
  const resolve = directTargets(functions);
  const bodies = new Map(functions.map((fn) => [fn, inspect(fn, typesOf(fn), resolve)]));
  const callers = callersOf(bodies);
  const pending = new Set(functions);
  function invalidate(fn: IrFunction) {
    for (const caller of callers.get(fn) ?? []) pending.add(caller);
  }
  function solveOrigins() {
    for (const fn of pending) {
      pending.delete(fn);
      const { origins, edges, calls, returned } = bodies.get(fn)!;
      const before = origins.get(returned);
      const changed = new Set<IrValueId>();
      function merge(value: IrValueId, incoming: Origin | undefined) {
        const old = origins.get(value);
        if (incoming === undefined || old === "unknown" || old === incoming) return;
        origins.set(value, old === undefined ? incoming : "unknown");
        changed.add(value);
      }
      for (const { target, args, result } of calls) {
        if (result === null) continue;
        const callee = bodies.get(target)!;
        const index = callee.origins.get(callee.returned);
        if (index === "unknown") merge(result, "unknown");
        else if (index !== undefined) {
          const source = args[index]!;
          const uses = edges.get(source) ?? [];
          if (!uses.includes(result)) uses.push(result);
          edges.set(source, uses);
        }
      }
      for (const source of edges.keys()) if (origins.has(source)) changed.add(source);
      for (const value of changed) {
        changed.delete(value);
        for (const dest of edges.get(value) ?? []) merge(dest, origins.get(value));
      }
      if (origins.get(returned) !== before) invalidate(fn);
    }
  }
  solveOrigins();
  // An ungrounded recursive cycle or a missing incoming definition gives no proof.
  for (const [fn, { origins, edges, returned }] of bodies) {
    for (const source of edges.keys()) {
      if (origins.has(source)) continue;
      origins.set(source, "unknown");
      pending.add(fn);
    }
    if (!origins.has(returned)) {
      origins.set(returned, "unknown");
      invalidate(fn);
    }
  }
  solveOrigins();

  const results = new Map<IrFunction, PreparedCallEffects>();
  for (const fn of functions) pending.add(fn);
  for (const fn of pending) {
    pending.delete(fn);
    const body = bodies.get(fn)!;
    const previous = results.get(fn);
    const values = new Set<number>();
    let unknown = body.unknown;
    function write(value: IrValueId) {
      const position = body.origins.get(value);
      if (typeof position === "number") values.add(position);
      else unknown = true;
    }
    for (const value of body.writes) write(value);
    for (const { target, args } of body.calls) {
      const effects = results.get(target);
      if (!effects) continue;
      if (effects.writesLayouts === "unknown" || effects.writesValues === "unknown") unknown = true;
      else for (const index of effects.writesValues) write(args[index]!);
    }
    const position = body.origins.get(body.returned);
    const next: PreparedCallEffects = {
      ...(typeof position === "number" ? { returnsArgument: position } : {}),
      writesValues: unknown ? "unknown" : values,
      writesLayouts: unknown ? "unknown" : new Set(),
    };
    results.set(fn, next);
    if (!previous || (previous.writesValues !== "unknown" && (unknown || previous.writesValues.size !== values.size)))
      invalidate(fn);
  }
  return results;
}

/** Conservative reachability of a fresh argument's identity. `escapes` includes
 * publication, capture, throws and any unmodelled use. `returned` records
 * additional routes via a normal result, which are only relevant if the caller
 * uses that result. A negative proof requires checking every alias supplied
 * at the call site. It does not imply purity or eliminate identity checks. */
export interface PreparedParameterEscapes {
  readonly escapes: ReadonlySet<number>;
  readonly returned: ReadonlySet<number>;
}

const ESCAPE = 1;
const RETURN = 2;

function escapeBody(fn: IrFunction, resolve: ReturnType<typeof directTargets>) {
  // Reverse may-alias edges. All writes to a local slot can feed any read,
  // including loop re-entry, catch and finally. Slot nodes follow SSA ids.
  const inputs = new Map<number, Set<number>>();
  const flags = new Map<number, number>();
  const pending = new Set<number>();
  const calls: Call[] = [];
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  function mark(value: number, bits: number) {
    const old = flags.get(value) ?? 0;
    if ((old | bits) === old) return;
    flags.set(value, old | bits);
    pending.add(value);
  }
  function alias(result: number | null, source: number) {
    if (result === null) return;
    const values = inputs.get(result) ?? new Set<number>();
    if (values.has(source)) return;
    values.add(source);
    inputs.set(result, values);
    mark(source, flags.get(result) ?? 0);
  }
  function branch({ target, args }: IrBranch) {
    const params = blocks.get(target)?.blockArgs;
    args.forEach((value, i) => {
      const arg = params?.[i];
      if (arg === undefined) mark(value, ESCAPE);
      else alias(arg, value);
    });
  }
  function opaque() {
    for (const p of fn.params) mark(p.value, ESCAPE);
  }
  function visit(i: IrInstr) {
    switch (i.kind) {
      case "raw.wasm":
        return opaque();
      case "early.return":
        if (i.value !== null) mark(i.value, RETURN);
        return;
      case "call": {
        const target = resolve(i);
        if (!target) break;
        calls.push({ target, args: i.args, result: i.result });
        return;
      }
      case "slot.read":
        return alias(i.result, fn.valueCount + i.slotIndex);
      case "slot.write":
        return alias(fn.valueCount + i.slotIndex, i.value);
      case "if":
        alias(i.result, i.thenValue);
        return alias(i.result, i.elseValue);
      case "select":
        alias(i.result, i.whenTrue);
        return alias(i.result, i.whenFalse);
      case "coerce.to_externref":
      case "object.get":
      case "class.get":
        return alias(i.result, i.value);
      case "vec.get":
        return alias(i.result, i.vec);
      case "refcell.get":
        return alias(i.result, i.cell);
      case "closure.cap":
        return alias(i.result, i.self);
      case "object.set":
      case "class.set":
      case "vec.set":
        return mark(i.newValue, ESCAPE);
      case "refcell.set":
        return mark(i.value, ESCAPE);
      case "intrinsic":
        if (!i.provider && nonRetainingTests.has(i.id)) return;
        break;
      case "binary":
      case "unary":
      case "dyn.truthy":
      case "tag.test":
      case "vec.len":
      case "vec.set_length":
      case "if.stmt":
      case "while.loop":
      case "for.loop":
        return;
    }
    // Includes closure captures, global and aggregate stores, unknown calls
    // and ordinary JS property operations that could execute user code.
    for (const value of directUses(i)) mark(value, ESCAPE);
  }
  if (fn.asyncPlan || fn.funcKind === "async" || fn.funcKind === "generator") opaque();
  for (const block of fn.blocks) {
    for (const root of block.instrs) forEachInstrDeep(root, visit);
    const t = block.terminator;
    if (t.kind === "return") for (const value of t.values) mark(value, RETURN);
    if (t.kind === "br") branch(t.branch);
    if (t.kind === "br_if") {
      branch(t.ifTrue);
      branch(t.ifFalse);
    }
  }
  const escapes = new Set<number>();
  const returned = new Set<number>();
  function update(summaries: ReadonlyMap<IrFunction, PreparedParameterEscapes>) {
    const before = escapes.size + returned.size;
    for (const { target, args, result } of calls) {
      const summary = summaries.get(target)!;
      for (const index of summary.escapes) mark(args[index]!, ESCAPE);
      for (const index of summary.returned) alias(result, args[index]!);
    }
    for (const value of pending) {
      pending.delete(value);
      for (const source of inputs.get(value) ?? []) mark(source, flags.get(value)!);
    }
    fn.params.forEach(({ value }, index) => {
      const bits = flags.get(value) ?? 0;
      if (bits & ESCAPE) escapes.add(index);
      if (bits & RETURN) returned.add(index);
    });
    return before !== escapes.size + returned.size;
  }
  return { calls, update, summary: { escapes, returned } };
}

// js.extern.is_undefined can dispatch to a host provider before policy selection.
const nonRetainingTests = new Set([
  "js.value.is_string",
  "js.value.is_number",
  "js.value.is_function",
  "js.value.is_boolean",
  "js.value.to_boolean",
  "js.value.strict_eq",
]);

/** Compute separately from must-alias facts: two possible returns are two
 * backward edges, even though neither is an unconditional identity result. */
export function preparedParameterEscapes(
  functions: readonly IrFunction[],
): ReadonlyMap<IrFunction, PreparedParameterEscapes> {
  const resolve = directTargets(functions);
  const bodies = new Map(functions.map((fn) => [fn, escapeBody(fn, resolve)]));
  const results = new Map(functions.map((fn) => [fn, bodies.get(fn)!.summary]));
  const callers = callersOf(bodies);
  const pending = new Set(functions);
  for (const fn of pending) {
    pending.delete(fn);
    if (bodies.get(fn)!.update(results)) for (const caller of callers.get(fn) ?? []) pending.add(caller);
  }
  return results;
}
