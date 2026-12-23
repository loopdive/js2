// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8474) The site of a dynamic operator whose operands do not decide what it does: the operation of Numbers in place,
 * and a call of the operator's one shared function for any others. Written out at every site, an operator's whole
 * algorithm was most of a module that computes on untyped values, and a Number passed every other kind's test first.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { booleanOf } from "./dynamic-value-types.js";
import { sharedConversionCall } from "./to-primitive-variants.js";

/** The call the front end makes of a dynamic operator, whose arguments are the operands. */
export type OperatorCall = Extract<IrInstr, { kind: "call" }>;
/** What the call of an operator's helper is expanded to. */
export type OperatorExpansion = (instr: OperatorCall) => IrInstr[];

const NUMBER: readonly CarrierKind[] = ["number"];

/**
 * The operator `helper` of `instr` over its once-evaluated `operands` into `result`: `ofNumbers`, or the shared
 * function's answer. `instr`'s own result is another value under `!=` and has another type under `+` (the carrier's).
 * (#8835) Where an operand cannot be a Number, that answer alone. Both operands are tested before the one branch: a
 * second call of the shared function would keep V8 from inlining a small function that is only this operator.
 */
export const numbersOrShared = (
  b: ChainBuilders,
  instr: IrInstr,
  operands: readonly IrValueId[],
  helper: string,
  ofNumbers: Arm,
  result: IrValueId,
  resultType: IrType,
): IrInstr[] => {
  const shared: Arm = (r) => [sharedConversionCall(instr, helper, operands, r, resultType)];
  const tests = operands.map((operand) => b.holds(instr, operand, NUMBER)).filter(({ known }) => known !== true);
  if (tests.some(({ known }) => known === false)) return shared(result);
  const { instrs, cond } = tests.reduce((all, test) => {
    const both = b.fresh();
    return {
      ...test,
      instrs: [...all.instrs, ...test.instrs, booleanOf("i32.and", all.cond, test.cond, both)],
      cond: both,
    };
  });
  return [...instrs, b.branch(cond, ofNumbers, shared, result, resultType)];
};
