// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8474) The site of a dynamic operator whose operands do not decide what it does: the operation of Numbers in place,
 * and a call of the operator's one shared function for any others. Written out at every site, an operator's whole
 * algorithm was most of a module that computes on untyped values, and a Number passed every other kind's test first.
 */
import type { IrInstr } from "../core/nodes.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { sharedConversionCall, sharedOperatorHelper } from "./to-primitive-variants.js";

const NUMBER: readonly CarrierKind[] = ["number"];

/** The operator `helper` over the once-evaluated operands of `instr`: `ofNumbers`, or the shared function's answer. */
export const numbersOrShared = (
  b: ChainBuilders,
  instr: Extract<IrInstr, { kind: "call" }>,
  helper: string,
  ofNumbers: Arm,
): IrInstr[] =>
  instr.args
    .map((operand) => b.holds(instr, operand, NUMBER))
    .filter(({ known }) => known !== true)
    .reduceRight<Arm>(
      (then, { instrs, cond }) =>
        (r) => [
          ...instrs,
          b.branch(
            cond,
            then,
            (s) => [sharedConversionCall(instr, sharedOperatorHelper(helper), instr.args, s, CARRIER)],
            r,
            CARRIER,
          ),
        ],
      ofNumbers,
    )(instr.result!);
