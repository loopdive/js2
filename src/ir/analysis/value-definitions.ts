// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which instruction gives each value of a function. */
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";

export type IrDefinitions = ReadonlyMap<IrValueId, IrInstr>;

/** The instruction defining each value of `buffers`, in the order in which they get their values. */
export function definitionsIn(buffers: Iterable<readonly IrInstr[]>): Map<IrValueId, IrInstr> {
  const definitions = new Map<IrValueId, IrInstr>();
  const walk = (buffer: readonly IrInstr[]): void => {
    for (const instr of buffer) {
      forEachNestedBuffer(instr, walk);
      if (instr.result !== null) definitions.set(instr.result, instr);
    }
  };
  for (const buffer of buffers) walk(buffer);
  return definitions;
}

/** Those of the blocks of a function; the states of an async plan are buffers of their own. */
export const definitionsOf = (fn: IrFunction): Map<IrValueId, IrInstr> =>
  definitionsIn(fn.blocks.map(({ instrs }) => instrs));
