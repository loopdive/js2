// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Folding or inlining the last call to a private function can leave a chain of unused bodies.
// Keep each unit and its ABI slot, but no instructions for the remaining passes to process.

import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitKind } from "../../shared/contracts/ir-unit-inventory.js";
import { isVersionRole } from "../../shared/contracts/identity-values.js";
import { rememberedByFunction } from "../analysis/function-answers.js";
import { functionContents } from "../analysis/function-contents.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { functionsWithKnownCallers } from "../analysis/known-callers.js";
import { mapArray, type IrFunction } from "../core/nodes.js";
import { retireAllocsOf } from "../passes/alloc-discipline.js";
import type { PreparedIrProgramProducerInput } from "../program/prepared-contracts.js";

// A folded program can consist entirely of initializers and private stubs.
// Neither a call to a host primitive nor an intrinsic can name a body to copy.
// The shared index includes nested arms, new closures and async states.
export function hasUnitReferences(functions: readonly IrFunction[]) {
  return functions.some((fn) => functionContents(fn).callables.some(({ ref }) => ref.binding.kind === "unit"));
}

/** Others, as the members of a class, are also found by what they belong to. */
const NAMED_BY_CALLS: ReadonlySet<IrUnitKind> = new Set<IrUnitKind>([
  "top-level-function",
  "nested-function",
  "function-expression",
  "arrow-function",
]);

/** A re-export can name either a declaration or one of its aliases. */
function candidatesOf(input: PreparedIrProgramProducerInput, exported: ReadonlySet<string>) {
  const candidates = new Set<IrUnitId>();
  const sources = new Set(
    input.inventory.sources.filter((s) => s.kind === "source" || s.kind === "entry").map((s) => s.id),
  );
  for (const { id, kind, sourceId } of input.inventory.allUnits)
    if (NAMED_BY_CALLS.has(kind) && sources.has(sourceId)) candidates.add(id);
  // (#10795) Only direct calls name the body that they run, and so it is with a version.
  for (const { id, role } of input.derivedUnits) if (role === "sealed-body" || isVersionRole(role)) candidates.add(id);
  if (exported.size && input.abi.entries) {
    for (const { id, intent } of input.abi.entries()) {
      if (intent.kind !== "callable" || !exported.has(id)) continue;
      const unit = intent.unitId ?? intent.targetUnitId;
      if (unit) candidates.delete(unit);
    }
  }
  return candidates;
}

export function withoutReplacedBodies(
  input: PreparedIrProgramProducerInput,
  exported: ReadonlySet<string>,
  before: readonly IrFunction[],
  after: readonly IrFunction[],
  allocations?: AllocSiteRegistry,
): readonly IrFunction[] {
  if (before === after || input.wholeRuntime || !input.abi.entries) return after;
  const candidates = candidatesOf(input, exported);
  if (!candidates.size) return after;

  // Before replacing calls, require a real caller and exclude values, closures and exports. A template with
  // no callers may be for another program. Opaque references cannot establish a closed call graph.
  let opaque = false;
  const direct = functionsWithKnownCallers(before, (i) => {
    if (
      i.kind === "raw.wasm" ||
      (i.kind === "call" && i.target.binding.kind === "support") ||
      ("provider" in i && i.provider) ||
      ("materializer" in i && i.materializer) ||
      ("boxProvider" in i && i.boxProvider)
    )
      opaque = true;
  });
  if (opaque || !direct.size) return after;

  const copies = new Map<IrUnitId, IrFunction>();
  const live = new Set<IrFunction>();
  for (const fn of after) {
    if (fn.asyncPlan) return after;
    if (candidates.has(fn.unitId) && direct.has(fn.unitId) && !fn.closureSubtype) copies.set(fn.unitId, fn);
    else live.add(fn);
  }
  if (!copies.size) return after;
  // Visit nested uses too. A large caller can retain a call that a smaller caller has replaced.
  for (const fn of live) {
    for (const { ref } of functionContents(fn).callables) {
      if (ref.binding.kind !== "unit") continue;
      const callee = copies.get(ref.binding.unitId);
      if (callee) live.add(callee);
    }
  }
  if (live.size === after.length) return after;
  return mapArray(after, (fn) => {
    if (live.has(fn)) return fn;
    retireAllocsOf(fn, allocations);
    return emptyBody(fn);
  });
}

// The reachability decision above belongs to the current program. The empty slot itself
// depends only on the original function, so an unchanged slot keeps its analysis results.
const emptyBody = rememberedByFunction((fn): IrFunction => {
  const block = fn.blocks[0]!;
  return { ...fn, slots: [], blocks: [{ ...block, instrs: [], terminator: { kind: "unreachable" } }] };
});
