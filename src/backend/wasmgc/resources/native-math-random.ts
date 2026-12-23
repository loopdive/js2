// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8402) The realm's `Math.random`: the shared generator (`src/wasm/physical/math-random.ts`) over a state global of
 * this module. `native-source-objects.ts` serves `js.object.math-random` by calling `next`.
 */
import { MATH_RANDOM_SEED, buildMathRandomBody } from "../../../wasm/physical/math-random.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";

export function reserveMathRandom(tx: PhysicalModuleReservations, realmKey: string) {
  const key = realmKey + ":math-random:";
  return {
    state: tx.reserveGlobal(key + "state", key + "state", { kind: "i64" }, true),
    next: tx.reserveFunction(key + "next", key + "next", { params: [], results: [{ kind: "f64" }] }),
  };
}
export type MathRandomReservations = ReturnType<typeof reserveMathRandom>;

export function fillMathRandom(tx: PhysicalModuleReservations, { state, next }: MathRandomReservations): void {
  tx.fillGlobal(state, [{ op: "i64.const", value: MATH_RANDOM_SEED }]);
  tx.fillFunction(next, { locals: [], body: buildMathRandomBody(tx.physicalIndex(state)) });
}
