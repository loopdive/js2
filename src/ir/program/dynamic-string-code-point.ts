// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { forEachArgument, readSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, rangeErrorAnswer, realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, F64, booleanOf, numberConst } from "./dynamic-value-types.js";
import { appendText, emptyText } from "./slot-instrs.js";

/** String.fromCodePoint. Stop at the first invalid point before converting later arguments. */
export function fromCodePoint(b: ObjectStaticBuilders, instr: Call, vector: IrValueId, result: IrValueId): IrInstr[] {
  const [zero, one, two, count, bound, maximum] = Array.from({ length: 6 }, b.fresh);
  const output = b.slot("String.fromCodePoint output", { kind: "externref" });
  const visit = (arg: IrValueId): IrInstr[] => {
    const [point, integer, whole, nonnegative, inRange, valid, bmp, text, within] = Array.from({ length: 9 }, b.fresh);
    const encode = (r: IrValueId): IrInstr[] => [
      booleanOf("f64.lt", point, bound, bmp),
      b.branch(
        bmp,
        (s) => [
          realmCall("js.object.string-buffer", [one], s),
          realmCall("js.object.string-buffer-put", [s, zero, point]),
        ],
        (s) => surrogatePair(b, point, bound, zero, one, two, s),
        r,
        CARRIER,
      ),
    ];
    const carrier = b.fresh();
    return [
      ...b.toNumber(instr, arg, point),
      { kind: "unary", op: "f64.trunc", rand: point, result: integer, resultType: F64 },
      booleanOf("f64.eq", point, integer, whole),
      booleanOf("f64.le", zero, point, nonnegative),
      booleanOf("f64.le", point, maximum, within),
      booleanOf("i32.and", nonnegative, within, inRange),
      booleanOf("i32.and", whole, inRange, valid),
      b.branch(valid, encode, (r) => rangeErrorAnswer(b, instr, "Invalid code point", r), carrier, CARRIER),
      b.intrinsic(instr, "js.value.as_string", [carrier], text),
      ...appendText(b, instr, output, text),
    ];
  };
  return [
    numberConst(0, zero),
    numberConst(1, one),
    numberConst(2, two),
    numberConst(0x10000, bound),
    numberConst(0x10ffff, maximum),
    argumentCount(vector, count),
    ...emptyText(b, output),
    ...forEachArgument(b, "String.fromCodePoint index", vector, zero, count, visit),
    readSlot(output, result, CARRIER),
  ];
}

function surrogatePair(
  b: ObjectStaticBuilders,
  point: IrValueId,
  bound: IrValueId,
  zero: IrValueId,
  one: IrValueId,
  two: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [offset, radix, ratio, high, base, low, lead, trail, first, second] = Array.from({ length: 10 }, b.fresh);
  return [
    { kind: "binary", op: "f64.sub", lhs: point, rhs: bound, result: offset, resultType: F64 },
    numberConst(1024, radix),
    { kind: "binary", op: "f64.div", lhs: offset, rhs: radix, result: ratio, resultType: F64 },
    { kind: "unary", op: "f64.floor", rand: ratio, result: high, resultType: F64 },
    { kind: "binary", op: "f64.mul", lhs: high, rhs: radix, result: base, resultType: F64 },
    { kind: "binary", op: "f64.sub", lhs: offset, rhs: base, result: low, resultType: F64 },
    numberConst(0xd800, lead),
    numberConst(0xdc00, trail),
    { kind: "binary", op: "f64.add", lhs: lead, rhs: high, result: first, resultType: F64 },
    { kind: "binary", op: "f64.add", lhs: trail, rhs: low, result: second, resultType: F64 },
    realmCall("js.object.string-buffer", [two], result),
    realmCall("js.object.string-buffer-put", [result, zero, first]),
    realmCall("js.object.string-buffer-put", [result, one, second]),
  ];
}
