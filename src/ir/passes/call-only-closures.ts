// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10847) A call that can run one closure only names its code, so that the other passes see what it does. */
import { functionContents } from "../analysis/function-contents.js";
import { irValueTypes } from "../analysis/value-types.js";
import { matchesLiftedSignature } from "../core/node-questions.js";
import { mapArray, type IrFunction, type IrInstr, type IrInstrClosureCall } from "../core/nodes.js";
import { rewriteBlocks } from "./rewriting.js";

/** `functions` with such calls in the place of those whose code the program has. */
export function callOnlyClosures(functions: readonly IrFunction[]): readonly IrFunction[] {
  const byUnitId = new Map(functions.map((fn) => [fn.unitId, fn]));
  const codeOf = ({ only }: IrInstrClosureCall): IrFunction | undefined =>
    only?.binding.kind === "unit" ? byUnitId.get(only.binding.unitId) : undefined;
  return mapArray(functions, (fn) => {
    if (!functionContents(fn).ofKind("closure.call").some(codeOf)) return fn;
    const types = irValueTypes(fn);
    const byName = (instr: IrInstr): IrInstr => {
      if (instr.kind !== "closure.call") return instr;
      const { callee, args, only, ...rest } = instr;
      const code = codeOf(instr);
      const type = types.get(callee);
      if (!only || !code || type?.kind !== "closure" || !matchesLiftedSignature(code, type.signature)) return instr;
      return { ...rest, kind: "call", target: only, args: [callee, ...args] };
    };
    return { ...fn, blocks: rewriteBlocks(fn, (instr, out) => out.push(byName(instr))) };
  });
}
