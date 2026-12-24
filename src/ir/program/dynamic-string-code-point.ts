// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { codePointValue } from "./string-operands.js";
import { positions } from "./string-positions.js";

/**
 * (#8859) §22.1.3.4: ToString of the receiver, then ToIntegerOrInfinity(position); `undefined` where that is no index of
 * the string, else the code point there (a lone surrogate is its own).
 */
export function codePointAt(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [text, subject, number] = [b.fresh(), b.fresh(), b.fresh()];
  const body: IrInstr[] = [
    ...b.stringOf(instr, receiver, text),
    carried(text, subject),
    ...(args[0] === undefined ? [numberConst(0, number)] : b.toNumber(instr, args[0], number)),
  ];
  const p = positions(b.fresh, body);
  const at = p.integer(number);
  const isIndex = p.both(p.below(p.constant(-1), at), p.below(at, p.length(text)));
  const codePoint: Arm = (r) => {
    const read: IrInstr[] = [];
    const value = positions(b.fresh, read).asNumber(codePointValue(b, read, subject, at));
    return [...read, b.intrinsic(instr, "js.number.box", [value], r)];
  };
  return [
    ...body,
    b.branch(isIndex, codePoint, (r) => [b.intrinsic(instr, "js.value.undefined", [], r)], result, CARRIER),
  ];
}
