// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Walks over instructions and their nested buffers: the values an instruction uses, and the values a loop body uses.
 */
import {
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrWhileLoop,
  type IrValueId,
  directUses,
  entryUses,
  forEachNestedBuffer,
  regionResults,
} from "../nodes.js";

/**
 * The uses the lowering counts to decide which values get a Wasm local: `entryUses`, except where the emission reads
 * a value more often than the IR names it.
 */
export function collectIrUses(instr: IrInstr): readonly IrValueId[] {
  // Without a known target, the emission pushes the closure twice: as the implicit `__self` argument and as the source of the funcref. It needs
  // a local, or its (possibly side-effecting) subtree would be emitted twice.
  return instr.kind === "closure.call" && !instr.target ? [...directUses(instr), instr.callee] : entryUses(instr);
}

/** The buffer at whose end the next pass of a loop begins. */
export function latchBuffer(loop: IrInstrWhileLoop | IrInstrForLoop): readonly IrInstr[] {
  if (loop.kind === "for.loop") return loop.update;
  return loop.postCond ? loop.cond : loop.body;
}

/**
 * Every value that is used inside the nested buffers of `instr`, at every depth, and at their ends. The use counter
 * records them apart from the uses at the level of `instr`, so that an outer value one of them reads is in a Wasm local
 * before `instr` runs.
 */
export function collectNestedUses(instr: IrInstr): IrValueId[] {
  const uses: IrValueId[] = [];
  forEachNestedBuffer(instr, (buffer) => {
    for (const use of collectBufferUses(buffer)) uses.push(use);
  });
  for (const use of regionResults(instr)) uses.push(use);
  return uses;
}

/** Every value that the instructions of a nested buffer use, at every depth. */
export function collectBufferUses(body: readonly IrInstr[]): IrValueId[] {
  const uses: IrValueId[] = [];
  for (const instr of body) {
    for (const use of collectIrUses(instr)) uses.push(use);
    for (const use of collectNestedUses(instr)) uses.push(use);
  }
  return uses;
}
