// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9224) A method of `Math` that a single instruction computes becomes that operator, so that the analyses of numbers
 * have one form of it to look at.
 */
import { NUMERIC_MATH_METHODS } from "../../shared/contracts/math-methods.js";
import type { IrFunction, IrUnop } from "../core/nodes.js";
import { rewriteBlocks } from "../core/rewriting.js";

const OPERATORS: ReadonlyMap<string, IrUnop> = new Map(
  Object.values(NUMERIC_MATH_METHODS).flatMap((method) => ("op" in method ? [[method.intrinsic, method.op]] : [])),
);

export function mathToOperators(fn: IrFunction): IrFunction {
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const op = instr.kind === "intrinsic" ? OPERATORS.get(instr.id) : undefined;
    if (instr.kind !== "intrinsic" || !op) return void out.push(instr);
    const { result, resultType, site } = instr;
    out.push({ kind: "unary", op, rand: instr.args[0]!, result, resultType, site });
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}
