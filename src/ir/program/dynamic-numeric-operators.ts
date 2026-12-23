// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The dynamic-value legalization of the numeric operators over operands that may be BigInts (§13.15.3
 * ApplyStringOrNumericBinaryOperator past its string arm, §13.5.5 unary `-`), and a BigInt's ordering against any
 * primitive (§7.2.13, §7.2.14). Two BigInts take the realm's exact rows over its carrier
 * (`js.object.bigint-arithmetic`, `js.object.bigint-compare`); a BigInt with any other primitive is the arithmetic's
 * TypeError, and in a comparison the exact ordering against that primitive's number (`js.object.bigint-compare-number`)
 * or, for a string, against its StringToBigInt.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BIGINT_ARITHMETIC, type BigIntArithmetic } from "../../shared/contracts/bigint-arithmetic.js";
import type { NumericOperator } from "../../shared/contracts/dynamic-operator-helpers.js";
import { IR_DYN_NEGATE_FN, NUMERIC_OPERATORS } from "../../shared/contracts/dynamic-operator-helpers.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { SYMBOL_CONVERSION } from "./dynamic-symbol.js";
import { BIGINT, choose, operandsHold, pair, type Pair } from "./dynamic-operand-kinds.js";
import type { Arm, ChainBuilders, conversionBuilders } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, numberConst } from "./dynamic-value-types.js";
import type { OperatorExpansion } from "./shared-operator-site.js";

/** V8's message for a numeric operator of a BigInt and a value of another type (§13.15.3 step 6). */
const MIXED_TYPES = "Cannot mix BigInt and other types, use explicit conversions";
const STRING: readonly CarrierKind[] = ["string"];
const SYMBOL: readonly CarrierKind[] = ["symbol"];
type ToNumber = ReturnType<typeof conversionBuilders>["toNumber"];

/** ToNumber of the primitive `value`, which is no BigInt here, into the f64 `result`: without ToNumber's BigInt arm. */
const numberOf = (
  b: ChainBuilders,
  toNumber: ToNumber,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  besides: readonly CarrierKind[] = BIGINT,
): IrInstr[] =>
  toNumber(
    instr,
    value,
    result,
    b.kinds.kindsOf(value).filter((kind) => !besides.includes(kind)),
  );

/** `left <operation> right` of two BigInts into `result`. */
function arithmetic(b: ChainBuilders, operation: BigIntArithmetic, [left, right]: Pair, result: IrValueId): IrInstr[] {
  const code = b.fresh();
  return [
    numberConst(BIGINT_ARITHMETIC[operation], code),
    realmCall("js.object.bigint-arithmetic", [left, right, code], result),
  ];
}

/**
 * A numeric operator of two primitives into the carrier `result`: `operation` where both are BigInts, the TypeError
 * where one is, and `numbers` (the operator over their ToNumbers) where neither is.
 */
export function bigintArithmeticOr(
  b: ChainBuilders,
  instr: IrInstr,
  operation: BigIntArithmetic,
  operands: Pair,
  numbers: Arm,
  result: IrValueId,
): IrInstr[] {
  const both = operandsHold(b, instr, "every", operands, BIGINT);
  const either = operandsHold(b, instr, "some", operands, BIGINT);
  if (both.known !== undefined || either.known === false)
    b.kinds.learn(result, [both.known === true ? "bigint" : "number"]);
  return choose(
    b,
    either,
    (r) =>
      choose(
        b,
        both,
        (s) => arithmetic(b, operation, operands, s),
        (s) => typeErrorAnswer(b, instr, MIXED_TYPES, s),
        r,
        CARRIER,
      ),
    numbers,
    result,
    CARRIER,
  );
}

/**
 * The ordering of the BigInt `big` against the primitive `other` into the f64 `result`: -1, 0 or 1 as `big` is less,
 * equal or greater, and NaN where they have no order (a NaN, or a string that is no StringIntegerLiteral).
 */
function orderAgainst(
  b: ChainBuilders,
  toNumber: ToNumber,
  instr: IrInstr,
  big: IrValueId,
  other: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const exact =
    (carrier: IrValueId): Arm =>
    (r) => [realmCall("js.object.bigint-compare", [big, carrier], r)];
  const againstString: Arm = (r) => {
    const [parsed, invalid] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.bigint-from-string", [other], parsed),
      { kind: "unary", op: "ref.is_null", rand: parsed, result: invalid, resultType: BOOLEAN },
      b.branch(invalid, (s) => [numberConst(NaN, s)], exact(parsed), r, F64),
    ];
  };
  const againstNumber: Arm = (r) => {
    const number = b.fresh();
    return [
      ...numberOf(b, toNumber, instr, other, number, [...BIGINT, ...STRING]),
      realmCall("js.object.bigint-compare-number", [big, number], r),
    ];
  };
  return choose(
    b,
    b.holds(instr, other, BIGINT),
    exact(other),
    (r) => choose(b, b.holds(instr, other, STRING), againstString, againstNumber, r, F64),
    result,
    F64,
  );
}

