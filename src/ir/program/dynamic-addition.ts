// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 Str2-c) The dynamic `+` (§13.15.3) of two carrier operands: its whole algorithm, and (#8474) its site, which
 * adds two Numbers in place and leaves any others to the program's one shared function.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { IR_DYN_ADD_FN } from "../../shared/contracts/dynamic-operator-helpers.js";
import { bigintArithmeticOr } from "./dynamic-numeric-operators.js";
import { pair } from "./dynamic-operand-kinds.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import { SYMBOL_CONVERSION } from "./dynamic-symbol.js";
import {
  booleanConst,
  TEST_RESULT,
  type Arm,
  type ChainBuilders,
  type conversionBuilders,
} from "./dynamic-value-chains.js";
import { ADD_ROLE, namesUnheldSymbol, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { booleanOf, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { numbersOrShared, type OperatorCall, type OperatorExpansion } from "./shared-operator-site.js";
import { SHARED_ADDITION_HELPER } from "./to-primitive-variants.js";

/** What a `+` answers, where the program holds the kind. */
const SUM_KINDS: readonly CarrierKind[] = ["number", "string", "bigint"];

/**
 * (#7354 Str2-c, F2) The dynamic `+` of two once-evaluated operands (`ADD_ROLE`): each operand's ToPrimitive first
 * (`primitiveOf`, left then right), then a string on either side concatenates their ToStrings, otherwise the ToNumbers
 * are summed; either answer is boxed back into the carrier. An operand of a known kind takes only its own arms: a
 * known string makes the whole addition a concatenation without a test, and only a side that may hold a string is
 * tested.
 */
export function additionBuilder(
  builders: ChainBuilders,
  conversions: ReturnType<typeof conversionBuilders>,
  program: LegalizationProgram,
) {
  const { kinds, intrinsic, fresh, kindTest, branch, disjunction } = builders;
  /** The tests of the kinds of `operands` whose `+` role is `role`, each answering into its own value. */
  const roleTests = (instr: IrInstr, operands: readonly IrValueId[], role: (typeof ADD_ROLE)[CarrierKind]) =>
    operands.flatMap((value) =>
      kinds
        .kindsOf(value)
        .filter((kind) => ADD_ROLE[kind] === role)
        .map((kind) => (r: IrValueId) => kindTest(instr, kind, value, r, TEST_RESULT)),
    );
  const { stringOf, primitivesOf } = conversions;
  const concat = (
    instr: IrInstr,
    operands: readonly IrValueId[],
    r: IrValueId,
    held?: readonly [CarrierKind, CarrierKind],
  ): IrInstr[] => {
    const [left, right, text] = [fresh(), fresh(), fresh()];
    return [
      ...stringOf(instr, operands[0]!, left, held && [held[0]]),
      ...stringOf(instr, operands[1]!, right, held && [held[1]]),
      builders.concat(left, right, text),
      carried(text, r),
    ];
  };
  const numberSum = (instr: IrInstr, operands: readonly IrValueId[], r: IrValueId): IrInstr[] => {
    const [left, right, total] = [fresh(), fresh(), fresh()];
    return [
      intrinsic(instr, "js.number.unbox", [operands[0]!], left),
      intrinsic(instr, "js.number.unbox", [operands[1]!], right),
      { kind: "binary", op: "f64.add", lhs: left, rhs: right, result: total, resultType: F64 },
      intrinsic(instr, "js.number.box", [total], r),
    ];
  };
  /** `otherwise`, unless an operand's `+` role is the TypeError: then `answer`. */
  const unlessTypeError = (instr: IrInstr, operands: readonly IrValueId[], answer: Arm, otherwise: Arm): Arm => {
    const tests = roleTests(instr, operands, "type-error");
    if (tests.length === 0) return otherwise;
    return (r) => {
      const { instrs, cond } = disjunction(tests);
      return [...instrs, branch(cond, answer, otherwise, r, CARRIER)];
    };
  };
  // (#7934) A Symbol operand's numeric `+` is ToNumber's TypeError; (#8349) two BigInts are added exactly, and a
  // BigInt with any other primitive is the mixed-type TypeError.
  const sum = (instr: IrInstr, operands: readonly IrValueId[], r: IrValueId): IrInstr[] =>
    unlessTypeError(
      instr,
      operands,
      (s) => typeErrorAnswer(builders, instr, SYMBOL_CONVERSION.number, s),
      (s) => bigintArithmeticOr(builders, instr, "add", pair(operands), (t) => numberSum(instr, operands, t), s),
    )(r);
  const whole = (instr: OperatorCall, result = instr.result!): IrInstr[] => {
    const { instrs: prelude, values: operands } = primitivesOf(instr, instr.args);
    const roles = operands.map((value) => kinds.kindsOf(value).map((kind) => ADD_ROLE[kind]));
    if (roles.some((role) => role.every((r) => r === "concat"))) {
      // A concatenation is a known string to the next `+` of a chain (`"a" + v + "b"`). Legalization meets a value's
      // definition before its uses, so the next site reads this.
      kinds.learn(result, ["string"]);
      return [...prelude, ...concat(instr, operands, result)];
    }
    // Only a side that may hold a string is tested. (#7354 L0b) Since the Prepared lane boxes a known primitive (a
    // `null`, a Boolean) into the `+`, neither side may: then the addition is the sum.
    const tests = roleTests(instr, operands, "concat");
    if (tests.length === 0) return [...prelude, ...sum(instr, operands, result)];
    const { instrs, cond } = disjunction(tests);
    return [
      ...prelude,
      ...instrs,
      branch(
        cond,
        (r) => concat(instr, operands, r),
        (r) => sum(instr, operands, r),
        result,
        CARRIER,
      ),
    ];
  };
  /** Whether operand `at` is a Number, asked only where the other one is a string (`given`). */
  const numberBeside = (instr: OperatorCall, given: IrValueId, at: 0 | 1, r: IrValueId): IrInstr =>
    branch(
      given,
      (s) => kindTest(instr, "number", instr.args[at]!, s, TEST_RESULT),
      (s) => [booleanConst(false, s)],
      r,
      TEST_RESULT,
    );
  /** The shared function's `+`: two strings, or a string and a Number, before the algorithm that converts objects. */
  const shared = (instr: OperatorCall): IrInstr[] => {
    const [left, right, strings, numberRight, numberLeft] = [fresh(), fresh(), fresh(), fresh(), fresh()];
    const text =
      (...held: [CarrierKind, CarrierKind]): Arm =>
      (r) =>
        concat(instr, instr.args, r, held);
    const beside = (r: IrValueId): IrInstr[] => [
      numberBeside(instr, left, 1, numberRight),
      branch(
        numberRight,
        text("string", "number"),
        (s) => [
          numberBeside(instr, right, 0, numberLeft),
          branch(numberLeft, text("number", "string"), (t) => whole(instr, t), s, CARRIER),
        ],
        r,
        CARRIER,
      ),
    ];
    return [
      ...kindTest(instr, "string", instr.args[0]!, left, TEST_RESULT),
      ...kindTest(instr, "string", instr.args[1]!, right, TEST_RESULT),
      booleanOf("i32.and", left, right, strings),
      branch(strings, text("string", "string"), beside, instr.result!, CARRIER),
    ];
  };
  // A program that names a `Symbol` it does not hold refuses ToPrimitive in the function that converts.
  const sharing = program.sharedToPrimitive && !namesUnheldSymbol(program.objects);
  /** (#8474) The `+` at a site: where both operands may be Numbers and one may be more, the shared function has the rest. */
  const site = (instr: OperatorCall): IrInstr[] => {
    const held = instr.args.map((operand) => kinds.kindsOf(operand));
    const undecided =
      held.every((of) => of.includes("number")) && held.some((of) => of.some((kind) => ADD_ROLE[kind] !== "numeric"));
    if (!sharing || !undecided) return whole(instr);
    kinds.learn(
      instr.result!,
      SUM_KINDS.filter((kind) => kind !== "bigint" || builders.admitted.includes(kind)),
    );
    const ofNumbers: Arm = (r) => numberSum(instr, instr.args, r);
    return numbersOrShared(builders, instr, instr.args, SHARED_ADDITION_HELPER, ofNumbers, instr.result!, CARRIER);
  };
  const expansions = new Map<string, OperatorExpansion>([
    [IR_DYN_ADD_FN, site],
    [SHARED_ADDITION_HELPER, shared],
  ]);
  return { expansionOf: (symbol: string) => expansions.get(symbol) };
}
