// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { asValueId, mapNestedBuffers, type IrFunction, type IrInstr, type IrValueId } from "./nodes.js";
import { mapDirectUses } from "./instruction-fields.js";

/**
 * `fn`, a straight-line function made of another one's instructions, with its values numbered from zero. (#9474) The
 * passes keep tables of `valueCount` entries, which the numbers of a large function make large for each small one.
 */
export function withOwnNumbers(fn: Omit<IrFunction, "valueCount">): IrFunction {
  const numbers = new Map<IrValueId, IrValueId>();
  const define = (value: IrValueId): IrValueId => {
    const number = asValueId(numbers.size);
    numbers.set(value, number);
    return number;
  };
  const read = (value: IrValueId): IrValueId => numbers.get(value)!;
  // The operands of an instruction may be values of its own buffers.
  const rewrite = (instr: IrInstr): IrInstr => {
    const nested = mapNestedBuffers(instr, (buffer) => buffer.map(rewrite));
    const renamed = mapDirectUses(nested, read);
    return renamed.result === null ? renamed : { ...renamed, result: define(renamed.result) };
  };
  const params = fn.params.map((param) => ({ ...param, value: define(param.value) }));
  const [block] = fn.blocks as [IrFunction["blocks"][number]];
  const instrs = block.instrs.map(rewrite);
  const { values } = block.terminator as Extract<typeof block.terminator, { kind: "return" }>;
  return {
    ...fn,
    params,
    blocks: [{ ...block, instrs, terminator: { kind: "return", values: values.map(read) } }],
    valueCount: numbers.size,
  };
}
