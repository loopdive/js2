// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 L0a) The dynamic-value legalization of the comparisons whose operands may be of different kinds: the
 * relational operators (the front end's `__ir_dyn_lt/le/gt/ge`, §13.10.1 over IsLessThan §7.2.13) and loose equality
 * (`dyn.eq` with `loose`, IsLooselyEqual §7.2.14). Both are written with the conversions `+` uses
 * (`conversionBuilders`): ToPrimitive is `primitivesOf` and ToNumber `toNumber`, so a comparison runs the one
 * ToPrimitive of the dynamic value (`ordinary-to-primitive.ts`).
 *
 * ToPrimitive's hint is `number` for IsLessThan and `default` for IsLooselyEqual, which an object's
 * `[Symbol.toPrimitive]` and (#8297) a Date tell apart.
 * Two strings are ordered by UTF-16 code units (`js.value.string_compare`, the Prepared lane's one string compare) and
 * equal as strict equality has them.
 */
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  I31_DIFFERENCE_MISS,
  RELATIONAL_OPERATORS,
  type RelationalOperator,
} from "../../shared/contracts/dynamic-operator-helpers.js";
import { bigintOrder } from "./dynamic-numeric-operators.js";
import { BIGINT, choose, operandsHold, pair, type Pair } from "./dynamic-operand-kinds.js";
import {
  I32,
  booleanConst,
  i32Const,
  type Arm,
  type ChainBuilders,
  type conversionBuilders,
} from "./dynamic-value-chains.js";
import { objectKinds, sharesConverting, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { booleanOf, numberConst } from "./dynamic-value-types.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { whereEmulating } from "./dynamic-undefined-emulation.js";
import { numbersOrShared, type OperatorCall, type OperatorExpansion } from "./shared-operator-site.js";
import { SHARED_LOOSE_EQUALITY_HELPER, sharedOperatorHelper } from "./to-primitive-variants.js";

const NULLISH: readonly CarrierKind[] = ["undefined", "null"];
const STRING: readonly CarrierKind[] = ["string"];
const SYMBOL: readonly CarrierKind[] = ["symbol"];
const NUMBER: readonly CarrierKind[] = ["number"];

export function comparisonBuilders(
  builders: ChainBuilders,
  { toNumber, primitivesOf }: ReturnType<typeof conversionBuilders>,
  boxedNumber: (value: IrValueId) => IrValueId | undefined,
  program: LegalizationProgram,
) {
  const { admitted, intrinsic, fresh, holds, branch } = builders;
  /**
   * (#8349) A comparison of two primitives of which one may be a BigInt: where one is, `fold` of their ordering
   * (`bigintOrder`: -1, 0, 1 or NaN) against zero, so a pair without an order answers false; `otherwise` where
   * neither is.
   */
  const bigintOrElse = (
    instr: IrInstr,
    values: Pair,
    fold: IrBinop,
    otherwise: Arm,
    result: IrValueId,
    resultType: IrType,
  ): IrInstr[] =>
    choose(
      builders,
      operandsHold(builders, instr, "some", values, BIGINT),
      (r) => {
        const [order, zero] = [fresh(), fresh()];
        return [
          ...bigintOrder(builders, toNumber, instr, values, order),
          numberConst(0, zero),
          { kind: "binary", op: fold, lhs: order, rhs: zero, result: r, resultType },
        ];
      },
      otherwise,
      result,
      resultType,
    );
  /** Two primitives compared as strings when both are (`textual`), else as numbers (`numeric`, over their ToNumbers). */
  const textOrNumber = (
    instr: IrInstr,
    operands: Pair,
    textual: (r: IrValueId) => IrInstr[],
    numeric: (numbers: readonly IrValueId[], r: IrValueId) => IrInstr[],
    result: IrValueId,
    resultType: IrType,
  ): IrInstr[] =>
    choose(
      builders,
      operandsHold(builders, instr, "every", operands, STRING),
      textual,
      (r) => {
        const numbers = operands.map(() => fresh());
        return [...operands.flatMap((value, index) => toNumber(instr, value, numbers[index]!)), ...numeric(numbers, r)];
      },
      result,
      resultType,
    );

  /** `l <op> r` of two once-evaluated carrier operands into `result` (IsLessThan with the operator's fold). */
  const generalRelational = (instr: IrInstr, operator: RelationalOperator, operands: Pair, result: IrValueId) => {
    const type = instr.resultType!;
    const { instrs, values: primitives } = primitivesOf(instr, operands, "order");
    const values = pair(primitives);
    const compare = (r: IrValueId): IrInstr[] => {
      const [left, right, sign, zero] = [fresh(), fresh(), fresh(), fresh()];
      return [
        intrinsic(instr, "js.value.as_string", [values[0]], left),
        intrinsic(instr, "js.value.as_string", [values[1]], right),
        intrinsic(instr, "js.value.string_compare", [left, right], sign),
        { kind: "const", value: { kind: "i32", value: 0 }, result: zero, resultType: I32 },
        { kind: "binary", op: operator.sign, lhs: sign, rhs: zero, result: r, resultType: type },
      ];
    };
    const order = (numbers: readonly IrValueId[], r: IrValueId): IrInstr[] => [
      { kind: "binary", op: operator.number, lhs: numbers[0]!, rhs: numbers[1]!, result: r, resultType: type },
    ];
    const ordered: Arm = (r) => textOrNumber(instr, values, compare, order, r, type);
    return [...instrs, ...bigintOrElse(instr, values, operator.number, ordered, result, type)];
  };

  /** Two Numbers compared by `op` into `r`: a number box's original value, or the carrier's payload. */
  const compareNumbers = (instr: IrInstr, op: IrBinop, operands: Pair, r: IrValueId): IrInstr[] => {
    const unboxed: IrInstr[] = [];
    const [lhs, rhs] = pair(
      operands.map((operand) => {
        const original = boxedNumber(operand);
        if (original !== undefined) return original;
        const number = fresh();
        unboxed.push(intrinsic(instr, "js.number.unbox", [operand], number));
        return number;
      }),
    );
    return [...unboxed, { kind: "binary", op, lhs, rhs, result: r, resultType: instr.resultType! }];
  };
  /** Two small integers ordered by their difference; any other pair is `otherwise`'s. */
  const smallIntegersOr = (
    instr: IrInstr,
    operator: RelationalOperator,
    operands: Pair,
    otherwise: Arm,
    result: IrValueId,
  ): IrInstr[] => {
    const [delta, miss, hit, zero] = [fresh(), fresh(), fresh(), fresh()];
    const type = instr.resultType!;
    const ordered: Arm = (r) => [
      i32Const(0, zero),
      { kind: "binary", op: operator.sign, lhs: delta, rhs: zero, result: r, resultType: type },
    ];
    return [
      intrinsic(instr, "js.value.try_i31_difference", operands, delta),
      i32Const(I31_DIFFERENCE_MISS, miss),
      { kind: "binary", op: "i32.ne", lhs: delta, rhs: miss, result: hit, resultType: I32 },
      branch(hit, ordered, otherwise, result, type),
    ];
  };
  /**
   * `l <op> r` at a site, two small integers first where neither operand is a number box. (#9106) Where both operands
   * may be Numbers and one may be an object, the shared function has the rest: written out, a Number passes the tests
   * of every other kind first. Without an object nothing converts, and the algorithm is short and stays in place.
   */
  const relational = (instr: IrInstr, operator: RelationalOperator, operands: Pair, result: IrValueId): IrInstr[] => {
    const type = instr.resultType!;
    const ofNumbers: Arm = (r) => compareNumbers(instr, operator.number, operands, r);
    const general: Arm = (r) => generalRelational(instr, operator, operands, r);
    const held = operands.map((operand) => builders.kinds.kindsOf(operand));
    const numeric = held.every((of) => of.includes("number"));
    const shares = numeric && sharesConverting(program) && held.some((of) => objectKinds(of).length > 0);
    const helper = sharedOperatorHelper(operator.helper);
    const numbersFirst: Arm = (r) => numbersOrShared(builders, instr, operands, helper, ofNumbers, r, type);
    const carriers = operands.filter((operand) => boxedNumber(operand) === undefined);
    if (carriers.length === 2) {
      const rest = shares ? numbersFirst : general;
      return numeric ? smallIntegersOr(instr, operator, operands, rest, result) : rest(result);
    }
    if (shares) return numbersFirst(result);
    if (carriers.length === 0) return ofNumbers(result);
    return choose(builders, holds(instr, carriers[0]!, NUMBER), ofNumbers, general, result, type);
  };
  /** Compare a number box's original value, guarding any operand still on the carrier. */
  const strictEquality = (instr: IrInstr, operands: Pair, result: IrValueId): IrInstr[] => {
    const carriers = operands.filter((operand) => boxedNumber(operand) === undefined);
    if (carriers.length === 2) return [intrinsic(instr, "js.value.strict_eq", operands, result)];
    const equal = (r: IrValueId) => compareNumbers(instr, "f64.eq", operands, r);
    if (carriers.length === 0) return equal(result);
    return choose(
      builders,
      holds(instr, carriers[0]!, NUMBER),
      equal,
      (r) => [booleanConst(false, r)],
      result,
      instr.resultType!,
    );
  };

  /**
   * `l == r` of two once-evaluated carrier operands into `result`. `undefined` and `null` equal each other and nothing
   * else, without a conversion; two objects are equal only as the same object, without a conversion; otherwise the
   * object side (if any) is converted (§7.2.14 steps 11-12) and the primitives compared: a conversion that answers
   * `undefined` or `null` equals nothing here (the other side is neither), two strings compare as strings, and any
   * other pair as numbers (a Boolean's ToNumber first, steps 9-10, and a string's against a number, steps 5-6, are one
   * rule). (#8349) A BigInt against a BigInt, a number, a string or a Boolean (steps 1, 6-7, 9-10, 13) is equal where
   * their exact ordering is zero. (#7934) A Symbol equals only itself (steps 1, 14): no
   * conversion of it or of the other side runs once the object side is a primitive.
   */
  const generalLooseEquality = (instr: IrInstr, operands: Pair, result: IrValueId): IrInstr[] => {
    const type = instr.resultType!;
    const answer = (value: boolean) => (r: IrValueId) => [booleanConst(value, r)];
    // (#9722) Beside a nullish operand, the object that emulates `undefined` is equal too (steps 2-4).
    const emulating =
      (operand: IrValueId, otherwise: Arm): Arm =>
      (r) =>
        whereEmulating({ ...builders, program }, instr, operand, answer(true), otherwise, r, type);
    const everyNullish: Arm = (r) =>
      choose(builders, operandsHold(builders, instr, "every", operands, NULLISH), answer(true), answer(false), r, type);
    const bothNullish = emulating(operands[0], emulating(operands[1], everyNullish));
    const objects = objectKinds(admitted);
    const identity = (r: IrValueId): IrInstr[] => [intrinsic(instr, "js.value.strict_eq", operands, r)];
    const converted = (r: IrValueId): IrInstr[] => {
      const { instrs, values: primitives } = primitivesOf(instr, operands);
      const values = pair(primitives);
      // Two strings, or (#7934) a Symbol and any primitive.
      const equalStrings = (s: IrValueId): IrInstr[] => [intrinsic(instr, "js.value.strict_eq", values, s)];
      const equalNumbers = (numbers: readonly IrValueId[], s: IrValueId): IrInstr[] => [
        { kind: "binary", op: "f64.eq", lhs: numbers[0]!, rhs: numbers[1]!, result: s, resultType: type },
      ];
      return [
        ...instrs,
        ...choose(
          builders,
          operandsHold(builders, instr, "some", values, NULLISH),
          answer(false),
          (s) =>
            choose(
              builders,
              operandsHold(builders, instr, "some", values, SYMBOL),
              equalStrings,
              (t) =>
                bigintOrElse(
                  instr,
                  values,
                  "f64.eq",
                  (u) => textOrNumber(instr, values, equalStrings, equalNumbers, u, type),
                  t,
                  type,
                ),
              s,
              type,
            ),
          r,
          type,
        ),
      ];
    };
    return choose(
      builders,
      operandsHold(builders, instr, "some", operands, NULLISH),
      bothNullish,
      (r) => choose(builders, operandsHold(builders, instr, "every", operands, objects), identity, converted, r, type),
      result,
      type,
    );
  };
  /** The shared function's `==`: two ordinary objects, which only the identity tells apart, before the algorithm. */
  const sharedLooseEquality = (instr: OperatorCall): IrInstr[] => {
    const operands = pair(instr.args);
    const [lhs, rhs] = operands;
    // The algorithm names its own operation, not this call, where it aborts (`dyn.eq of a Proxy`).
    const { site, result, resultType } = instr;
    const equality: IrInstr = { kind: "dyn.eq", lhs, rhs, loose: true, negate: false, site, result, resultType };
    const [left, right, both] = [fresh(), fresh(), fresh()];
    return [
      realmCall("js.object.is-ordinary-carrier", [lhs], left),
      realmCall("js.object.is-ordinary-carrier", [rhs], right),
      booleanOf("i32.and", left, right, both),
      builders.branch(
        both,
        (r) => [intrinsic(instr, "js.value.strict_eq", operands, r)],
        (r) => generalLooseEquality(equality, operands, r),
        result!,
        resultType!,
      ),
    ];
  };
  /**
   * (#8835) `l == r` at a site. One that may convert an object leaves everything but two Numbers to the shared function.
   * Where nothing converts (no side may be an object, a side is `undefined` or `null`, or both can only be objects, which
   * the identity tells apart) the algorithm is short and stays in place: the shared one brings every conversion along.
   */
  const looseEquality = (instr: IrInstr, operands: Pair, result: IrValueId): IrInstr[] => {
    const held = operands.map((operand) => builders.kinds.kindsOf(operand));
    const objects = held.map((of) => objectKinds(of).length);
    const converts =
      objects.some((count) => count > 0) &&
      held.some((of, side) => objects[side]! < of.length) &&
      !held.some((of) => of.every((kind) => NULLISH.includes(kind)));
    if (!sharesConverting(program) || !converts) return generalLooseEquality(instr, operands, result);
    const ofNumbers = (r: IrValueId) => compareNumbers(instr, "f64.eq", operands, r);
    return numbersOrShared(
      builders,
      instr,
      operands,
      SHARED_LOOSE_EQUALITY_HELPER,
      ofNumbers,
      result,
      instr.resultType!,
    );
  };
  const expansions = new Map<string, OperatorExpansion>([
    ...Object.values(RELATIONAL_OPERATORS).flatMap((operator): [string, OperatorExpansion][] => [
      [operator.helper, (instr) => relational(instr, operator, pair(instr.args), instr.result!)],
      [
        sharedOperatorHelper(operator.helper),
        (instr) => generalRelational(instr, operator, pair(instr.args), instr.result!),
      ],
    ]),
    [SHARED_LOOSE_EQUALITY_HELPER, sharedLooseEquality],
  ]);
  /** `expansionOf`: the expansion of the front-end helper `symbol`, if it is a comparison's. */
  return { expansionOf: (symbol: string) => expansions.get(symbol), strictEquality, looseEquality };
}
