// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10470) Every live field of this local literal is an enumerable string data property. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { PackedNewValues } from "./new-values.js";

export function countFields(
  packed: PackedFunction,
  source: IrInstr,
  slots: ReadonlyMap<string, number>,
  initial: ReadonlyMap<string, number>,
): IrInstr[] {
  const values = new PackedNewValues(packed);
  const out: IrInstr[] = [];
  const zero = values.constantWord(0, source, out);
  let lhs = zero;
  for (const [key, value] of initial) {
    const slotIndex = slots.get(key);
    const field =
      slotIndex === undefined
        ? (value as IrValueId)
        : values.define({ kind: "slot.read", slotIndex }, { kind: "val", val: { kind: "externref" } }, source, out);
    const truth = values.intrinsic("js.value.to_boolean", field, source, out);
    const rhs = values.word({ kind: "binary", op: "i32.ne", lhs: truth, rhs: zero }, source, out);
    lhs = values.word({ kind: "binary", op: "i32.add", lhs, rhs }, source, out);
  }
  out.push({
    kind: "unary",
    op: "f64.convert_i32_s",
    rand: lhs,
    result: source.result,
    resultType: source.resultType,
    site: source.site,
  });
  return out;
}
