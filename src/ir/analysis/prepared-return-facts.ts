// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  asValueId,
  forEachInstrDeep,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { irValueTypes } from "./value-types.js";
import { slotSsaOf, type SlotDef } from "./slot-ssa.js";
import { preparedIntegerContexts, type IntegerTarget as Target } from "./prepared-integer-contexts.js";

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

type Types = ReadonlyMap<IrValueId, IrType>;

function join(old: PreparedResult | undefined, add: PreparedResult): PreparedResult {
  if (!old) return add;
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

// Slot SSA merges at loop headers and where blocks join. Follow every
// predecessor, including the default entry; never choose the last write.
function inputs(def: SlotDef | undefined) {
  if (!def) return;
  const visited = new Set([def]),
    sources: IrValueId[] = [];
  for (const node of visited) {
    if (node.kind === "merge") for (const item of node.inputs) visited.add(item);
    else if (node.kind === "write") sources.push(node.write.value);
    else return;
  }
  return sources.length ? sources : undefined;
}

function returnFlow(
  fn: IrFunction,
  types: Types,
  targets: ReadonlyMap<IrInstrCall, Target>,
  returnedArgument: number | undefined,
  owners: Map<IrInstrCall, IrFunction>,
  purpose: "returns" | "predicates" = "returns",
) {
  const values = new Map<IrValueId, PreparedResult>();
  const users = new Map<IrValueId, Set<IrValueId>>();
  const pending = new Set<IrValueId>();
  const operations: IrInstr[] = [];
  const incomplete = new Set<IrValueId>();
  const out = asValueId(fn.valueCount);
  const calls: { target: IrFunction; result: IrValueId; args: readonly IrValueId[] }[] = [];
  const blocks = new Map(fn.blocks.map((block) => [block.id, block]));
  const slots = fn.slots?.length ? slotSsaOf(fn) : undefined;
  function offer(value: IrValueId, add: PreparedResult) {
    if (purpose === "predicates") return;
    const old = values.get(value),
      next = join(old, add);
    if (old === next) return;
    values.set(value, next);
    pending.add(value);
  }
  function edge(value: IrValueId | null | undefined, dest: IrValueId) {
    if (value == null) {
      incomplete.add(dest);
      offer(dest, unknown);
      return;
    }
    const uses = users.get(value) ?? new Set<IrValueId>();
    if (uses.has(dest)) return;
    uses.add(dest);
    users.set(value, uses);
    if (purpose === "returns" && values.has(value)) pending.add(value);
  }
  function branch(b: IrBranch) {
    blocks.get(b.target)?.blockArgs.forEach((value, k) => edge(b.args[k], value));
  }
  fn.params.forEach(({ value }, parameter) => offer(value, { kind: "argument", parameter }));
  if (fn.resultTypes.length !== 1 || fn.asyncPlan || fn.funcKind === "generator" || fn.funcKind === "async")
    offer(out, unknown);
  if (returnedArgument !== undefined) offer(out, { kind: "argument", parameter: returnedArgument });
  let opaque = !!fn.asyncPlan || fn.funcKind === "generator" || fn.funcKind === "async";
  function visit(i: IrInstr) {
    if (i.kind === "early.return") return edge(i.value, out);
    if (i.kind === "raw.wasm") {
      opaque = true;
      offer(out, unknown);
    }
    const result = i.result;
    if (i.kind === "call") {
      const target = targets.get(i);
      // The unprofiled inliner supplies only physical unit edges. A shared
      // fallback cannot own a predicate fold or supply an integer result.
      if (i.sharedMethodArity !== undefined && target?.kind !== "guarded") {
        if (result !== null) offer(result, unknown);
        return;
      }
      if (target) owners.set(i, fn);
      if (result === null) return;
      if (target?.kind === "unit") {
        operations.push(i);
        if (purpose === "returns") calls.push({ target: target.target, args: i.args, result });
        return;
      }
      // Even a monomorphic observed method may be replaced before execution.
    } else if (result === null) return;
    if (i.kind === "if" || i.kind === "select") {
      edge(i.kind === "if" ? i.thenValue : i.whenTrue, result);
      return edge(i.kind === "if" ? i.elseValue : i.whenFalse, result);
    }
    if (i.kind === "slot.read") {
      const sources = inputs(slots?.reaching.get(result));
      if (!sources) return offer(result, unknown);
      for (const source of sources) edge(source, result);
      return;
    }
    if (i.kind === "coerce.to_externref") {
      const source = types.get(i.value);
      if (source?.kind === "val" && source.val.kind === "externref") return edge(i.value, result);
    }
    operations.push(i);
    if (purpose === "returns") offer(result, leaf(i));
  }
  for (const block of fn.blocks) {
    for (const root of block.instrs) forEachInstrDeep(root, visit);
    const t = block.terminator;
    if (t.kind === "return") edge(t.values.length === 1 ? t.values[0] : undefined, out);
    if (t.kind === "br") branch(t.branch);
    if (t.kind === "br_if") {
      branch(t.ifTrue);
      branch(t.ifFalse);
    }
  }
  function update(results: ReadonlyMap<IrFunction, PreparedResult>) {
    for (const { target, result, args } of calls) {
      const fact = results.get(target);
      if (fact?.kind === "argument") edge(args[fact.parameter], result);
      else if (fact) offer(result, fact);
    }
    for (const id of pending) {
      pending.delete(id);
      for (const dest of users.get(id) ?? []) offer(dest, values.get(id)!);
    }
    return values.get(out);
  }
  function close() {
    for (const id of users.keys()) if (!values.has(id)) offer(id, unknown);
    if (!values.has(out)) offer(out, unknown);
  }
  return {
    // Integer predicates reuse the graph, independently of the return solver and its per-value work lists.
    body: { out, users, incomplete, operations, opaque },
    calls,
    update,
    close,
  };
}

export function preparedReturnFacts(
  functions: readonly IrFunction[],
  types: ReadonlyMap<IrFunction, Types>,
  targets: ReadonlyMap<IrInstrCall, Target>,
  returnedArguments: ReadonlyMap<IrFunction, number>,
) {
  const callers = new Map<IrFunction, Set<IrFunction>>();
  const owners = new Map<IrInstrCall, IrFunction>();
  const flows = new Map(
    functions.map((fn) => [fn, returnFlow(fn, types.get(fn)!, targets, returnedArguments.get(fn), owners)]),
  );
  for (const [fn, flow] of flows)
    for (const { target } of flow.calls) {
      const list = callers.get(target) ?? new Set<IrFunction>();
      list.add(fn);
      callers.set(target, list);
    }
  const results = new Map<IrFunction, PreparedResult>();
  function solve() {
    const pending = new Set(functions);
    for (const fn of pending) {
      pending.delete(fn);
      const next = flows.get(fn)!.update(results);
      if (!next || next === results.get(fn)) continue;
      results.set(fn, next);
      for (const caller of callers.get(fn) ?? []) pending.add(caller);
    }
  }
  solve();
  // A cycle with no source is not evidence for a particular result.
  for (const flow of flows.values()) flow.close();
  solve();
  const { integerAt, inlinePredicates } = preparedIntegerContexts(
    (fn) => ({ body: flows.get(fn)!.body, types: types.get(fn)! }),
    targets,
    owners,
  );
  return { results, integerAt, inlinePredicates };
}

// Without profile data there is no need to build the full ranking, effect
// or escape plan. Request only the return graphs reached by accepted inlines.
export function directInlinePredicates(targets: ReadonlyMap<IrInstrCall, Target>) {
  const owners = new Map<IrInstrCall, IrFunction>();
  const cache = new Map<IrFunction, { body: ReturnType<typeof returnFlow>["body"]; types: Types }>();
  function flow(fn: IrFunction) {
    let entry = cache.get(fn);
    if (!entry) {
      const types = irValueTypes(fn);
      entry = { types, body: returnFlow(fn, types, targets, undefined, owners, "predicates").body };
      cache.set(fn, entry);
    }
    return entry;
  }
  const { inlinePredicates } = preparedIntegerContexts(flow, targets, owners);
  return (caller: IrFunction, call: IrInstrCall, callee: IrFunction) => {
    flow(caller);
    return inlinePredicates(caller, call, callee);
  };
}
