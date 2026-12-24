// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8903) §22.1.3.16 / §22.1.3.17: `padEnd` and `padStart`, StringPad of the receiver's ToString. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, unlessUndefined } from "./dynamic-realm-calls.js";
import { withinStringLimit } from "./dynamic-string-repeat.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, STRING, booleanOf, carried, numberConst } from "./dynamic-value-types.js";
import { substringText } from "./string-operands.js";
import { positions, stringLength } from "./string-positions.js";

/**
 * StringPaddingBuiltinsImpl (§22.1.3.17.1): ToLength of the first argument, which is compared before the filler is
 * converted, then the filler (a space where it is `undefined`) as often as it takes, cut to length, at the string's
 * `start` or end. A string that is long enough, and any with an empty filler, answers itself.
 */
export const pad =
  (start: boolean) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr, receiver, args } = call;
    const [text, number, wanted, length, longer] = Array.from({ length: 5 }, b.fresh);
    const itself: Arm = (r) => [carried(text, r)];
    /** The filler repeated and cut to the missing length, joined to the string; the filler holds a code unit. */
    const joined =
      (filler: IrValueId, fillerLength: IrValueId): Arm =>
      (r) => {
        const [subject, repeated, padding, whole] = Array.from({ length: 4 }, b.fresh);
        const body: IrInstr[] = [];
        const p = positions(b.fresh, body);
        const missing = p.sub(p.integer(wanted), p.integer(length));
        // One copy more than fits whole, which the cut then shortens.
        const copies = p.add(p.quotient(missing, p.integer(fillerLength)), p.constant(1));
        body.push(
          carried(filler, subject),
          realmCall("js.object.string-repeat", [subject, copies], repeated),
          ...substringText(b, instr, repeated, p.constant(0), missing, padding),
          b.concat(start ? padding : text, start ? text : padding, whole),
          carried(whole, r),
        );
        return body;
      };
    const filled: Arm = (r) => {
      const [filler, fillerLength, zero, holdsUnit] = Array.from({ length: 4 }, b.fresh);
      return [
        ...unlessUndefined(
          b,
          instr,
          args[1],
          { absent: (s) => [b.text(" ", s)], present: (value) => (s) => b.stringOf(instr, value, s) },
          filler,
          STRING,
        ),
        stringLength(filler, fillerLength),
        numberConst(0, zero),
        booleanOf("f64.lt", zero, fillerLength, holdsUnit),
        b.branch(holdsUnit, withinStringLimit(b, instr, wanted, joined(filler, fillerLength)), itself, r, CARRIER),
      ];
    };
    return [
      ...b.stringOf(instr, receiver, text),
      ...(args[0] === undefined ? [numberConst(0, number)] : b.toNumber(instr, args[0], number)),
      // ToLength is the truncation; a NaN is no greater length either.
      { kind: "unary", op: "f64.trunc", rand: number, result: wanted, resultType: F64 },
      stringLength(text, length),
      booleanOf("f64.lt", length, wanted, longer),
      b.branch(longer, filled, itself, result, CARRIER),
    ];
  };
