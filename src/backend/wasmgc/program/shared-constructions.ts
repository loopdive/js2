// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9025) Which constructors reach an allocation in a function that several `new` sites share (`__construct:<n>` of
 * `src/ir/program/dynamic-construct.ts`). The allocation reads its constructor from a parameter, so the answer is at
 * the calls.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CallOperands } from "./call-operands.js";
import { localOrigins, type Site } from "./local-origins.js";

/** The global that each direct call of a function of `shared` passes first, `undefined` where that is no global. */
export function constructorsPassedTo(
  mod: PhysicalModuleStorage<NeutralInstr>,
  shared: ReadonlySet<number>,
  { target, firstOperand }: CallOperands,
): ReadonlyMap<number, readonly (number | undefined)[]> {
  const passed = new Map<number, (number | undefined)[]>();
  if (shared.size === 0) return passed;
  for (const fn of mod.functions) {
    const calls: { readonly site: Site; readonly callee: number }[] = [];
    const { origin } = localOrigins(fn, (ops, i, op) => {
      const callee = target(op);
      if (callee !== undefined && shared.has(callee)) calls.push({ site: [ops, i], callee });
    });
    for (const {
      site: [ops, i],
      callee,
    } of calls) {
      const passedConstructor = origin(ops, firstOperand(ops, i));
      const bindings = passed.get(callee) ?? [];
      bindings.push(passedConstructor?.op === "global.get" ? passedConstructor.index : undefined);
      passed.set(callee, bindings);
    }
  }
  return passed;
}
