// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A cyclic index (i + offsets) % period over a literal, before dynamic legalization. */
import { remainderFallback } from "./integer-divisions.js";
import type { IrFunction, IrInstr, IrInstrForLoop, IrValueId } from "../core/nodes.js";
import { instructionsOf } from "./loop-constants.js";
import { asVal } from "../core/types.js";

type Defs = ReadonlyMap<IrValueId, IrInstr>;

/** Both arms of emitNumberRemainder must agree for a small nonnegative integer dividend. */
function remainder(i: IrInstr) {
  if (i.kind !== "if" || i.then.length !== 5) return;
  const [left, right, rem, number, signed] = i.then;
  const slow = remainderFallback(i);
  if (!slow) return;
  if (
    left?.kind !== "unary" ||
    left.op !== "i64.trunc_f64_s" ||
    left.rand !== slow.args[0] ||
    right?.kind !== "unary" ||
    right.op !== "i64.trunc_f64_s" ||
    right.rand !== slow.args[1] ||
    rem?.kind !== "binary" ||
    rem.op !== "i64.rem_s" ||
    rem.lhs !== left.result ||
    rem.rhs !== right.result ||
    number?.kind !== "unary" ||
    number.op !== "f64.convert_i64_s" ||
    number.rand !== rem.result ||
    signed?.kind !== "binary" ||
    signed.op !== "f64.copysign" ||
    signed.lhs !== number.result ||
    signed.rhs !== left.rand ||
    signed.result !== i.thenValue
  )
    return;
  return { dividend: left.rand, divisor: right.rand };
}

type Offset = { slot: number } | { value: IrValueId };

/** Depth three gives at most eight terms below 2^27, including the counter. Every sum fits signed i32. */
export const OFFSET_LIMIT = 2 ** 27;
export function cyclicIndex(fn: IrFunction, loop: IrInstrForLoop, defs: Defs, index: IrInstr, counter: number) {
  const parts = remainder(index);
  if (!parts) return;
  const divisor = defs.get(parts.divisor);
  if (divisor?.kind !== "const" || divisor.value.kind !== "f64") return;
  const period = divisor.value.value;
  if (!Number.isInteger(period) || period < 1) return;
  const offsets: Offset[] = [];
  const inside = instructionsOf(loop);
  let base = 0,
    steps = 0;
  function term(id: IrValueId, depth: number): boolean {
    if (depth > 3) return false;
    const i = defs.get(id);
    if (i?.kind === "const" && i.value.kind === "f64") {
      const n = i.value.value;
      if (!Number.isInteger(n) || n < 0 || n >= OFFSET_LIMIT) return false;
      base += n;
    } else if (!i || !inside.has(i)) {
      // Reuse the already computed value, including any earlier ToNumber.
      const type = i ? i.resultType : fn.params.find((p) => p.value === id)?.type;
      if (!type || asVal(type)?.kind !== "f64") return false;
      offsets.push({ value: id });
    } else if (!loop.body.includes(i)) return false;
    else if (i.kind === "binary" && i.op === "f64.add") return term(i.lhs, depth + 1) && term(i.rhs, depth + 1);
    else if (i.kind === "slot.read" && asVal(i.resultType!)?.kind === "f64") {
      if (i.slotIndex === counter) steps++;
      else offsets.push({ slot: i.slotIndex });
    } else return false;
    return true;
  }
  if (term(parts.dividend, 0) && steps === 1 && offsets.length) return { offsets, period, base };
}
