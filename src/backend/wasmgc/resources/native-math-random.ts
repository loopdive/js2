// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8402) The realm's `Math.random` (§21.3.2.27): an implementation-defined generator over one mutable i64 state, a
 * module global seeded at instantiation (the standalone platform has no entropy source; its clock is frozen too).
 * The step is xorshift64* (Vigna 2016): three shifts of the state, then the top 53 bits of the state times an odd
 * constant, scaled into [0, 1). `native-source-objects.ts` serves `js.object.math-random` by calling `next`.
 */
import type { Instr } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";

/** Any non-zero state; the legacy standalone generator's (`src/codegen/math-helpers.ts`). */
const SEED = 0x123456789abcdefn;
const MULTIPLIER = 0x2545f4914f6cdd1dn;
/** A 53-bit integer, which `f64.convert_i64_s` reads exactly; scaled by 2^-53 it is in [0, 1). */
const RESULT_BITS = 53n;

export function reserveMathRandom(tx: PhysicalModuleReservations, realmKey: string) {
  const key = realmKey + ":math-random:";
  return {
    state: tx.reserveGlobal(key + "state", key + "state", { kind: "i64" }, true),
    next: tx.reserveFunction(key + "next", key + "next", { params: [], results: [{ kind: "f64" }] }),
  };
}
export type MathRandomReservations = ReturnType<typeof reserveMathRandom>;

export function fillMathRandom(tx: PhysicalModuleReservations, { state, next }: MathRandomReservations): void {
  tx.fillGlobal(state, [{ op: "i64.const", value: SEED }]);
  const index = tx.physicalIndex(state);
  const shift = (op: "i64.shl" | "i64.shr_u", bits: bigint): Instr[] => [
    { op: "global.get", index },
    { op: "global.get", index },
    { op: "i64.const", value: bits },
    { op },
    { op: "i64.xor" },
    { op: "global.set", index },
  ];
  tx.fillFunction(next, {
    locals: [],
    body: [
      ...shift("i64.shr_u", 12n),
      ...shift("i64.shl", 25n),
      ...shift("i64.shr_u", 27n),
      { op: "global.get", index },
      { op: "i64.const", value: MULTIPLIER },
      { op: "i64.mul" },
      { op: "i64.const", value: 64n - RESULT_BITS },
      { op: "i64.shr_u" },
      { op: "f64.convert_i64_s" },
      { op: "f64.const", value: 2 ** -Number(RESULT_BITS) },
      { op: "f64.mul" },
    ],
  });
}
