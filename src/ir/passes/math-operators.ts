// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9224) A method of `Math` that a single instruction computes becomes that operator, so that the analyses of numbers
 * have one form of it to look at. So does `Math.imul` (#9569), which computes with words as `|` does.
 */
import { NUMERIC_MATH_METHODS } from "../../shared/contracts/math-methods.js";
import type { IrFunction, IrUnop } from "../core/nodes.js";
import { rewriteBlocks } from "./rewriting.js";

const OPERATORS: ReadonlyMap<string, IrUnop> = new Map(
  Object.values(NUMERIC_MATH_METHODS).flatMap((method) => ("op" in method ? [[method.intrinsic, method.op]] : [])),
);

export function mathToOperators(fn: IrFunction): IrFunction {
  const blocks = rewriteBlocks(fn, (instr, out) => {
    if (instr.kind !== "intrinsic") return void out.push(instr);
    const { id, args, result, resultType, site } = instr;
    const op = OPERATORS.get(id);
    if (op) out.push({ kind: "unary", op, rand: args[0]!, result, resultType, site });
    else if (id === "math.imul")
      out.push({ kind: "binary", op: "js.imul", lhs: args[0]!, rhs: args[1]!, result, resultType, site });
    else out.push(instr);
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}
