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
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import {
  BIGINT_ARITHMETIC,
  BIGINT_ARITHMETIC_RANGE_ERRORS,
  type BigIntArithmetic,
} from "../../shared/contracts/bigint-arithmetic.js";
import {
  NUMERIC_OPERATORS,
  UNARY_NUMERIC_OPERATORS,
  type NumericOperator,
  type UnaryNumericOperator,
} from "../../shared/contracts/dynamic-operator-helpers.js";
import { FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { bigintDigits } from "./dynamic-bigint.js";
import { NUMBER_OF_NUMERIC_HELPER, rangeErrorAnswer, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { SYMBOL_CONVERSION } from "./dynamic-symbol.js";
import { BIGINT, choose, operandsHold, pair, type Pair } from "./dynamic-operand-kinds.js";
import { sharedOperatorHelper } from "./to-primitive-variants.js";
import type { Arm, ChainBuilders, conversionBuilders } from "./dynamic-value-chains.js";
import { sharesConverting, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanOf, carried, numberConst } from "./dynamic-value-types.js";
import { numbersOrShared, type OperatorCall, type OperatorExpansion } from "./shared-operator-site.js";

/** V8's message for a numeric operator of a BigInt and a value of another type (§13.15.3 step 6). */
const MIXED_TYPES = "Cannot mix BigInt and other types, use explicit conversions";
/** V8's message for `>>>` of two BigInts (§6.1.6.2.11). */
const NO_UNSIGNED_SHIFT = "BigInts have no unsigned right shift, use >> instead";
const NUMBER: readonly CarrierKind[] = ["number"];
/** What a numeric operator answers where its operands do not decide it. */
const NUMERIC: readonly CarrierKind[] = [...NUMBER, ...BIGINT];
/** The kinds whose ToPrimitive may answer a BigInt. */
const MAY_ANSWER_BIGINT: readonly CarrierKind[] = [...BIGINT, "object", "function"];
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

/** The RangeError `operation` throws where its row has no answer for the right operand `right`. */
function noAnswer(b: ChainBuilders, instr: IrInstr, operation: BigIntArithmetic, right: IrValueId): Arm | undefined {
  const error = BIGINT_ARITHMETIC_RANGE_ERRORS[operation];
  if (error === undefined) return undefined;
  const { message, ofNegative } = error;
  if (ofNegative === undefined) return (r) => rangeErrorAnswer(b, instr, message, r);
  const bySign: Arm = (text) => {
    const [zero, order, negative] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      numberConst(0, zero),
      realmCall("js.object.bigint-compare-number", [right, zero], order),
      booleanOf("f64.lt", order, zero, negative),
      b.branch(
        negative,
        (r) => [b.text(ofNegative, r)],
        (r) => [b.text(message, r)],
        text,
      ),
    ];
  };
  return (r) => rangeErrorAnswer(b, instr, bySign, r);
}

/**
 * `left <operation> right` of two BigInts into `result`, or the operation's RangeError where the row has no answer;
 * the TypeError where BigInts have no such operation.
 */
export function bigintArithmetic(
  b: ChainBuilders,
  instr: IrInstr,
  operation: BigIntArithmetic | null,
  [left, right]: Pair,
  result: IrValueId,
): IrInstr[] {
  if (operation === null) return typeErrorAnswer(b, instr, NO_UNSIGNED_SHIFT, result);
  const code = b.fresh();
  const call = (answer: IrValueId): IrInstr[] => [
    numberConst(BIGINT_ARITHMETIC[operation], code),
    realmCall("js.object.bigint-arithmetic", [left, right, code], answer),
  ];
  const rangeError = noAnswer(b, instr, operation, right);
  if (rangeError === undefined) return call(result);
  const [answer, none] = [b.fresh(), b.fresh()];
  return [
    ...call(answer),
    { kind: "unary", op: "ref.is_null", rand: answer, result: none, resultType: BOOLEAN },
    b.branch(none, rangeError, (r) => [carried(answer, r)], result, CARRIER),
  ];
}

/**
 * A numeric operator of two primitives into the carrier `result`: `operation` where both are BigInts, the TypeError
 * where one is, and `numbers` (the operator over their ToNumbers) where neither is.
 */
export function bigintArithmeticOr(
  b: ChainBuilders,
  instr: IrInstr,
  operation: BigIntArithmetic | null,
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
        (s) => bigintArithmetic(b, instr, operation, operands, s),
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

export function numericOperatorBuilders(
  builders: ChainBuilders,
  conversions: ReturnType<typeof conversionBuilders>,
  program: LegalizationProgram,
) {
  const { fresh, intrinsic, kinds } = builders;
  const { toNumber, primitivesOf } = conversions;
  /** `operation` of the f64s `left` and `right` into the f64 `result`. */
  const ofNumbers = (
    instr: IrInstr,
    operation: NumericOperator["number"],
    [lhs, rhs]: Pair,
    result: IrValueId,
  ): IrInstr => {
    if (operation === "power") return intrinsic(instr, "math.pow", [lhs, rhs], result);
    if (operation === "remainder")
      return { kind: "call", target: irIntrinsicFuncRef(FMOD_FN), args: [lhs, rhs], result, resultType: F64 };
    return { kind: "binary", op: operation, lhs, rhs, result, resultType: F64 };
  };
  /** `operation` of the Numbers `operands`, boxed into the carrier `result`. */
  const boxed = (
    instr: IrInstr,
    operation: NumericOperator["number"],
    operands: Pair,
    result: IrValueId,
  ): IrInstr[] => {
    const value = fresh();
    return [ofNumbers(instr, operation, operands, value), intrinsic(instr, "js.number.box", [value], result)];
  };
  /**
   * `l <operator> r` of two once-evaluated carrier operands into the carrier `result`. ToNumeric of the left operand
   * is complete before the right one's ToPrimitive runs (§13.15.3 steps 3 and 4), so a left Symbol throws first.
   */
  const binary = (instr: IrInstr, operator: NumericOperator, operands: Pair, result: IrValueId): IrInstr[] => {
    const [left, right] = operands.map((operand) => primitivesOf(instr, [operand], "number"));
    const primitives = pair([left!.values[0]!, right!.values[0]!]);
    const numbers: Arm = (r) => {
      const [l, n] = [fresh(), fresh()];
      return [
        ...numberOf(builders, toNumber, instr, primitives[0], l),
        ...numberOf(builders, toNumber, instr, primitives[1], n),
        ...boxed(instr, operator.number, [l, n], r),
      ];
    };
    const afterLeft: Arm = (r) => [
      ...right!.instrs,
      ...bigintArithmeticOr(builders, instr, operator.bigint, primitives, numbers, r),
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
  /** `v <operator> constant` of the once-evaluated carrier `value` into the carrier `result`, the constant of its type. */
  const unary = (
    instr: IrInstr,
    { operator, constant }: UnaryNumericOperator,
    value: IrValueId,
    result: IrValueId,
  ): IrInstr[] => {
    const { instrs, values } = primitivesOf(instr, [value], "number");
    const primitive = values[0]!;
    const big = builders.holds(instr, primitive, BIGINT);
    if (big.known !== undefined) kinds.learn(result, [big.known ? "bigint" : "number"]);
    const ofBigInt: Arm = (r) => {
      const [number, other] = [fresh(), fresh()];
      return [
        numberConst(constant, number),
        realmCall("js.object.bigint-from-number", [number], other),
        ...bigintArithmetic(builders, instr, operator.bigint, [primitive, other], r),
      ];
    };
    const ofNumber: Arm = (r) => {
      const [number, other] = [fresh(), fresh()];
      return [
        ...numberOf(builders, toNumber, instr, primitive, number),
        numberConst(constant, other),
        ...boxed(instr, operator.number, [number, other], r),
      ];
    };
    return [...instrs, ...choose(builders, big, ofBigInt, ofNumber, result, CARRIER)];
  };
  /**
   * (#8378) `Number(v)` (§21.1.1.1) of the once-evaluated carrier `value` into the f64 `result`: ToNumeric of it, a
   * BigInt then read as StringToNumber of its decimal digits, which is the correctly rounded Number.
   */
  const numberOfNumeric = (instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] => {
    if (!builders.admitted.includes("bigint")) return toNumber(instr, value, result);
    const { instrs, values } = primitivesOf(instr, [value], "number");
    const primitive = values[0]!;
    const ofBigInt: Arm = (r) => {
      const digits = fresh();
      return [...bigintDigits(builders, primitive, digits), ...toNumber(instr, digits, r)];
    };
    const ofOther: Arm = (r) => numberOf(builders, toNumber, instr, primitive, r);
    return [...instrs, ...choose(builders, builders.holds(instr, primitive, BIGINT), ofBigInt, ofOther, result, F64)];
  };
  const sharing = sharesConverting(program);
  /**
   * (#8378) An operator's site: where its operands do not decide whether the answer is a Number or a BigInt, the shared
   * function has what is not a Number. `ofUnboxed` answers from the operands' f64s.
   */
  const site =
    (
      helper: string,
      whole: OperatorExpansion,
      ofUnboxed: (instr: OperatorCall, numbers: IrValueId[], r: IrValueId) => IrInstr[],
    ): OperatorExpansion =>
    (instr) => {
      const { args, result } = instr;
      const undecided = args.every((arg) => kinds.kindsOf(arg).some((kind) => MAY_ANSWER_BIGINT.includes(kind)));
      if (!sharing || !undecided) return whole(instr);
      kinds.learn(result!, NUMERIC);
      const ofNumbers: Arm = (r) => {
        const numbers = args.map(() => fresh());
        const unboxed = args.map((arg, i) => intrinsic(instr, "js.number.unbox", [arg], numbers[i]!));
        return [...unboxed, ...ofUnboxed(instr, numbers, r)];
      };
      return numbersOrShared(builders, instr, args, sharedOperatorHelper(helper), ofNumbers, result!, CARRIER);
    };
  const operatorExpansions = (
    helper: string,
    whole: OperatorExpansion,
    ofUnboxed: Parameters<typeof site>[2],
  ): [string, OperatorExpansion][] => [
    [helper, site(helper, whole, ofUnboxed)],
    [sharedOperatorHelper(helper), whole],
  ];
  const expansions = new Map<string, OperatorExpansion>([
    [NUMBER_OF_NUMERIC_HELPER, (instr) => numberOfNumeric(instr, instr.args[0]!, instr.result!)],
    ...Object.values(NUMERIC_OPERATORS).flatMap((operator) =>
      operatorExpansions(
        operator.helper,
        (instr) => binary(instr, operator, pair(instr.args), instr.result!),
        (instr, numbers, r) => boxed(instr, operator.number, pair(numbers), r),
      ),
    ),
    ...Object.values(UNARY_NUMERIC_OPERATORS).flatMap((unaryOperator) =>
      operatorExpansions(
        unaryOperator.helper,
        (instr) => unary(instr, unaryOperator, instr.args[0]!, instr.result!),
        (instr, [value], r) => {
          // ToNumeric of a Number is that Number: what is boxed stays so.
          if (unaryOperator === UNARY_NUMERIC_OPERATORS.numeric) return [carried(instr.args[0]!, r)];
          const constant = fresh();
          return [
            numberConst(unaryOperator.constant, constant),
            ...boxed(instr, unaryOperator.operator.number, [value!, constant], r),
          ];
        },
      ),
    ),
  ]);
  /** The expansion of the front-end helper `symbol`, if it is a numeric operator's. */
  return { expansionOf: (symbol: string) => expansions.get(symbol), numberOfNumeric };
}
