// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7350 B3e) §21.1.3.6 Number.prototype.toString(radix), after thisNumberValue: `js.object.wrapper-data` has answered
 * it, so a receiver that is no Number has thrown its TypeError before the radix is read. A constant radix is read at
 * compile time: its ToIntegerOrInfinity (`undefined` is 10) outside 2–36 is the RangeError; 10 is ToString; any other
 * is the native formatter's radix body behind a guard. (#7557) A radix known only at run time (the built-in caller's
 * argument) is `undefined` or 10 (ToString), or an integer 2–36 for an `x` no radix's guard refuses; any other is the
 * run-time abort (a shared helper that converts it is #7655).
 *
 * The guard: the radix body prints a fraction's digits up to a 100-digit cap and traps on an integer above 2^53 − 1
 * (#7653). In a power-of-2 radix 2^b a fraction's expansion is exact, and fits the cap where |x| ≥ 2^(52 − 100·b),
 * since a double's lowest bit lies at most 52 places below its top bit. In any other radix V8 prints the shortest
 * digits that read back, which the body does not. Each such value is a named abort. NaN and ±Infinity are the body's.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrFuncRef } from "../core/value-references.js";
import { constantOperandOf } from "./dynamic-member-access.js";
import { realmErrorThen } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { gap } from "./dynamic-value-gap.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, STRING, carried } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** A call's radix argument: the ToNumber of a constant (`undefined` read as 10), or a value known only at run time. */
export type RadixArgument = number | { readonly value: IrValueId };

const MAX_SAFE_INTEGER = 2 ** 53 - 1;
const RANGE_MESSAGE = "toString() radix argument must be between 2 and 36";
const nonConstant = (method: string) => `${method} with a run-time radix that is no integer from 2 to 36`;
const BEYOND_SAFE = "Number.prototype.toString(radix) of an integer beyond 2^53 - 1 (#7653)";
const UNPRINTABLE = "Number.prototype.toString(radix) of a fraction the native formatter cannot print exactly (#7653)";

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

/** The smallest magnitude whose fraction the radix body prints exactly in `radix`, where `radix` is a power of 2. */
function exactFractionFloor(radix: number): number | undefined {
  return (radix & (radix - 1)) === 0 ? 2 ** (52 - 100 * (31 - Math.clz32(radix))) : undefined;
}

/** A radix the formatter takes: a constant, or an f64 value that holds an integer from 2 to 36. */
type FormatRadix = number | { readonly value: IrValueId };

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
  format: (radix: FormatRadix) => Arm,
): Arm {
  if (typeof radix !== "number") return (r) => runTimeRadix(b, instr, radix.value, method, decimal, format, r);
  const radixMV = Math.trunc(radix);
  if (!(radixMV >= 2 && radixMV <= 36))
    return (r) =>
      realmErrorThen(
        { ...b, carrier: CARRIER },
        "js.object.create-range-error",
        RANGE_MESSAGE,
        b.intrinsic(instr, "js.value.undefined", [], r),
      );
  return radixMV === 10 ? decimal : format(radixMV);
}

/**
 * The answer for the number `x` (a carrier value) and `radix`: the abort, the RangeError, ToString (`decimal`), or
 * the program's radix body behind the guard.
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
    return (r) => guardedRadixBody(b, instr, x, formatRadix, body, r);
  });
}

/** The answer for the carrier value `radix`, by the kind it holds. */
function runTimeRadix(
  b: ChainBuilders,
  instr: IrInstr,
  radix: IrValueId,
  method: string,
  decimal: Arm,
  format: (radix: FormatRadix) => Arm,
  result: IrValueId,
): IrInstr[] {
  const number = (r: IrValueId): IrInstr[] => {
    const [value, ten, isTen, low, high, floor, atLeast, atMost, whole, ranged, integer] = Array.from(
      { length: 11 },
      b.fresh,
    );
    const f64 = (n: number, r: IrValueId): IrInstr => ({
      kind: "const",
      value: { kind: "f64", value: n },
      result: r,
      resultType: F64,
    });
    const test = (op: "f64.eq" | "f64.le" | "i32.and", lhs: IrValueId, rhs: IrValueId, r: IrValueId): IrInstr => ({
      kind: "binary",
      op,
      lhs,
      rhs,
      result: r,
      resultType: BOOLEAN,
    });
    const other = (s: IrValueId): IrInstr[] => [
      f64(2, low),
      f64(36, high),
      { kind: "unary", op: "f64.floor", rand: value, result: floor, resultType: F64 },
      test("f64.le", low, value, atLeast),
      test("f64.le", value, high, atMost),
      test("f64.eq", value, floor, whole),
      test("i32.and", atLeast, atMost, ranged),
      test("i32.and", ranged, whole, integer),
      b.branch(integer, format({ value }), (t) => b.abort(instr, nonConstant(method), t), s, CARRIER),
    ];
    return [
      b.intrinsic(instr, "js.number.unbox", [radix], value),
      f64(10, ten),
      test("f64.eq", value, ten, isTen),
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

/** `radix`: a constant, or an f64 value that holds an integer from 2 to 36, for which no fraction is printed. */
function guardedRadixBody(
  b: ChainBuilders,
  instr: IrInstr,
  x: IrValueId,
  radix: FormatRadix,
  body: IrFuncRef,
  result: IrValueId,
): IrInstr[] {
  const instrs: IrInstr[] = [];
  const value = (op: IrInstr): IrValueId => {
    instrs.push(op);
    return op.result!;
  };
  const constant = (n: number) =>
    value({ kind: "const", value: { kind: "f64", value: n }, result: b.fresh(), resultType: F64 });
  const unary = (op: "f64.abs" | "f64.floor", rand: IrValueId) =>
    value({ kind: "unary", op, rand, result: b.fresh(), resultType: F64 });
  const binary = (op: "f64.sub" | "f64.gt" | "f64.le" | "f64.lt" | "i32.and", lhs: IrValueId, rhs: IrValueId) =>
    value({ kind: "binary", op, lhs, rhs, result: b.fresh(), resultType: op === "f64.sub" ? F64 : BOOLEAN });
  const number = value(b.intrinsic(instr, "js.number.unbox", [x], b.fresh()));
  const magnitude = unary("f64.abs", number);
  // Above 2^53 − 1 and finite (NaN and ±Infinity fail the bound).
  const beyond = binary(
    "i32.and",
    binary("f64.gt", magnitude, constant(MAX_SAFE_INTEGER)),
    binary("f64.le", magnitude, constant(Number.MAX_VALUE)),
  );
  // A fraction: `x − floor(x)` is positive for a finite non-integer, NaN for NaN and ±Infinity.
  const fraction = binary("f64.gt", binary("f64.sub", number, unary("f64.floor", number)), constant(0));
  const floor = typeof radix === "number" ? exactFractionFloor(radix) : undefined;
  const unprintable =
    floor === undefined ? fraction : binary("i32.and", fraction, binary("f64.lt", magnitude, constant(floor)));
  const formatted = (r: IrValueId): IrInstr[] => {
    const [radixValue, text] = [typeof radix === "number" ? b.fresh() : radix.value, b.fresh()];
    const held: IrInstr[] =
      typeof radix === "number"
        ? [{ kind: "const", value: { kind: "f64", value: radix }, result: radixValue, resultType: F64 }]
        : [];
    return [
      ...held,
      { kind: "call", target: body, args: [number, radixValue], result: text, resultType: STRING },
      carried(text, r),
    ];
  };
  return [
    ...instrs,
    b.branch(
      beyond,
      (r) => b.abort(instr, BEYOND_SAFE, r),
      (r) => [b.branch(unprintable, (s) => b.abort(instr, UNPRINTABLE, s), formatted, r, CARRIER)],
      result,
      CARRIER,
    ),
  ];
}
