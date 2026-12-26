// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  directUses,
  forEachInstrDeep,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { directTargets } from "./prepared-return-facts.js";

type Call = { target: IrFunction; args: readonly IrValueId[]; result: IrValueId | null };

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
      case "memory.load":
      case "memory.store":
      case "memory.bulk":
      case "memory.grow":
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
