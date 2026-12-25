// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9224) A method of `Math` that a single instruction computes becomes that operator, so that the analyses of numbers
 * have one form of it to look at.
 */
import type { IrFunction, IrUnop } from "../core/nodes.js";
import { rewriteBlocks } from "./rewriting.js";

const OPERATORS: ReadonlyMap<string, IrUnop> = new Map([
  ["math.abs", "f64.abs"],
  ["math.ceil", "f64.ceil"],
  ["math.floor", "f64.floor"],
  ["math.sqrt", "f64.sqrt"],
  ["math.trunc", "f64.trunc"],
]);

export function mathToOperators(fn: IrFunction): IrFunction {
  const blocks = rewriteBlocks(fn, (instr, out) => {
    const op = instr.kind === "intrinsic" ? OPERATORS.get(instr.id) : undefined;
    if (instr.kind !== "intrinsic" || !op) return void out.push(instr);
    const { result, resultType, site } = instr;
    out.push({ kind: "unary", op, rand: instr.args[0]!, result, resultType, site });
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}
