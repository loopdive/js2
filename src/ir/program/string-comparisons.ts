// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8903) The String.prototype methods that compare the receiver's ToString with another string: `localeCompare`
 * (§22.1.3.12) and `isWellFormed` (§22.1.3.10).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { COMPOSED_BELOW } from "./dynamic-string-normalize.js";
import { BOOLEAN, CARRIER, booleanOf, carried } from "./dynamic-value-types.js";
import { argumentText } from "./string-operands.js";
import { positions } from "./string-positions.js";

/**
 * -1, 0 or 1 by the order of the code units: the order is the implementation's to define and a module without a host has
 * no collation data. Canonically equivalent strings must answer 0 though, which the code units show only of strings in
 * NFC, so two different strings of which one may not be are the run-time abort (the Unicode tables are not on this path).
 */
export function localeCompare(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [text, other, order] = [b.fresh(), b.fresh(), b.fresh()];
  const [composed, otherComposed, bothComposed, same, comparable] = Array.from({ length: 5 }, b.fresh);
  const composedInto = (string: IrValueId, into: IrValueId): IrInstr[] => {
    const carrier = b.fresh();
    return [
      carried(string, carrier),
      ...b.selectorCall("js.object.string-normalized-below", [carrier], COMPOSED_BELOW, into),
    ];
  };
  const body: IrInstr[] = [
    ...b.stringOf(instr, receiver, text),
    ...argumentText(b, instr, args[0], other),
    b.intrinsic(instr, "js.value.string_compare", [text, other], order),
    ...composedInto(text, composed),
    ...composedInto(other, otherComposed),
    booleanOf("i32.and", composed, otherComposed, bothComposed),
    { kind: "unary", op: "i32.eqz", rand: order, result: same, resultType: BOOLEAN },
    booleanOf("i32.or", same, bothComposed, comparable),
  ];
  const number = positions(b.fresh, body).asNumber(order);
  return [
    ...body,
    b.branch(
      comparable,
      (r) => [b.intrinsic(instr, "js.number.box", [number], r)],
      (r) => b.abort(instr, "String.prototype.localeCompare of a string whose normal form is not known", r),
      result,
      CARRIER,
    ),
  ];
}

/** Whether `toWellFormed` leaves the string as it is. */
export function isWellFormed(b: ObjectStaticBuilders, { instr, receiver }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [text, carrier, wellFormed, same] = Array.from({ length: 4 }, b.fresh);
  return [
    ...b.stringOf(instr, receiver, text),
    carried(text, carrier),
    realmCall("js.object.string-to-well-formed", [carrier], wellFormed),
    b.intrinsic(instr, "js.value.strict_eq", [carrier, wellFormed], same),
    b.intrinsic(instr, "js.boolean.box", [same], result),
  ];
}
