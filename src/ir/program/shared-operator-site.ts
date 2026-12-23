// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8474) The site of a dynamic operator whose operands do not decide what it does: the operation of Numbers in place,
 * and a call of the operator's one shared function for any others. Written out at every site, an operator's whole
 * algorithm was most of a module that computes on untyped values, and a Number passed every other kind's test first.
 */
import type { IrInstr } from "../core/nodes.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { namesUnheldSymbol, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { booleanOf, CARRIER } from "./dynamic-value-types.js";
import { sharedConversionCall } from "./to-primitive-variants.js";

/** The call the front end makes of a dynamic operator, whose arguments are the operands. */
export type OperatorCall = Extract<IrInstr, { kind: "call" }>;
/** What the call of an operator's helper is expanded to. */
export type OperatorExpansion = (instr: OperatorCall) => IrInstr[];

const NUMBER: readonly CarrierKind[] = ["number"];

/**
 * Whether an operator's sites share one function. A program that names a `Symbol` it does not hold refuses ToPrimitive in
 * the function that converts, so its sites keep the whole algorithm.
 */
export const sharesOperators = (program: LegalizationProgram): boolean =>
  program.sharedToPrimitive === true && !namesUnheldSymbol(program.objects);

/**
 * The operator `helper` over the once-evaluated operands of `instr`: `ofNumbers`, or the shared function's answer, at
 * once where an operand is known to be no Number. Both operands are tested before the one branch: a second call of the
 * shared function would keep V8 from inlining a small function that is only this operator.
 */
export const numbersOrShared = (b: ChainBuilders, instr: OperatorCall, helper: string, ofNumbers: Arm): IrInstr[] => {
  const tests = instr.args.map((operand) => b.holds(instr, operand, NUMBER)).filter(({ known }) => known !== true);
  const shared: Arm = (r) => [sharedConversionCall(instr, helper, instr.args, r, CARRIER)];
  if (tests.some(({ known }) => known === false)) return shared(instr.result!);
  const { instrs, cond } = tests.reduce((all, test) => {
    const both = b.fresh();
    return {
      ...test,
      instrs: [...all.instrs, ...test.instrs, booleanOf("i32.and", all.cond, test.cond, both)],
      cond: both,
    };
  });
  return [...instrs, b.branch(cond, ofNumbers, shared, instr.result!, CARRIER)];
};
