// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the passes share that rewrite the instructions of a function one by one, nested buffers included. */
import { mapArray, mapNestedBuffers, type IrBlock, type IrFunction, type IrInstr } from "../core/nodes.js";

/** Adds to `out` what `instr` becomes, whose buffers already are rewritten. */
type RewriteInstr = (instr: IrInstr, out: IrInstr[]) => void;

/** `buffer` rewritten; the same buffer where every instruction stays. */
export function rewriteBuffer(buffer: readonly IrInstr[], rewrite: RewriteInstr): readonly IrInstr[] {
  const out: IrInstr[] = [];
  for (const instr of buffer)
    rewrite(
      mapNestedBuffers(instr, (nested) => rewriteBuffer(nested, rewrite)),
      out,
    );
  return out.length === buffer.length && out.every((instr, index) => instr === buffer[index]) ? buffer : out;
}

/** `fn` with each of its buffers rewritten, nested ones before those around them; the same one where all stay. */
export function withBuffers(fn: IrFunction, rewrite: (buffer: readonly IrInstr[]) => readonly IrInstr[]): IrFunction {
  const inside = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    rewrite(mapArray(buffer, (instr) => mapNestedBuffers(instr, inside)));
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = inside(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
}

/** The blocks of a function rewritten; the same ones where every instruction stays. */
export const rewriteBlocks = ({ blocks }: IrFunction, rewrite: RewriteInstr): readonly IrBlock[] =>
  mapArray(blocks, (block) => {
    const instrs = rewriteBuffer(block.instrs, rewrite);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
