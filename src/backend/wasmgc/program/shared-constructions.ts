// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9025) Which constructors reach an allocation in a function that several `new` sites share (`__construct:<n>` of
 * `src/ir/program/dynamic-construct.ts`). The allocation reads its constructor from a parameter, so the answer is at
 * the calls.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CallOperands } from "./call-operands.js";
import { localOrigins } from "./local-origins.js";
import { rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";

/** The global that each direct call of a function of `shared` passes first, `undefined` where that is no global. */
export function constructorsPassedTo(
  mod: PhysicalModuleStorage<NeutralInstr>,
  shared: ReadonlySet<number>,
  { target, firstOperand }: CallOperands,
): ReadonlyMap<number, readonly (number | undefined)[]> {
  const passed = new Map<number, (number | undefined)[]>();
  if (shared.size === 0) return passed;
  const sought = seek([], mod, { calls: shared });
  for (const fn of mod.functions) {
    const calls = rowsOf(fn.body, sought);
    if (!calls.length) continue;
    const { origin } = localOrigins(fn);
    for (const row of calls) {
      const { ops, i, op } = siteAt(row);
      const callee = target(op);
      if (callee === undefined) continue;
      const passedConstructor = origin(ops, firstOperand(ops, i));
      const bindings = passed.get(callee) ?? [];
      bindings.push(passedConstructor?.op === "global.get" ? passedConstructor.index : undefined);
      passed.set(callee, bindings);
    }
  }
  return passed;
}
