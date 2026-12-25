// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8402) The realm's `Math.random`: the shared generator (`src/wasm/physical/math-random.ts`) over a state global of
 * this module. `native-source-objects.ts` serves `js.object.math-random` by calling `next`.
 */
import { MATH_RANDOM_SEED, MATH_RANDOM_STATE, buildMathRandomBody } from "../../../wasm/physical/math-random.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

/** The row's one helper is the generator's step ({@link reserveMathRandom}), bound at reservation. */
export const MATH_RANDOM_ROWS: Readonly<Record<"js.object.math-random", NativeSourceObjectRow>> = {
  "js.object.math-random": {
    signature: { params: [], results: [{ kind: "f64" }] },
    body: (_dependencies, _tx, _helpers, [next]) => ({ locals: [], body: [{ op: "call", funcIdx: next! }] }),
  },
};

export function reserveMathRandom(tx: PhysicalModuleReservations, realmKey: string) {
  const state = realmKey + MATH_RANDOM_STATE;
  const next = realmKey + ":math-random:next";
  return {
    state: tx.reserveGlobal(state, state, { kind: "i64" }, true),
    next: tx.reserveFunction(next, next, { params: [], results: [{ kind: "f64" }] }),
  };
}
export type MathRandomReservations = ReturnType<typeof reserveMathRandom>;

export function fillMathRandom(tx: PhysicalModuleReservations, { state, next }: MathRandomReservations): void {
  tx.fillGlobal(state, [{ op: "i64.const", value: MATH_RANDOM_SEED }]);
  tx.fillFunction(next, { locals: [], body: buildMathRandomBody(tx.physicalIndex(state)) });
}
