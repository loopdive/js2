// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The digits of an integer and of a number with few decimals (`12.25`, `0.1`), without the general algorithm (`number-ryu-digits.ts`). */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { blockLoop, f64Const, i32Const, ifEmpty, increment, localGet, localSet, localTee } from "./emit-idioms.js";

const MOST_DECIMALS = 6;
/** Such a number has at most 15 digits, and no two decimals of at most 15 digits are the same double. */
const LIMIT = 10 ** (15 - MOST_DECIMALS);

export const SHORT_DECIMAL_LOCALS: readonly LocalDef[] = [
  { name: "power", type: { kind: "f64" } },
  { name: "scaled", type: { kind: "f64" } },
  { name: "exponent", type: { kind: "i32" } },
];

/** Below it each integer has a double of its own, and a shorter decimal reads as another one. */
const INTEGERS = 2 ** 53;

/**
 * Returns `(digits, exponent)` of the positive number in local `value`, if it is an integer below {@link INTEGERS}, maybe
 * with zeros at its end, or a fraction below {@link LIMIT} with at most {@link MOST_DECIMALS} decimals. The least power of
 * ten that makes an integer of a fraction is found by the way back:
 * `integer / power` is rounded once, as reading the text is, so if it answers `value`, the text reads as `value`.
 * The locals are {@link SHORT_DECIMAL_LOCALS} from `first` on.
 */
export function returnShortDecimal(value: number, first: number): NeutralInstr[] {
  const [power, scaled, exponent] = [first, first + 1, first + 2];
  const isBelow = (limit: number): NeutralInstr[] => [localGet(value), f64Const(limit), { op: "f64.lt" }];
  return [
    localGet(value),
    localGet(value),
    { op: "f64.nearest" },
    { op: "f64.eq" },
    ifEmpty<NeutralInstr>(
      [
        ...isBelow(INTEGERS),
        ifEmpty<NeutralInstr>([localGet(value), { op: "i64.trunc_sat_f64_s" }, i32Const(0), { op: "return" }]),
      ],
      [
        ...isBelow(LIMIT),
        ifEmpty<NeutralInstr>([
          f64Const(1),
          localSet(power),
          blockLoop<NeutralInstr>([
            ...increment(exponent, -1),
            localGet(value),
            localGet(power),
            f64Const(10),
            { op: "f64.mul" },
            localTee(power),
            { op: "f64.mul" },
            { op: "f64.nearest" },
            localTee(scaled),
            localGet(power),
            { op: "f64.div" },
            localGet(value),
            { op: "f64.eq" },
            ifEmpty<NeutralInstr>([
              localGet(scaled),
              { op: "i64.trunc_sat_f64_s" },
              localGet(exponent),
              { op: "return" },
            ]),
            localGet(exponent),
            i32Const(-MOST_DECIMALS),
            { op: "i32.gt_s" },
            { op: "br_if", depth: 0 },
          ]),
        ]),
      ],
    ),
  ];
}
