// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8055, #9494) A sequence whose beginning is repeated until it fills a range, by copies of what is written already. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const, localGet, localSet, whileLoopInstrs } from "./emit-idioms.js";

/** min(a, b) of two i32 values pushed by `a` and `b`. */
export const minimum = (a: NeutralInstr[], b: NeutralInstr[]): NeutralInstr[] => [
  ...a,
  ...b,
  ...a,
  ...b,
  { op: "i32.lt_s" },
  { op: "select" },
];

/**
 * The first `filled` elements (at least one, unless `total` is 0 or less) of the range of `total` elements in the
 * sequence `data` pushes, repeated to its end. The range begins at 0, or at the local `start`. Each copy takes all that
 * is filled already, and the last one what is left. `filled` is changed.
 */
export function repeatToEnd(
  type: number,
  data: NeutralInstr[],
  { filled, total, start }: { readonly filled: number; readonly total: number; readonly start?: number },
): NeutralInstr[] {
  const behindFilled: NeutralInstr[] =
    start === undefined ? [localGet(filled)] : [localGet(start), localGet(filled), { op: "i32.add" }];
  return whileLoopInstrs([
    localGet(filled),
    localGet(total),
    { op: "i32.ge_s" },
    { op: "br_if", depth: 1 },
    ...data,
    ...behindFilled,
    ...data,
    start === undefined ? i32Const(0) : localGet(start),
    ...minimum([localGet(filled)], [localGet(total), localGet(filled), { op: "i32.sub" }]),
    { op: "sequence.copy", to: type, from: type },
    localGet(filled),
    localGet(filled),
    { op: "i32.add" },
    localSet(filled),
  ]);
}
