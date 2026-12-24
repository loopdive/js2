// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7350 B3e) §21.1.3.6 Number.prototype.toString(radix), after thisNumberValue: `js.object.wrapper-data` has answered
 * it, so a receiver that is no Number has thrown its TypeError before the radix is read. A constant radix is read at
 * compile time: its ToIntegerOrInfinity (`undefined` is 10) outside 2–36 is the RangeError; 10 is ToString; any other
 * is the native formatter's radix body, whose digits are V8's (#7653). (#7557) A radix known only at run time (the
 * built-in caller's argument) is `undefined` or 10 (ToString), or an integer 2–36; any other is the run-time abort (a
 * shared helper that converts it is #7655).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrFuncRef } from "../core/value-references.js";
import { constantOperandOf } from "./dynamic-member-access.js";
import { rangeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { gap } from "./dynamic-value-gap.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, STRING, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

/** A call's radix argument: the ToNumber of a constant (`undefined` read as 10), or a value known only at run time. */
export type RadixArgument = number | { readonly value: IrValueId };

const RANGE_MESSAGE = "toString() radix argument must be between 2 and 36";
const nonConstant = (method: string) => `${method} with a run-time radix that is no integer from 2 to 36`;

/** The value `definition` holds where it is a number, null or Boolean constant (ToNumber of it), or its negation. */
function constantNumber(
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  definition: IrInstr | undefined,
): number | undefined {
  if (definition?.kind === "unary" && definition.op === "f64.neg") {
    const operand = constantNumber(definitions, definitions.get(definition.rand));
    return operand === undefined ? undefined : -operand;
  }
  if (definition?.kind !== "const") return undefined;
  const constant = definition.value;
  return constant.kind === "f64"
    ? constant.value
    : constant.kind === "null"
      ? 0
      : constant.kind === "bool"
        ? Number(constant.value)
        : undefined;
}

/** The radix argument `value` (a carrier value, through its coercion). */
export function radixArgument(definitions: ReadonlyMap<IrValueId, IrInstr>, value: IrValueId): RadixArgument {
  const constant = constantOperandOf(definitions, value);
  if (constant?.kind === "dyn.undefined") return 10;
  return constantNumber(definitions, constant) ?? { value };
}

/**
 * (#7732) The radix classification `<method>(radix)` shares (Number.prototype.toString, BigInt.prototype.toString): a
 * constant's ToIntegerOrInfinity (`undefined` is 10) outside 2–36 is the RangeError, 10 is `decimal`, any other is
 * `format`; a radix known only at run time is `undefined` or 10 (`decimal`), an integer 2–36 (`format`), or the
 * run-time abort.
 */
export function radixToString(
  b: ChainBuilders,
  instr: IrInstr,
  radix: RadixArgument,
  method: string,
  decimal: Arm,
  format: (radix: RadixArgument) => Arm,
): Arm {
  if (typeof radix !== "number") return (r) => runTimeRadix(b, instr, radix.value, method, decimal, format, r);
  const radixMV = Math.trunc(radix);
  if (!(radixMV >= 2 && radixMV <= 36)) return (r) => rangeErrorAnswer(b, instr, RANGE_MESSAGE, r);
  return radixMV === 10 ? decimal : format(radixMV);
}

/**
 * The answer for the number `x` (a carrier value) and `radix`: the RangeError, ToString (`decimal`), or the
 * program's radix body.
 */
export function numberToStringRadix(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  x: IrValueId,
  radix: RadixArgument,
  decimal: Arm,
): Arm {
  return radixToString(b, instr, radix, "Number.prototype.toString", decimal, (formatRadix) => {
    const body = program.numberFormatRadix ?? gap("Number.prototype.toString(radix) outside a source program");
    return (r) => radixBody(b, instr, x, formatRadix, body, r);
  });
}

/** The answer for the carrier value `radix`, by the kind it holds. */
function runTimeRadix(
  b: ChainBuilders,
  instr: IrInstr,
  radix: IrValueId,
  method: string,
  decimal: Arm,
  format: (radix: RadixArgument) => Arm,
  result: IrValueId,
): IrInstr[] {
  const number = (r: IrValueId): IrInstr[] => {
    const [value, ten, isTen, low, high, floor, atLeast, atMost, whole, ranged, integer] = Array.from(
      { length: 11 },
      b.fresh,
    );
    const other = (s: IrValueId): IrInstr[] => [
      numberConst(2, low),
      numberConst(36, high),
      { kind: "unary", op: "f64.floor", rand: value, result: floor, resultType: F64 },
      booleanOf("f64.le", low, value, atLeast),
      booleanOf("f64.le", value, high, atMost),
      booleanOf("f64.eq", value, floor, whole),
      booleanOf("i32.and", atLeast, atMost, ranged),
      booleanOf("i32.and", ranged, whole, integer),
      b.branch(integer, format({ value }), (t) => b.abort(instr, nonConstant(method), t), s, CARRIER),
    ];
    return [
      b.intrinsic(instr, "js.number.unbox", [radix], value),
      numberConst(10, ten),
      booleanOf("f64.eq", value, ten, isTen),
      b.branch(isTen, decimal, other, r, CARRIER),
    ];
  };
  return b.kindChain(
    instr,
    radix,
    result,
    (kind, r) =>
      kind === "undefined" ? decimal(r) : kind === "number" ? number(r) : b.abort(instr, nonConstant(method), r),
    b.kinds.kindsOf(radix),
    CARRIER,
  );
}

/** The radix body's text of `x`; `radix`: a constant, or an f64 value that holds an integer from 2 to 36. */
function radixBody(
  b: ChainBuilders,
  instr: IrInstr,
  x: IrValueId,
  radix: RadixArgument,
  body: IrFuncRef,
  result: IrValueId,
): IrInstr[] {
  const [number, text] = [b.fresh(), b.fresh()];
  const radixValue = typeof radix === "number" ? b.fresh() : radix.value;
  return [
    b.intrinsic(instr, "js.number.unbox", [x], number),
    ...(typeof radix === "number" ? [numberConst(radix, radixValue)] : []),
    { kind: "call", target: body, args: [number, radixValue], result: text, resultType: STRING },
    carried(text, result),
  ];
}
