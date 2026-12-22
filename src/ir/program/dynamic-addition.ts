// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 Str2-c) The dynamic `+` (§13.15.3) of two carrier operands: its whole algorithm, and (#8474) its site, which
 * adds two Numbers in place and leaves any others to the program's one shared function.
 */
import { IR_DYN_ADD_FN } from "../../shared/contracts/dynamic-operator-helpers.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { BIGINT_ABORT } from "./dynamic-bigint.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import { SYMBOL_CONVERSION } from "./dynamic-symbol.js";
import { TEST_RESULT, type Arm, type ChainBuilders, type conversionBuilders } from "./dynamic-value-chains.js";
import { ADD_ROLE, namesUnheldSymbol, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, F64, carried } from "./dynamic-value-types.js";
import { numbersOrShared } from "./shared-operator-site.js";

type AdditionCall = Extract<IrInstr, { kind: "call" }>;
/** What a `+` answers. */
const SUM_KINDS: readonly CarrierKind[] = ["number", "string"];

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
  const concat = (instr: IrInstr, operands: readonly IrValueId[], r: IrValueId): IrInstr[] => {
    const [left, right, text] = [fresh(), fresh(), fresh()];
    return [
      ...stringOf(instr, operands[0]!, left),
      ...stringOf(instr, operands[1]!, right),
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
  /** `otherwise`, unless an operand's `+` role is `role`: then `answer`. */
  const unlessRole = (
    instr: IrInstr,
    operands: readonly IrValueId[],
    role: (typeof ADD_ROLE)[CarrierKind],
    answer: Arm,
    otherwise: Arm,
  ): Arm => {
    const tests = roleTests(instr, operands, role);
    if (tests.length === 0) return otherwise;
    return (r) => {
      const { instrs, cond } = disjunction(tests);
      return [...instrs, branch(cond, answer, otherwise, r, CARRIER)];
    };
  };
  // (#7934) A Symbol operand's numeric `+` is ToNumber's TypeError, (#7732) a BigInt's the run-time abort.
  const sum = (instr: IrInstr, operands: readonly IrValueId[], r: IrValueId): IrInstr[] =>
    unlessRole(
      instr,
      operands,
      "type-error",
      (s) => typeErrorAnswer(builders, instr, SYMBOL_CONVERSION.number, s),
      unlessRole(
        instr,
        operands,
        "abort",
        (s) => builders.abort(instr, BIGINT_ABORT.sum, s, true),
        (s) => numberSum(instr, operands, s),
      ),
    )(r);
  const whole = (instr: AdditionCall): IrInstr[] => {
    const result = instr.result!;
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
  // A program that names a `Symbol` it does not hold refuses ToPrimitive in the function that converts.
  const sharing = program.sharedToPrimitive && !namesUnheldSymbol(program.objects);
  /** (#8474) The `+` at a site: where both operands may be Numbers and one may be more, the shared function has the rest. */
  const site = (instr: AdditionCall): IrInstr[] => {
    const held = instr.args.map((operand) => kinds.kindsOf(operand));
    const undecided =
      held.every((of) => of.includes("number")) && held.some((of) => of.some((kind) => ADD_ROLE[kind] !== "numeric"));
    if (!sharing || !undecided) return whole(instr);
    // The abort's program-wide site stays at the first addition.
    if (held.some((of) => of.includes("bigint"))) builders.abortSite(BIGINT_ABORT.sum, true);
    kinds.learn(instr.result!, SUM_KINDS);
    return numbersOrShared(builders, instr, IR_DYN_ADD_FN, (r) => numberSum(instr, instr.args, r));
  };
  return { site, whole };
}
