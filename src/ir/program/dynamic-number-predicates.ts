// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
import { CARRIER, F64, booleanConst, booleanOf, numberConst } from "./dynamic-value-types.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import type { GLOBAL_NUMBER_PREDICATES, NUMBER_PREDICATES } from "../../runtime/contracts/native-realm-catalog.js";

type Predicate = (typeof NUMBER_PREDICATES)[number];

/** Whether the f64 `n` is what `name` asks, into the boolean `r`. */
function holdsOf(b: ObjectStaticBuilders, name: Predicate, n: IrValueId, r: IrValueId): IrInstr[] {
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
}

/** `Number`'s own, which answer false for what is no Number. */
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
    return [b.intrinsic(call.instr, "js.number.unbox", [x], n), ...holdsOf(b, name, n, r)];
  };
  const arm = (kind: CarrierKind, r: IrValueId) => boxedBoolean(b, call.instr, kind === "number" ? test : no, r);
  return b.answeringProxies.kindChain(call.instr, x, result, arm, b.kinds.kindsOf(x), CARRIER);
}

/** (#9162) The global function `name`, which asks ToNumber of its argument. */
export const globalNumberPredicate =
  (name: (typeof GLOBAL_NUMBER_PREDICATES)[number]) =>
  (b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] => {
    const n = b.fresh();
    const number = args[0] === undefined ? [numberConst(NaN, n)] : b.toNumber(instr, args[0], n);
    return [...number, ...boxedBoolean(b, instr, (r) => holdsOf(b, name, n, r), result)];
  };
