// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunction } from "@loopdive/js2-core/ir/core/nodes.js";
import { forEachPreparedIrInstruction } from "@loopdive/js2-core/ir/runtime/prepared-instructions.js";
import type { IrUnitId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";

type Functions = ReadonlyMap<IrUnitId, IrFunction>;

/** All that the functions `roots` call or make closures of, themselves included. */
function reachedFrom(roots: readonly IrFunction[], functions: Functions): Set<IrFunction> {
  const reached = new Set(roots);
  // A set also visits what is added on the way.
  for (const fn of reached)
    forEachPreparedIrInstruction(fn, (instruction) => {
      const target =
        instruction.kind === "call"
          ? instruction.target
          : instruction.kind === "closure.new"
            ? instruction.liftedFunc
            : undefined;
      const callee = target?.binding.kind === "unit" && functions.get(target.binding.unitId);
      if (callee) reached.add(callee);
    });
  return reached;
}

/**
 * The functions that only the bodies `replaced` needed, once `functions` holds others in their place. The JavaScript
 * frontend made them for the facade: how a value of any kind becomes a text, or what a failed write throws.
 */
export function neededOnlyBy(replaced: readonly IrFunction[], functions: Functions): ReadonlySet<IrUnitId> {
  const ids = new Set(replaced.map(({ unitId }) => unitId));
  const needed = [...reachedFrom(replaced, functions)].filter(({ unitId }) => !ids.has(unitId));
  const others = [...functions.values()].filter((fn) => !needed.includes(fn));
  const kept = reachedFrom(others, functions);
  return new Set(needed.filter((fn) => !kept.has(fn)).map(({ unitId }) => unitId));
}
