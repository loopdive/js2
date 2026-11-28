// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7350 B3e) §21.1.3.6 Number.prototype.toString(radix), after thisNumberValue: `js.object.wrapper-data` has answered
 * it, so a receiver that is no Number has thrown its TypeError before the radix is read. The radix is read at compile
 * time. A constant's ToIntegerOrInfinity (`undefined` is 10) outside 2–36 is the RangeError; 10 is ToString; any other
 * is the native formatter's radix body behind a guard. Any other radix is the run-time abort (a shared helper that
 * converts it is #7655).
 *
 * The guard: the radix body prints a fraction's digits up to a 100-digit cap and traps on an integer above 2^53 − 1
 * (#7653). In a power-of-2 radix 2^b a fraction's expansion is exact, and fits the cap where |x| ≥ 2^(52 − 100·b),
 * since a double's lowest bit lies at most 52 places below its top bit. In any other radix V8 prints the shortest
 * digits that read back, which the body does not. Each such value is a named abort. NaN and ±Infinity are the body's.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import { boxedOperandOf } from "./dynamic-member-access.js";
import { realmErrorThen } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { gap } from "./dynamic-value-gap.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** A call's radix argument: the ToNumber of a constant (`undefined` read as 10), or a value known only at run time. */
export type RadixArgument = number | "non-constant";

const F64: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "f64" }) });
const STRING: IrType = Object.freeze({ kind: "string" });
const MAX_SAFE_INTEGER = 2 ** 53 - 1;
const RANGE_MESSAGE = "toString() radix argument must be between 2 and 36";
const NON_CONSTANT = "Number.prototype.toString with a non-constant radix";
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
  const coercion = definitions.get(value);
  const boxed = coercion?.kind === "coerce.to_externref" ? coercion.value : value;
  if (definitions.get(boxed)?.kind === "dyn.undefined") return 10;
  return constantNumber(definitions, boxedOperandOf(definitions, boxed)) ?? "non-constant";
}

/** The smallest magnitude whose fraction the radix body prints exactly in `radix`, where `radix` is a power of 2. */
function exactFractionFloor(radix: number): number | undefined {
  const bits = Math.log2(radix);
  return Number.isInteger(bits) ? 2 ** (52 - 100 * bits) : undefined;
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
  if (radix === "non-constant") return (r) => b.abort(instr, NON_CONSTANT, r);
  const radixMV = Math.trunc(radix);
  if (!(radixMV >= 2 && radixMV <= 36))
    return (r) =>
      realmErrorThen(
        { ...b, carrier: CARRIER },
        "js.object.create-range-error",
        RANGE_MESSAGE,
        b.intrinsic(instr, "js.value.undefined", [], r),
      );
  if (radixMV === 10) return decimal;
  const body = program.numberFormatRadix ?? gap("Number.prototype.toString(radix) outside a source program");
  return (r) => guardedRadixBody(b, instr, x, radixMV, body, r);
}

function guardedRadixBody(
  b: ChainBuilders,
  instr: IrInstr,
  x: IrValueId,
  radix: number,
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
  const floor = exactFractionFloor(radix);
  const unprintable =
    floor === undefined ? fraction : binary("i32.and", fraction, binary("f64.lt", magnitude, constant(floor)));
  const formatted = (r: IrValueId): IrInstr[] => {
    const [radixValue, text] = [b.fresh(), b.fresh()];
    return [
      { kind: "const", value: { kind: "f64", value: radix }, result: radixValue, resultType: F64 },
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
