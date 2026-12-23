// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
import { CARRIER, F64, booleanConst, booleanOf, numberConst } from "./dynamic-value-types.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import type { NUMBER_PREDICATES } from "../../runtime/contracts/native-realm-catalog.js";

type Predicate = (typeof NUMBER_PREDICATES)[number];

/** Whether the f64 `n` is NaN, or finite, into `r`. */
export function finiteOrNaNTest(
  b: Pick<ObjectStaticBuilders, "fresh">,
  name: "isNaN" | "isFinite",
  n: IrValueId,
  r: IrValueId,
): IrInstr[] {
  if (name === "isNaN") return [booleanOf("f64.ne", n, n, r)];
  return magnitudeAtMost(b, Number.MAX_VALUE, n, r);
}

/** Whether |`n`| <= `limit`, which NaN is not, into `r`. */
function magnitudeAtMost(b: Pick<ObjectStaticBuilders, "fresh">, limit: number, n: IrValueId, r: IrValueId): IrInstr[] {
  const [abs, most] = [b.fresh(), b.fresh()];
  return [
    { kind: "unary", op: "f64.abs", rand: n, result: abs, resultType: F64 },
    numberConst(limit, most),
    booleanOf("f64.le", abs, most, r),
  ];
}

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
    const unboxed = b.intrinsic(call.instr, "js.number.unbox", [x], n);
    if (name === "isNaN" || name === "isFinite") return [unboxed, ...finiteOrNaNTest(b, name, n, r)];
    const limit = name === "isSafeInteger" ? Number.MAX_SAFE_INTEGER : Number.MAX_VALUE;
    const [inRange, truncated, integral] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      unboxed,
      ...magnitudeAtMost(b, limit, n, inRange),
      { kind: "unary", op: "f64.trunc", rand: n, result: truncated, resultType: F64 },
      booleanOf("f64.eq", n, truncated, integral),
      booleanOf("i32.and", inRange, integral, r),
    ];
  };
  const arm = (kind: CarrierKind, r: IrValueId) => boxedBoolean(b, call.instr, kind === "number" ? test : no, r);
  return b.kindChain(call.instr, x, result, arm, b.kinds.kindsOf(x), CARRIER);
}
