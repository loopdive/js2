// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots } from "../../../wasm/model/module-records.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { openingBlock, type PackedFunction, type PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { isFoldable, zero } from "./foldable-code.js";
import { guardedBridge } from "./receiver-arguments.js";

export const MAX_SINGLE_USE_COST = 80;
const CHEAP_SINGLE_USE = 24;
const MAX_TREE_CODE = 1600;
const MAX_TREE_LOCALS = 112;
const MAX_TREE_HELPERS = 8;
const MAX_TREE_DEPTH = 6;
const MAX_TINY_HELPER = 64;
/** What a function consists of that only passes its arguments on. */
const PASSES_ON: ReadonlySet<LoweredInstr["op"]> = new Set([
  "local.get",
  "call",
  "return_call",
  "drop",
  "return",
  "i32.const",
  "object.null",
] as const satisfies readonly NeutralInstr["op"][]);

/** A private function that a copied method brings along: as part of the copy where it is `inline`, or as its own copy. */
export type Helper = {
  readonly entry: number;
  readonly fn: PackedFunction;
  readonly abi: FuncTypeDef;
  readonly inline: boolean;
  readonly repeat: boolean;
  /** By the rows of their calls. */
  readonly children: ReadonlyMap<number, Helper>;
};
export type HelperTree = {
  readonly children: ReadonlyMap<number, Helper>;
  readonly cost: number;
  readonly locals: number;
};
/** Binaryen can erase a private one-use call, including its transitive one-use callees. */
export function singleUseRisk(
  mod: PackedStorage & { invocationContext?: InvocationContextSlots },
  target: (row: number) => number | undefined,
) {
  const { code } = mod;
  type Edge = { owner: number; entry: number; row: number; repeat: boolean };
  const outgoing: Edge[][] = mod.functions.map(() => []);
  const incoming: Edge[][] = mod.functions.map(() => []);
  const calls = new Uint8Array(mod.functions.length);
  const external = new Set<number>();
  const address = (handle: number) => external.add(physicalFunctionIndex(mod, handle));
  const observeAddress = (op: LoweredInstr) => {
    if (op.op === "function.value") address(op.function);
  };
  for (const [owner, fn] of mod.functions.entries()) {
    const visits = new Map<number, number>();
    const pending = [{ list: fn.list, repeat: false }];
    while (pending.length) {
      const { list, repeat } = pending.pop()!;
      const visitsBefore = visits.get(list) ?? 0;
      if (visitsBefore >= 2) continue;
      visits.set(list, visitsBefore + 1);
      for (let row = code.start(list); row < code.end(list); row++) {
        for (const inner of code.nestedIn(row)) pending.push({ list: inner, repeat: repeat || code.is(row, "loop") });
        if (code.is(row, "function.value")) address(code.word(row, 0));
        const entry = target(row);
        if (entry === undefined || !mod.functions[entry]) continue;
        const edge = { owner, entry, row, repeat };
        outgoing[owner]!.push(edge);
        incoming[entry]!.push(edge);
        if (calls[entry]! < 2) calls[entry] = calls[entry]! + 1;
      }
    }
  }
  for (const global of mod.globals) walkInstructionDag(global.init, observeAddress);
  for (const element of mod.elements) {
    walkInstructionDag(element.offset, observeAddress);
    element.funcIndices.forEach(address);
  }
  mod.declaredFuncRefs.forEach(address);
  for (const { desc } of mod.exports) if (desc.kind === "func") address(desc.index);
  if (mod.startFuncIdx !== undefined) address(mod.startFuncIdx);

  const memo = new Map<number, number>();
  function size(entry: number, active: Set<number>): number {
    const fn = mod.functions[entry];
    if (!fn || fn.exported || calls[entry] !== 1 || external.has(entry)) return 0;
    const known = memo.get(entry);
    if (known !== undefined) return known;
    if (active.size >= MAX_SINGLE_USE_COST || active.has(entry)) return MAX_SINGLE_USE_COST + 1;
    active.add(entry);
    let cost = fn.locals.length;
    const pending = [fn.list];
    while (pending.length && cost <= MAX_SINGLE_USE_COST) {
      for (const row of code.rowsOf(pending.pop()!)) {
        if (++cost > MAX_SINGLE_USE_COST) break;
        const callee = target(row);
        if (callee !== undefined) cost += size(callee, active);
        pending.push(...Array.from(code.nestedIn(row)));
      }
    }
    active.delete(entry);
    memo.set(entry, cost);
    return cost;
  }
  function risk(rows: readonly number[]) {
    let cost = 0;
    let calls = 0;
    const pending = [rows];
    while (pending.length && cost <= MAX_SINGLE_USE_COST) {
      for (const row of pending.pop()!) {
        const callee = target(row);
        const added = callee === undefined ? 0 : size(callee, new Set());
        cost += added;
        // Very small leaf bodies remain eligible for ordinary multi-use inlining.
        if (added > CHEAP_SINGLE_USE) calls++;
        if (cost > MAX_SINGLE_USE_COST) break;
        for (const inner of code.nestedIn(row)) pending.push(code.rowsOf(inner));
      }
    }
    return { code: cost, calls };
  }

  // Ignore a dead adapter when deciding whether a second raw edge will
  // survive. Address-taken functions are conservatively live roots.
  let reachable: Set<number> | undefined;
  function live() {
    if (reachable) return reachable;
    reachable = new Set(external);
    for (const [i, fn] of mod.functions.entries()) if (fn.exported) reachable.add(i);
    for (const owner of reachable) for (const edge of outgoing[owner] ?? []) reachable.add(edge.entry);
    return reachable;
  }
  const cold = (fn: PackedFunction) => /^__module_.*_chunk_/.test(fn.name);
  const types = indexPhysicalTypes(mod.types).entries;
  const sourceTags = new Set(
    mod.invocationContext?.sourceMethods?.targets.map(({ handle }) => physicalFunctionIndex(mod, handle)),
  );
  function sourceBoundary(fn: PackedFunction) {
    const guard = openingBlock(code, fn.list)?.block;
    const tag = guard?.body[7];
    return tag?.op === "i32.const" && sourceTags.has(tag.value) && guardedBridge(guard!, types);
  }
  const thin = (owner: number, entry: number) => {
    const fn = mod.functions[owner]!;
    return (
      !external.has(owner) &&
      !fn.exported &&
      !fn.locals.length &&
      !cold(fn) &&
      outgoing[owner]!.length === 1 &&
      outgoing[owner]![0]!.entry === entry &&
      code.rowsOf(fn.list).every((row) => PASSES_ON.has(code.name(row)))
    );
  };
  function tree(root: number, caller: number, sig: (i: number) => FuncTypeDef | undefined): HelperTree | undefined {
    const upstream = new Set([root, caller]);
    for (const entry of upstream) for (const edge of incoming[entry] ?? []) upstream.add(edge.owner);
    const reachable = live();
    let cost = 0;
    let locals = 0;
    let count = 0;
    const sizes = new Map<number, number>();
    function measure(list: number, depth = 0): number {
      const known = sizes.get(list);
      if (known !== undefined) return known;
      if (depth > 100) return MAX_TREE_CODE + 1;
      let size = code.end(list) - code.start(list);
      for (let row = code.start(list); row < code.end(list) && size <= MAX_TREE_CODE; row++)
        for (const inner of code.nestedIn(row)) size += measure(inner, depth + 1);
      sizes.set(list, size);
      return size;
    }
    function gather(
      owner: number,
      depth: number,
      repeat: boolean,
      folded: boolean,
    ): ReadonlyMap<number, Helper> | undefined {
      if (depth > MAX_TREE_DEPTH) return;
      const result = new Map<number, Helper>();
      for (const edge of outgoing[owner]!) {
        const fn = mod.functions[edge.entry]!;
        if (fn.exported || external.has(edge.entry) || cold(fn)) continue;
        const uses = incoming[edge.entry]!;
        if (uses.length > 2 || uses.filter((use) => use.owner === owner).length !== 1) continue;
        const alternate = uses.find((use) => use !== edge);
        const twoUse = alternate !== undefined;
        if (alternate && reachable.has(alternate.owner) && !thin(alternate.owner, edge.entry)) continue;
        const size = measure(fn.list);
        cost += size;
        if (cost > MAX_TREE_CODE) return;
        // A small guarded call can point back into the original recursive
        // component. Leave that call shared and stop here; never copy it.
        if (upstream.has(edge.entry)) {
          if (size > MAX_TINY_HELPER) return;
          continue;
        }
        if (++count > MAX_TREE_HELPERS) return;
        const abi = sig(edge.entry);
        if (!abi) return;
        const inline =
          folded &&
          code.is(edge.row, "call") &&
          (twoUse || size <= MAX_TINY_HELPER) &&
          isFoldable(code, fn.list, { left: MAX_TREE_CODE });
        const repeats = repeat || edge.repeat;
        // A two-use runtime adapter can otherwise fold into the old callee
        // and leave a new full call on the hot path. Pull it into the copy.
        if (twoUse && !inline) return;
        // Include private clones in the potential frame. Binaryen is meant
        // to fold them into this region, so their slots still cost space.
        locals += fn.locals.length + abi.params.length;
        if (locals > MAX_TREE_LOCALS) return;
        if (inline) {
          cost += abi.params.length + (repeats ? 2 * fn.locals.length : 0);
          if (cost > MAX_TREE_CODE || fn.locals.some(({ type }) => !zero(type) && type.kind !== "ref")) return;
        }
        // The small thunk is backend scaffolding, but its source-level
        // method still needs its own independent inlining decision.
        const children = sourceBoundary(fn)
          ? new Map<number, Helper>()
          : gather(edge.entry, depth + 1, repeats && inline, inline);
        if (!children) return;
        result.set(edge.row, { entry: edge.entry, fn, abi, inline, repeat: repeats, children });
      }
      return result;
    }
    const children = gather(root, 0, false, true);
    return children && { children, cost, locals };
  }
  return { risk, tree };
}
