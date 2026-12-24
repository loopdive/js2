// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LibraryWords } from "../../frontend/builtins/contracts.js";
import {
  asValueId,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrSiteId,
  type IrValueId,
} from "../core/nodes.js";
import { irVal } from "../core/types.js";

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

/**
 * Passes the int32 numbers that the signatures of a library function (`src/stdlib/`) and of its callees name as i32,
 * where its source has f64: each is widened where it enters the function, and `ToInt32` of it leaves. `narrowIntegers`
 * then computes with the i32, and drops the conversions that meet.
 */
export function libraryWords(fn: IrFunction, words: LibraryWords): IrFunction {
  let { valueCount } = fn;
  const fresh = (): IrValueId => asValueId(valueCount++);
  const widened = (rand: IrValueId, result: IrValueId, site?: IrSiteId): IrInstr => ({
    kind: "unary",
    op: "f64.convert_i32_s",
    rand,
    result,
    resultType: F64,
    site,
  });
  /** `numbers` with a word for each that `isWord`, and the conversions that define those words. */
  const asWords = (numbers: readonly IrValueId[], isWord: (index: number) => boolean, site?: IrSiteId) => {
    const conversions: IrInstr[] = [];
    const values = numbers.map((lhs, index) => {
      if (!isWord(index)) return lhs;
      const [rhs, result] = [fresh(), fresh()];
      conversions.push(
        { kind: "const", value: { kind: "f64", value: 0 }, result: rhs, resultType: F64, site },
        { kind: "binary", op: "js.bitor", lhs, rhs, result, resultType: I32, site },
      );
      return result;
    });
    return { conversions, values };
  };
  const overWords = (call: IrInstrCall): IrInstr[] => {
    const { params, result } = words.callees.get(call.target.name)!;
    const { conversions, values: args } = asWords(call.args, (index) => params[index]!, call.site);
    if (!result) return [...conversions, { ...call, args }];
    const word = fresh();
    const called: IrInstr = { ...call, args, result: word, resultType: I32 };
    return [...conversions, called, widened(word, call.result!, call.site)];
  };
  const answered = (values: readonly IrValueId[], site?: IrSiteId) => asWords(values, () => words.result, site);
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    buffer.flatMap((instr): IrInstr[] => {
      if (instr.kind === "call" && words.callees.has(instr.target.name)) return overWords(instr);
      if (instr.kind !== "early.return" || instr.value === null) return [mapNestedBuffers(instr, rewrite)];
      const { conversions, values } = answered([instr.value], instr.site);
      return [...conversions, { ...instr, value: values[0]! }];
    });

  const entry: IrInstr[] = [];
  const params = fn.params.map((param, index) => {
    if (!words.params[index]) return param;
    const value = fresh();
    entry.push(widened(value, param.value));
    return { ...param, value, type: I32 };
  });
  const blocks = fn.blocks.map((block, index) => {
    const instrs = [...(index === 0 ? entry : []), ...rewrite(block.instrs)];
    if (block.terminator.kind !== "return") return { ...block, instrs };
    const { conversions, values } = answered(block.terminator.values, block.terminator.site);
    return { ...block, instrs: [...instrs, ...conversions], terminator: { ...block.terminator, values } };
  });
  return { ...fn, params, resultTypes: words.result ? [I32] : fn.resultTypes, blocks, valueCount };
}