/**
 * The ordering of two primitives of which one is a BigInt, left against right, into the f64 `result` (-1, 0, 1 or
 * NaN): the BigInt side's ordering against the other, its sign turned where the BigInt is the right operand.
 */
export function bigintOrder(
  b: ChainBuilders,
  toNumber: ToNumber,
  instr: IrInstr,
  [left, right]: Pair,
  result: IrValueId,
): IrInstr[] {
  return choose(
    b,
    b.holds(instr, left, BIGINT),
    (r) => orderAgainst(b, toNumber, instr, left, right, r),
    (r) => {
      const mirrored = b.fresh();
      return [
        ...orderAgainst(b, toNumber, instr, right, left, mirrored),
        { kind: "unary", op: "f64.neg", rand: mirrored, result: r, resultType: F64 },
      ];
    },
    result,
    F64,
  );
}

export function numericOperatorBuilders(builders: ChainBuilders, conversions: ReturnType<typeof conversionBuilders>) {
  const { fresh, intrinsic, kinds } = builders;
  const { toNumber, primitivesOf } = conversions;
  /** `op` of the ToNumbers of `operands`, boxed into the carrier `result`. */
  const numbers = (instr: IrInstr, op: "f64.sub" | "f64.mul", operands: Pair, result: IrValueId): IrInstr[] => {
    const [left, right, value] = [fresh(), fresh(), fresh()];
    return [
      ...numberOf(builders, toNumber, instr, operands[0], left),
      ...numberOf(builders, toNumber, instr, operands[1], right),
      { kind: "binary", op, lhs: left, rhs: right, result: value, resultType: F64 },
      intrinsic(instr, "js.number.box", [value], result),
    ];
  };
  /**
   * `l <operator> r` of two once-evaluated carrier operands into the carrier `result`. ToNumeric of the left operand
   * is complete before the right one's ToPrimitive runs (§13.15.3 steps 3 and 4), so a left Symbol throws first.
   */
  const binary = (instr: IrInstr, operator: NumericOperator, operands: Pair, result: IrValueId): IrInstr[] => {
    const [left, right] = operands.map((operand) => primitivesOf(instr, [operand], "number"));
    const primitives = pair([left!.values[0]!, right!.values[0]!]);
    const afterLeft: Arm = (r) => [
      ...right!.instrs,
      ...bigintArithmeticOr(
        builders,
        instr,
        operator.bigint,
        primitives,
        (s) => numbers(instr, operator.number, primitives, s),
        r,
      ),
    ];
    return [
      ...left!.instrs,
      ...choose(
        builders,
        builders.holds(instr, primitives[0], SYMBOL),
        (r) => typeErrorAnswer(builders, instr, SYMBOL_CONVERSION.number, r),
        afterLeft,
        result,
        CARRIER,
      ),
    ];
  };
  /** `-v` of the once-evaluated carrier `value` into the carrier `result`: a BigInt's is `0n - v`. */
  const negate = (instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] => {
    const { instrs, values } = primitivesOf(instr, [value], "number");
    const primitive = values[0]!;
    const big = builders.holds(instr, primitive, BIGINT);
    if (big.known !== undefined) kinds.learn(result, [big.known ? "bigint" : "number"]);
    const ofBigInt: Arm = (r) => {
      const [zero, origin] = [fresh(), fresh()];
      return [
        numberConst(0, zero),
        realmCall("js.object.bigint-from-number", [zero], origin),
        ...arithmetic(builders, "subtract", [origin, primitive], r),
      ];
    };
    const ofNumber: Arm = (r) => {
      const [number, negated] = [fresh(), fresh()];
      return [
        ...numberOf(builders, toNumber, instr, primitive, number),
        { kind: "unary", op: "f64.neg", rand: number, result: negated, resultType: F64 },
        intrinsic(instr, "js.number.box", [negated], r),
      ];
    };
    return [...instrs, ...choose(builders, big, ofBigInt, ofNumber, result, CARRIER)];
  };
  const expansions = new Map<string, OperatorExpansion>([
    ...Object.values(NUMERIC_OPERATORS).map((operator): [string, OperatorExpansion] => [
      operator.helper,
      (instr) => binary(instr, operator, [instr.args[0]!, instr.args[1]!], instr.result!),
    ]),
    [IR_DYN_NEGATE_FN, (instr) => negate(instr, instr.args[0]!, instr.result!)],
  ]);
  /** The expansion of the front-end helper `symbol`, if it is a numeric operator's. */
  return { expansionOf: (symbol: string) => expansions.get(symbol) };
}
