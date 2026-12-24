// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { boxedBoolean, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, F64, booleanConst, booleanOf, numberConst } from "./dynamic-value-types.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import type { NUMBER_PREDICATES } from "../../runtime/contracts/native-realm-catalog.js";

type Predicate = (typeof NUMBER_PREDICATES)[number];

/** Whether `name` holds of the Number `n`. */
export const testsNumber =
  (b: Pick<ObjectStaticBuilders, "fresh">, name: Predicate, n: IrValueId): Arm =>
  (r) => {
    if (name === "isNaN") return [booleanOf("f64.ne", n, n, r)];
    const [abs, limit] = [b.fresh(), b.fresh()];
    const inRange = name === "isFinite" ? r : b.fresh();
    const body: IrInstr[] = [
      { kind: "unary", op: "f64.abs", rand: n, result: abs, resultType: F64 },
      numberConst(name === "isSafeInteger" ? Number.MAX_SAFE_INTEGER : Number.MAX_VALUE, limit),
      booleanOf("f64.le", abs, limit, inRange),
    ];
    if (name === "isFinite") return body;
    const [truncated, integral] = [b.fresh(), b.fresh()];
    return [
      ...body,
      { kind: "unary", op: "f64.trunc", rand: n, result: truncated, resultType: F64 },
      booleanOf("f64.eq", n, truncated, integral),
      booleanOf("i32.and", inRange, integral, r),
    ];
  };

// Unlike global isFinite and isNaN, these predicates never coerce a non-number.
export function numberPredicate(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: Predicate,
  result: IrValueId,
): IrInstr[] {
  const x = call.args[0];
  const no = (r: IrValueId) => [booleanConst(false, r)];
  if (x === undefined) return boxedBoolean(b, call.instr, no, result);
  const test = (r: IrValueId): IrInstr[] => {
    const n = b.fresh();
    return [b.intrinsic(call.instr, "js.number.unbox", [x], n), ...testsNumber(b, name, n)(r)];
  };
  const arm = (kind: CarrierKind, r: IrValueId) => boxedBoolean(b, call.instr, kind === "number" ? test : no, r);
  return b.kindChain(call.instr, x, result, arm, b.kinds.kindsOf(x), CARRIER);
}
