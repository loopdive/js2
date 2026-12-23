// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { COLLATION_WEIGHTS, OUTSIDE_COLLATION } from "../../shared/contracts/root-collation.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, booleanOf, carried, numberConst } from "./dynamic-value-types.js";
import { argumentString } from "./string-operands.js";

/**
 * (#8689) §22.1.3.12 / ECMA-402 §20.1.1: the receiver's ToString, the argument's, then their order in the default
 * locale's collation, of which the realm holds a part of the root's (`root-collation.ts`): the run-time abort outside
 * it, and where a call passes `locales` or `options`.
 */
export function localeCompare(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const [text, subject, that, same] = Array.from({ length: 4 }, b.fresh);
  const number =
    (value: IrValueId): Arm =>
    (r) => [b.intrinsic(instr, "js.number.box", [value], r)];
  const equal: Arm = (r) => {
    const zero = b.fresh();
    return [numberConst(0, zero), ...number(zero)(r)];
  };
  const collated: Arm = (r) => {
    const [table, weights, answer, order, unknown, outside] = Array.from({ length: 6 }, b.fresh);
    return [
      b.text(COLLATION_WEIGHTS, table),
      carried(table, weights),
      realmCall("js.object.string-locale-compare", [subject, that, weights], answer),
      { kind: "unary", op: "f64.convert_i32_s", rand: answer, result: order, resultType: F64 },
      numberConst(OUTSIDE_COLLATION, unknown),
      booleanOf("f64.eq", order, unknown, outside),
      b.branch(
        outside,
        (s) => b.abort(instr, "localeCompare of characters outside the realm's collation", s),
        number(order),
        r,
        CARRIER,
      ),
    ];
  };
  const inDefaultLocale: Arm = (r) => [
    b.intrinsic(instr, "js.value.strict_eq", [subject, that], same),
    b.branch(same, equal, collated, r, CARRIER),
  ];
  const compared = args.slice(1, 3).reduceRight<Arm>(
    (next, option) => (r) => {
      const absent = b.holds(instr, option, ["undefined"]);
      return [
        ...absent.instrs,
        b.branch(absent.cond, next, (s) => b.abort(instr, "localeCompare with locales or options", s), r, CARRIER),
      ];
    },
    inDefaultLocale,
  );
  return [
    ...b.stringOf(instr, receiver, text),
    carried(text, subject),
    ...argumentString(b, instr, args[0], that),
    ...compared(result),
  ];
}
